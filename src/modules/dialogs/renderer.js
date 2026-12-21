import { collectMediaReferences } from './exporter.js';
import { resolvePeriod, presetDates, selectMessages, describePeriod, messageDateRange } from './period.js';

const utf8Encoder = new TextEncoder();
function formatBytes(bytes) { return bytes < 1_048_576 ? `${Math.ceil(bytes / 1024)} КБ` : `${(bytes / 1_048_576).toFixed(1)} МБ`; }
function formatDuration(milliseconds = 0) {
  const seconds = Math.max(0, Math.round(milliseconds / 1000));
  return seconds < 60 ? `${seconds} сек` : `${Math.floor(seconds / 60)} мин ${seconds % 60} сек`;
}

export class DialogRenderer {
  constructor({ collector, onCollect, onPause, onStop, onExport }) {
    this.collector = collector;
    this.onCollect = onCollect;
    this.onPause = onPause;
    this.onStop = onStop;
    this.onExport = onExport;
    this.exporting = false;
    this.exportEncrypted = false;
    this.exportOptions = { downloadMedia: true, encrypt: false };
    this.customDates = {dateFrom:'',dateTo:''};
    this.selectedMode = null;
    this.unsubscribers = [];
  }

  mount() {
    this.root = document.createElement('section');
    this.root.id = 'vk-toolkit-dialogs';
    this.root.innerHTML = `
      <style>
        #vk-toolkit-dialogs{position:fixed;right:18px;bottom:18px;z-index:2147483000;width:250px;padding:14px;color:#e7e9ea;background:#19191a;border:1px solid #3f4146;border-radius:12px;box-shadow:0 8px 32px #0007;font:13px/1.4 -apple-system,BlinkMacSystemFont,Segoe UI,sans-serif}
        #vk-toolkit-dialogs[hidden]{display:none}#vk-toolkit-dialogs header{display:grid;font-size:14px;font-weight:700;margin-bottom:9px}#vk-toolkit-dialogs header small{overflow:hidden;color:#9ba1aa;font-size:11px;font-weight:500;text-overflow:ellipsis;white-space:nowrap}
        #vk-toolkit-dialogs .vkt-stats{display:grid;grid-template-columns:1fr auto;gap:3px 10px;color:#adb3bc;margin-bottom:10px}#vk-toolkit-dialogs .vkt-stats b{color:#fff;font-weight:600}
        #vk-toolkit-dialogs .vkt-actions{display:flex;gap:7px}#vk-toolkit-dialogs button{flex:1;border:0;border-radius:8px;padding:8px;background:#447bba;color:#fff;cursor:pointer}#vk-toolkit-dialogs button[data-pause],#vk-toolkit-dialogs button[data-stop],#vk-toolkit-dialogs button[data-cancel-export]{display:none;flex:0 0 34px;padding:8px 4px;background:#34373b}#vk-toolkit-dialogs[data-collecting] button[data-pause],#vk-toolkit-dialogs[data-collecting] button[data-stop],#vk-toolkit-dialogs[data-exporting] button[data-cancel-export]{display:block}#vk-toolkit-dialogs button:disabled{opacity:.55;cursor:not-allowed}
        #vk-toolkit-dialogs .vkt-health{margin:-2px 0 9px;color:#9ba1aa;font-size:11px}#vk-toolkit-dialogs .vkt-health[data-state="ok"]{color:#72ca84}#vk-toolkit-dialogs .vkt-health[data-state="warn"]{color:#e5ae55}
        #vk-toolkit-dialogs .vkt-progress{height:4px;margin:-3px 0 10px;overflow:hidden;background:#34373b;border-radius:4px}#vk-toolkit-dialogs .vkt-progress i{display:block;width:0;height:100%;background:#4c8dd7;transition:width .2s}
        #vk-toolkit-dialogs .vkt-error{color:#ff7a7a;margin-top:8px;white-space:pre-wrap}
        #vk-toolkit-dialogs .vkt-export-wizard{position:absolute;right:0;bottom:0;width:320px;max-width:calc(100vw - 42px);max-height:calc(100vh - 60px);overflow:auto;padding:15px;background:#222326;border:1px solid #555;border-radius:12px;box-shadow:0 10px 35px #000a}#vk-toolkit-dialogs .vkt-export-wizard [hidden]{display:none!important}#vk-toolkit-dialogs .vkt-export-wizard h3{margin:0 0 10px;font-size:15px}#vk-toolkit-dialogs .vkt-export-wizard label{display:grid;gap:4px;margin:8px 0;color:#c8cbd0}#vk-toolkit-dialogs .vkt-export-wizard label.vkt-check{display:flex;align-items:center}#vk-toolkit-dialogs .vkt-export-wizard input,#vk-toolkit-dialogs .vkt-export-wizard select{box-sizing:border-box;width:100%;padding:7px;color:#fff;background:#151617;border:1px solid #4b4e53;border-radius:7px}#vk-toolkit-dialogs .vkt-export-wizard input[type=checkbox]{width:auto}#vk-toolkit-dialogs .vkt-export-summary{padding:8px;margin:10px 0;color:#aeb4bd;background:#171819;border-radius:7px}#vk-toolkit-dialogs .vkt-wizard-actions{display:flex;gap:7px}
      </style>
      <header><span>VK Toolkit · Диалог</span><small data-dialog-title>Определение диалога…</small></header>
      <div class="vkt-stats"><span>Получено:</span><b data-count>0 сообщений</b><span>CMID:</span><b data-range>—</b><span>Пропусков:</span><b data-gaps>0</b><span data-uncollected-label>Не собрано:</span><b data-uncollected>0</b><span>Текст:</span><b data-size>0 КБ</b></div>
      <div class="vkt-progress" title="Охват CMID"><i data-progress></i></div>
      <div class="vkt-health" data-health data-state="idle">Сбор ещё не запускался</div>
      <div class="vkt-actions"><button data-collect>Собрать</button><button data-pause title="Пауза">Ⅱ</button><button data-stop title="Остановить сбор">■</button><button data-cancel-export title="Отменить экспорт">✕</button><button data-export>ZIP</button></div><div class="vkt-error" hidden></div>
      <div class="vkt-export-wizard" data-export-wizard hidden><h3>Экспорт переписки</h3>
      <label>Период<select data-period>
        <option value="all">Вся история переписки</option>
        <option value="today">Сегодня</option><option value="yesterday">Вчера</option>
        <option value="last7">Последние 7 дней</option><option value="last30">Последние 30 дней</option><option value="last90">Последние 90 дней</option>
        <option value="thisMonth">Этот месяц</option><option value="lastMonth">Прошлый месяц</option><option value="thisYear">Этот год</option>
        <option value="custom">Произвольный период</option><option value="recent">Последние N сообщений</option>
        <option value="collected">Только уже собранное</option><option value="incremental">Только новые с прошлого полного экспорта</option>
      </select></label>
      <label data-recent-row hidden>Количество<input data-recent type="number" min="1" max="100000" value="1000"></label>
      <label data-date-from-row hidden>Дата с<input data-date-from type="date"></label>
      <label data-date-to-row hidden>Дата по<input data-date-to type="date"></label>
      <small data-date-hint hidden>Даты включительно. Одну границу можно оставить пустой.</small>
      <label class="vkt-check"><input data-wizard-media type="checkbox"> Скачать медиа в архив</label>
      <label class="vkt-check"><input data-wizard-encrypt type="checkbox"> Зашифровать в VKT</label>
      <div class="vkt-export-summary" data-wizard-summary aria-live="polite"></div>
      <div class="vkt-wizard-actions"><button type="button" data-wizard-close>Отмена</button><button type="button" data-wizard-start>Экспортировать</button></div></div>`;
    document.documentElement.appendChild(this.root);
    this.collectButton = this.root.querySelector('[data-collect]');
    this.exportButton = this.root.querySelector('[data-export]');
    this.pauseButton = this.root.querySelector('[data-pause]');
    this.stopButton = this.root.querySelector('[data-stop]');
    this.cancelExportButton = this.root.querySelector('[data-cancel-export]');
    this.wizard = this.root.querySelector('[data-export-wizard]');
    this.wizardStartButton = this.root.querySelector('[data-wizard-start]');
    this.collectButton.addEventListener('click', () => this.run(this.onCollect));
    this.exportButton.addEventListener('click', () => this.openExportWizard());
    this.pauseButton.addEventListener('click', this.onPause);
    this.stopButton.addEventListener('click', this.onStop);
    this.cancelExportButton.addEventListener('click', () => this.cancelExport());
    this.root.querySelector('[data-wizard-close]').addEventListener('click', () => { this.wizard.hidden = true; });
    this.wizardStartButton.addEventListener('click', () => {
      const options=this.readWizardOptions();
      try {resolvePeriod(options);} catch(error) {this.updateWizard();return;}
      this.selectedMode=options.rangeMode;
      this.wizard.hidden=true;
      this.runExport(options);
    });
    this.wizard.querySelector('[data-period]').addEventListener('change',()=>this.updatePeriodFields());
    for (const node of this.wizard.querySelectorAll('input')) node.addEventListener('input',()=>{
      if(this.wizard.querySelector('[data-period]').value==='custom') this.customDates={dateFrom:this.wizard.querySelector('[data-date-from]').value,dateTo:this.wizard.querySelector('[data-date-to]').value};
      this.updateWizard();
    });
    this.unsubscribers.push(this.collector.events.on('dialogs:progress', (stats) => this.update(stats)));
    this.unsubscribers.push(this.collector.events.on('dialogs:collecting', (state) => {
      this.root.toggleAttribute('data-collecting', state.active);
      this.collectButton.disabled = state.active || this.exporting;
      this.exportButton.disabled = state.active || this.exporting || this.collector.peerId == null;
      this.collectButton.textContent = state.active ? `Сбор · ${state.iteration}` : 'Собрать';
      this.pauseButton.textContent = state.paused ? '▶' : 'Ⅱ';
      this.pauseButton.title = state.paused ? 'Продолжить' : 'Пауза';
      this.updateHealth(this.collector.store.stats(), state);
      if(this.exporting && state.paused) { const health=this.root.querySelector('[data-health]');health.dataset.state='warn';health.textContent='Сбор приостановлен'; }
    }));
    this.update(this.collector.store.stats());
  }

  async run(action) {
    this.showError('');
    try { await action(); } catch (error) { if(this.root) this.showError(error.message || String(error)); }
  }

  async runExport(options = {}) {
    if (this.exporting) return;
    this.exporting = true;
    this.lastExportCompleted = false;
    this.showError('');
    this.cancelExportButton.disabled = false;
    this.exportButton.disabled = true;
    this.collectButton.disabled = true;
    this.root.toggleAttribute('data-exporting', true);
    this.exportController = new AbortController();
    try { await this.onExport((detail) => this.showExportProgress(detail), this.exportController.signal, options); }
    catch (error) {
      if (!this.root) return;
      if (error?.name === 'AbortError' || this.exportController?.signal.aborted) {
        const health = this.root.querySelector('[data-health]');
        health.dataset.state = 'warn'; health.textContent = 'Экспорт отменён · архив не создан';
      } else this.showError(error.message || String(error));
    }
    finally {
      this.exporting = false;
      this.exportController = null;
      if (!this.root) return;
      this.cancelExportButton.disabled = false;
      this.root.toggleAttribute('data-exporting', false);
      this.setExportFormat(this.exportEncrypted);
      this.exportButton.disabled = this.collector.peerId == null || this.collector.collection.active;
      this.collectButton.disabled = Boolean(this.collector.collection.active);
      if (!this.lastExportCompleted) setTimeout(() => { if (this.root && !this.exporting) this.updateHealth(this.collector.store.stats(), this.collector.collection); }, 1800);
    }
  }

  openExportWizard() {
    if (this.exporting || this.collector.collection.active || this.collector.peerId == null) return;
    this.wizardPeer = this.collector.peerId;
    this.wizard.querySelector('[data-wizard-media]').checked = this.exportOptions.downloadMedia !== false;
    this.wizard.querySelector('[data-wizard-encrypt]').checked = Boolean(this.exportOptions.encrypt);
    this.wizard.querySelector('[data-period]').value = this.selectedMode || (this.exportOptions.incremental ? 'incremental' : 'all');
    this.wizard.hidden = false;
    this.updatePeriodFields();
  }

  updatePeriodFields() {
    const mode=this.wizard.querySelector('[data-period]').value;
    const preset=presetDates(mode);
    const from=this.wizard.querySelector('[data-date-from]'), to=this.wizard.querySelector('[data-date-to]');
    const showDates=mode==='custom'||Boolean(preset);
    this.wizard.querySelector('[data-date-from-row]').hidden=!showDates;
    this.wizard.querySelector('[data-date-to-row]').hidden=!showDates;
    this.wizard.querySelector('[data-date-hint]').hidden=!showDates;
    this.wizard.querySelector('[data-date-hint]').textContent=mode==='custom'?'Обе даты включительно. Одну границу можно оставить пустой.':'Обе даты включительно, по местному времени.';
    this.wizard.querySelector('[data-recent-row]').hidden=mode!=='recent';
    from.readOnly=to.readOnly=mode!=='custom';
    from.value=preset?.dateFrom || (mode==='custom'?this.customDates.dateFrom:'');
    to.value=preset?.dateTo || (mode==='custom'?this.customDates.dateTo:'');
    this.updateWizard();
  }

  readWizardOptions() {
    return {
      rangeMode:this.wizard.querySelector('[data-period]').value,
      recentCount:Number(this.wizard.querySelector('[data-recent]').value),
      dateFrom:this.wizard.querySelector('[data-date-from]').value,
      dateTo:this.wizard.querySelector('[data-date-to]').value,
      downloadMedia:this.wizard.querySelector('[data-wizard-media]').checked,
      encrypt:this.wizard.querySelector('[data-wizard-encrypt]').checked
    };
  }

  updateWizard() {
    let scope;
    const summary=this.wizard.querySelector('[data-wizard-summary]');
    try {scope=resolvePeriod(this.readWizardOptions());}
    catch(error) {summary.textContent=error.message;this.wizardStartButton.disabled=true;return;}
    const snapshot=this.collector.snapshot();
    const messages=selectMessages(snapshot.messages,scope);
    const attachments=messages.reduce((sum,m)=>sum+(m.attachments?.length||0),0);
    const unique=collectMediaReferences(messages).length;
    const unknown=messageDateRange(snapshot.messages).undated;
    const textBytes=messages.reduce((sum,m)=>sum+utf8Encoder.encode(m.text||'').length,0);
    const coverage=scope.autoCollect?'Автоматически загрузим недостающую историю.':'Без прокрутки: только накопленный кэш.';
    summary.textContent=describePeriod(scope)+' · Сейчас собрано: '+messages.length+(scope.mode==='incremental'?' до проверки предыдущего экспорта':'')+' сообщений, '+attachments+' вложений / '+unique+' файлов, '+formatBytes(textBytes)+'. '+coverage+(unknown&&(scope.dateFrom||scope.dateTo)?' Без даты сейчас: '+unknown+' (неизвестные даты не попадут в период).':'');
    this.wizardStartButton.disabled=this.exporting||this.collector.collection.active||this.wizardPeer!==snapshot.peerId;
  }

  cancelExport() {
    if (!this.exporting || !this.exportController) return;
    this.exportController.abort();
    this.cancelExportButton.disabled = true;
    const health = this.root.querySelector('[data-health]');
    health.dataset.state = 'warn'; health.textContent = 'Отмена экспорта…';
  }

  showExportProgress(detail) {
    if (!this.root) return;
    const health = this.root.querySelector('[data-health]');
    const partial = detail.stage==='complete' && ((detail.termination!=='collected_only' && !detail.newestSettled) || ['scroll_stalled','scroll_container_missing','collection_error'].includes(detail.termination) || detail.excludedWithoutDate>0);
    health.dataset.state = detail.stage === 'complete' ? partial?'warn':'ok' : 'idle';
    if (detail.stage === 'complete') this.lastExportCompleted = true;
    const mb = detail.bytes ? ` · ${(detail.bytes / 1_048_576).toFixed(1)} МБ` : '';
    const labels = {
      collecting: detail.phase==='newest' ? 'Переход к последним сообщениям…' : `Сбор истории · шаг ${detail.iteration} · в периоде ${detail.selected} · просмотрено ${detail.count}`,
      preparing: 'Подготовка данных…',
      'media-skipped': `Быстрый экспорт · ${detail.total || 0} вложений оставлены ссылками`,
      building: `Упаковка архива${mb}…`,
      encrypting: `Шифрование архива${mb}…`,
      downloading: `Подготовка скачивания${mb}…`,
      complete: `Готово · ${detail.messages || 0} сообщений · медиа ${detail.downloaded || 0}/${detail.total || 0} · ошибок ${detail.failed || 0} · ${formatDuration(detail.durationMs)}${mb}`,
    };
    health.textContent = detail.stage === 'media'
      ? `Вложения ${detail.current}/${detail.total} · готово ${detail.downloaded} · ошибок ${detail.failed || 0} · повторов ${detail.retries || 0}${mb}`
      : labels[detail.stage] || 'Экспорт…';
    if (partial) health.textContent += detail.excludedWithoutDate ? ' · без даты исключено: '+detail.excludedWithoutDate+' · см. archive.json' : ' · полнота не подтверждена, см. archive.json';
    if (detail.stage === 'media') this.exportButton.textContent = detail.total ? `${Math.round((detail.current / detail.total) * 100)}%` : '…';
    else this.exportButton.textContent = detail.stage === 'complete' ? '✓' : '…';
  }

  update(stats) {
    if (!this.root) return;
    const snapshot = this.collector.snapshot();
    this.root.querySelector('[data-dialog-title]').textContent = `${snapshot.title || 'Без названия'} · peer ${snapshot.peerId ?? '—'}`;
    this.root.querySelector('[data-count]').textContent = `${stats.count} сообщений`;
    this.root.querySelector('[data-range]').textContent = stats.min == null ? '—' : `${stats.min} – ${stats.max}`;
    this.root.querySelector('[data-gaps]').textContent = String(stats.gaps);
    const complete = snapshot.collection.reachedStart || snapshot.collection.status === 'complete';
    this.root.querySelector('[data-uncollected-label]').textContent = complete ? 'Нет CMID:' : 'Не собрано:';
    this.root.querySelector('[data-uncollected]').textContent = String(stats.uncollected || 0);
    const coverage = complete ? 100 : (stats.coverage ?? 0);
    this.root.querySelector('[data-progress]').style.width = `${coverage}%`;
    const textBytes = snapshot.messages.reduce((sum, message) => sum + utf8Encoder.encode(message.text || '').length, 0);
    this.root.querySelector('[data-size]').textContent = textBytes < 1_000_000 ? `${Math.ceil(textBytes / 1024)} КБ` : `${(textBytes / 1_048_576).toFixed(1)} МБ`;
    this.updateHealth(stats, snapshot.collection);
    this.exportButton.disabled = this.exporting || snapshot.collection.active || snapshot.peerId == null;
    if(this.wizard&&!this.wizard.hidden) { if(this.wizardPeer!==snapshot.peerId) this.wizard.hidden=true; else this.updateWizard(); }
  }

  setExportFormat(encrypted) {
    if (!this.exportButton) return;
    this.exportEncrypted = encrypted;
    if (this.exporting) return;
    this.exportButton.textContent = encrypted ? 'VKT' : 'ZIP';
    this.exportButton.title = encrypted ? 'Зашифрованный архив .vkt' : 'Обычный ZIP-архив';
  }

  setExportOptions(settings = {}) { this.exportOptions = { ...this.exportOptions, ...settings }; }

  updateHealth(stats, collection) {
    if (this.exporting) return;
    const health = this.root.querySelector('[data-health]');
    if (collection?.active) {
      health.dataset.state = collection.paused ? 'warn' : 'idle';
      health.textContent = collection.paused ? `Пауза · цикл ${collection.iteration}` : `Сбор истории · без изменений ${collection.unchanged}/8`;
      return;
    }
    if (collection?.status === 'cancelled') { health.dataset.state = 'warn'; health.textContent = 'Сбор остановлен пользователем'; return; }
    if (collection?.status === 'restored') { health.dataset.state = 'ok'; health.textContent = 'Восстановлена сохранённая сессия · можно продолжить'; return; }
    if (collection?.status === 'period-complete') { health.dataset.state='ok'; health.textContent='Граница выбранного периода пройдена'; return; }
    if (collection?.status === 'complete') { health.dataset.state = 'ok'; health.textContent = stats.uncollected ? `Начало переписки достигнуто · отсутствуют/недоступны CMID: ${stats.uncollected}` : 'Достигнуто начало переписки'; return; }
    if (collection?.status === 'stable' && stats.count) { health.dataset.state = stats.uncollected || stats.gaps ? 'warn' : 'ok'; health.textContent = stats.uncollected ? `Собран фрагмент · продолжите сбор (${stats.coverage}% покрытия диапазона)` : stats.gaps ? `Сбор завершён · отдельных пропусков: ${stats.gaps}` : 'Сбор завершён · диапазон непрерывный'; return; }
    if (!stats.count) { health.dataset.state = 'idle'; health.textContent = 'Сбор ещё не запускался'; }
    else if (stats.min == null) { health.dataset.state = 'warn'; health.textContent = 'DOM fallback: CMID пока не получены'; }
    else if (stats.uncollected) { health.dataset.state = 'warn'; health.textContent = `Собран фрагмент · вероятно не собрано CMID: ${stats.uncollected}`; }
    else if (stats.gaps) { health.dataset.state = 'warn'; health.textContent = `Отдельные пропуски CMID: ${stats.gaps}`; }
    else { health.dataset.state = 'ok'; health.textContent = 'Диапазон CMID непрерывный'; }
  }

  showError(message) { const node = this.root.querySelector('.vkt-error'); node.textContent = message; node.hidden = !message; }
  setVisible(visible) { if (this.root) { this.root.hidden = !visible; if (visible) this.update(this.collector.store.stats()); } }
  unmount() { this.exportController?.abort(); this.unsubscribers.forEach((off) => off()); this.unsubscribers = []; this.root?.remove(); this.root = null; }
}

