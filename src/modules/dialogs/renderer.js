import {resolvePeriod, selectMessages, messageDateRange} from './period.js';
import {PeriodControls, periodFieldsMarkup} from './periodControls.js';

const utf8Encoder = new TextEncoder();
function formatDuration(ms=0) {
  const seconds=Math.max(0,Math.round(ms/1000));
  return seconds<60?`${seconds} сек`:`${Math.floor(seconds/60)} мин ${seconds%60} сек`;
}

export class DialogRenderer {
  constructor({collector,onCollect,onPause,onStop,onExport}) {
    Object.assign(this,{collector,onCollect,onPause,onStop,onExport});
    this.exporting=false;
    this.resetting=false;
    this.exportOptions={downloadMedia:true,encrypt:false};
    this.unsubscribers=[];
    this.mediaTouched=false;
    this.encryptTouched=false;
  }

  mount() {
    // The host is the only element in the VK document; the form and styles
    // are in a Shadow DOM, avoiding VK's global input/select/modal CSS.
    document.getElementById('vk-toolkit-dialogs')?.remove();
    this.host=document.createElement('div');
    this.host.id='vk-toolkit-dialogs';
    this.host.hidden=true;
    const shadow=this.host.attachShadow({mode:'open'});
    this.root=document.createElement('section');
    this.root.className='panel';
    this.root.innerHTML=`
      <style>
        :host{all:initial!important;position:fixed!important;right:14px!important;bottom:14px!important;z-index:2147483647!important;display:block!important;isolation:isolate!important;width:min(320px,calc(100vw - 28px))!important;color-scheme:dark!important;font:13px/1.4 system-ui,-apple-system,Segoe UI,sans-serif!important}
        :host([hidden]){display:none!important}
        *,*::before,*::after{box-sizing:border-box}
        [hidden]{display:none!important}
        .panel{color:#e7e9ea;background:#19191a;border:1px solid #45474d;border-radius:12px;padding:13px;box-shadow:0 6px 26px #0005;max-height:calc(100vh - 28px);overflow:auto;font:inherit;color-scheme:dark}
        header{display:grid;gap:3px;margin-bottom:10px;font-size:14px;font-weight:700}
        header small{font-weight:400;font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#a8afb7}
        label{display:grid;gap:4px;color:#ddd;font-size:12px;margin:6px 0}
        .period-label{font-size:13px;font-weight:650;margin-top:0}
        select,input{font:inherit;color:#fff;background:#27282c;border:1px solid #51535b;border-radius:7px;min-width:0;width:100%;padding:8px;color-scheme:dark}
        input[readonly]{color:#a7aab2}
        input[type=checkbox]{width:15px;height:15px;margin:0;accent-color:#578dcd}
        .check,.period-undated{display:flex;align-items:center;gap:7px;font-weight:400}
        .period-dates{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px}
        small{font-size:11px;color:#a9afb8;line-height:1.35}
        [data-period-summary]{display:block;margin:6px 0;color:#d0d5dc}
        [data-period-summary][data-invalid="true"],.error{color:#ff9797}
        .preview{font-size:11px;color:#a9afb8;margin:6px 0 9px}
        button{font:inherit;font-weight:600;background:#447bba;color:#fff;padding:9px;border:0;border-radius:8px;cursor:pointer;min-width:0}
        button:hover:not(:disabled){background:#5188c7}
        button:focus-visible,select:focus-visible,input:focus-visible{outline:2px solid #91bbff;outline-offset:2px}
        button:disabled,input:disabled,select:disabled{opacity:.55;cursor:not-allowed}
        .primary{width:100%;font-size:13px;margin:3px 0 8px}
        .actions{display:flex;gap:6px;flex-wrap:wrap}
        .actions button{flex:1;background:#303238;color:#e0e3e7;padding:7px;font-size:12px}
        button[data-pause],button[data-stop],button[data-cancel-export]{display:none}
        .panel[data-collecting] button[data-pause],.panel[data-collecting] button[data-stop],.panel[data-exporting] button[data-cancel-export]{display:block}
        .stats{display:grid;grid-template-columns:1fr auto;gap:3px 8px;color:#adb3bc;font-size:11px;margin:8px 0}
        .stats b{font-weight:600;color:#fff}
        details{margin:8px 0;padding-top:8px;border-top:1px solid #35373b}summary{cursor:pointer;color:#aeb5be;font-size:12px}
        .progress{height:4px;background:#34373b;border-radius:4px;overflow:hidden;margin:6px 0}
        .progress i{display:block;width:0;height:100%;background:#6098d9}
        [data-health]{font-size:11px;color:#a8afb8;margin:7px 0;overflow-wrap:anywhere}
        [data-health][data-state="ok"]{color:#72ca84}
        [data-health][data-state="warn"]{color:#e5ae55}
        [data-cache-status]{display:block;color:#9eb0c4;font-size:11px;margin:6px 0;overflow-wrap:anywhere}
        [data-cache-status][data-state="warn"]{color:#e5ae55}
        .error{font-size:12px;white-space:pre-wrap;overflow-wrap:anywhere;margin-top:6px}
      </style>
      <header><span>VK Toolkit · Экспорт <small>0.14.0</small></span><small data-dialog-title>Откройте диалог</small></header>
      <div data-period-controls>${periodFieldsMarkup()}</div>
      <label class="check"><input data-wizard-media type="checkbox" checked> Скачать вложения в архив</label>
      <label class="check"><input data-wizard-encrypt type="checkbox"> Зашифровать архив паролем</label>
      <div class="preview" data-preview></div>
      <button class="primary" type="button" data-export>Скачать ZIP</button>
      <div class="actions"><button type="button" data-reset>Сбросить сбор этого диалога</button></div>
      <div class="progress" title="Охват CMID"><i data-progress></i></div>
      <div data-health data-state="idle" role="status">Сбор ещё не запускался</div>
      <div class="actions">
        <button type="button" data-pause title="Пауза">Пауза</button>
        <button type="button" data-stop title="Остановить сбор">Стоп</button>
        <button type="button" data-cancel-export>Отменить экспорт</button>
      </div>
      <small data-cache-status hidden role="status"></small>
      <div class="error" hidden role="alert"></div>
      <details>
        <summary>Статистика и ручной сбор</summary>
        <div class="stats"><span>Получено:</span><b data-count>0</b><span>CMID:</span><b data-range>—</b><span>Пропусков:</span><b data-gaps>0</b><span data-uncollected-label>Не собрано:</span><b data-uncollected>0</b><span>Текст:</span><b data-size>0 КБ</b></div>
        <div class="actions"><button type="button" data-collect>Собрать всю историю без экспорта</button></div>
      </details>`;
    shadow.appendChild(this.root);
    document.documentElement.appendChild(this.host);
    this.collectButton=this.root.querySelector('[data-collect]');
    this.exportButton=this.root.querySelector('[data-export]');
    this.resetButton=this.root.querySelector('[data-reset]');
    this.pauseButton=this.root.querySelector('[data-pause]');
    this.stopButton=this.root.querySelector('[data-stop]');
    this.cancelExportButton=this.root.querySelector('[data-cancel-export]');
    this.mediaInput=this.root.querySelector('[data-wizard-media]');
    this.encryptInput=this.root.querySelector('[data-wizard-encrypt]');
    this.periodControls=new PeriodControls(this.root.querySelector('[data-period-controls]'),()=>this.refreshControls());
    this.exportButton.addEventListener('click',()=>this.requestExport(this.readOptions()));
    this.resetButton.addEventListener('click',()=>{
      const peer=this.collector.peerId;
      if(!this.resetButton.disabled&&window.confirm('Сбросить локальный сбор и точку последнего экспорта этого диалога? Сообщения ВКонтакте и скачанные ZIP не удаляются.'))void this.requestReset(peer);
    });
    this.collectButton.addEventListener('click',()=>this.run(this.onCollect));
    this.pauseButton.addEventListener('click',this.onPause);
    this.stopButton.addEventListener('click',this.onStop);
    this.cancelExportButton.addEventListener('click',()=>this.cancelExport());
    this.mediaInput.addEventListener('change',()=>{this.mediaTouched=true;this.refreshControls();});
    this.encryptInput.addEventListener('change',()=>{this.encryptTouched=true;this.refreshControls();});
    this.unsubscribers.push(this.collector.events.on('dialogs:progress',stats=>this.update(stats)));
    this.unsubscribers.push(this.collector.events.on('dialogs:resetting',()=>this.refreshControls()));
    this.unsubscribers.push(this.collector.events.on('dialogs:cache',status=>this.showCacheStatus(status)));
    this.unsubscribers.push(this.collector.events.on('dialogs:collecting',state=>{
      if(!this.root)return;
      this.root.toggleAttribute('data-collecting',state.active);
      if(state.active&&!this.exporting)this.lastExportCompleted=false;
      if(state.status==='reset'){this.lastExportCompleted=false;if(['collected','incremental'].includes(this.periodControls.getOptions().rangeMode))this.periodControls.setOptions({rangeMode:'all'});}
      this.pauseButton.textContent=state.paused?'Продолжить':'Пауза';
      this.collectButton.textContent=state.active?`Сбор · ${state.iteration}`:'Собрать всю историю без экспорта';
      this.updateHealth(this.collector.store.stats(),state);
      if(this.exporting&&state.paused){const health=this.root.querySelector('[data-health]');health.dataset.state='warn';health.textContent='Сбор приостановлен';}
      this.refreshControls();
    }));
    this.update(this.collector.store.stats());
    this.showCacheStatus(this.collector.cacheStatus);
  }

  readOptions() {
    return {...this.periodControls.getOptions(),downloadMedia:this.mediaInput.checked,encrypt:this.encryptInput.checked};
  }

  // Both the inline button and the toolbar popup use this single entry point.
  requestExport(options,expectedPeer=this.collector.peerId) {
    try {
      if(!this.root||this.collector.peerId==null||this.collector.peerId!==expectedPeer)throw new Error('Откройте нужный диалог и повторите экспорт');
      if(this.exporting||this.resetting||this.collector.resetting||this.collector.collection.active)throw new Error('Дождитесь завершения сбора или остановите его');
      resolvePeriod(options);
      this.periodControls.setOptions(options);
      this.mediaInput.checked=options.downloadMedia!==false;
      this.encryptInput.checked=Boolean(options.encrypt);
      this.mediaTouched=this.encryptTouched=true;
      // runExport synchronously acquires the UI lock before its first await.
      this.runExport(this.readOptions());
      return {ok:true};
    } catch(error) {
      this.showError(error.message||String(error));
      return {ok:false,error:error.message||String(error)};
    }
  }

  async requestReset(expectedPeer=this.collector.peerId){
    if(!this.root||this.collector.peerId==null||this.collector.peerId!==expectedPeer)return {ok:false,error:'Открыт другой диалог.'};
    if(this.exporting||this.resetting||this.collector.resetting||this.collector.collection.active)return {ok:false,error:'Сначала остановите сбор или экспорт.'};
    this.resetting=true;this.lastExportCompleted=false;this.showError('');this.refreshControls();
    try{
      const result=await this.collector.resetCurrent(expectedPeer);
      return {ok:true,cleanupWarning:Boolean(result.cleanupWarning)};
    }catch(error){this.showError(error.message||String(error));return {ok:false,error:error.message||String(error)};}
    finally{this.resetting=false;this.refreshControls();}
  }

  refreshControls() {
    if(!this.root||!this.periodControls)return;
    const resetBusy=this.resetting||this.collector.resetting;
    const locked=this.exporting||resetBusy||this.collector.collection.active;
    let scope=null,error=null;
    try{scope=resolvePeriod(this.periodControls.getOptions());}catch(e){error=e.message;}
    this.periodControls.setDisabled(locked);
    this.mediaInput.disabled=this.encryptInput.disabled=locked;
    this.collectButton.disabled=locked||this.collector.peerId==null;
    this.exportButton.disabled=locked||this.collector.peerId==null||Boolean(error)||Boolean(this.collector.freshRequired&&scope?.mode==='collected');
    if(this.resetButton){this.resetButton.disabled=locked||this.collector.peerId==null;this.resetButton.textContent=resetBusy?'Сбрасываем сбор…':'Сбросить сбор этого диалога';}
    if(!this.exporting)this.exportButton.textContent=this.encryptInput.checked?'Скачать VKT':'Скачать ZIP';
    const preview=this.root.querySelector('[data-preview]');
    if(error){preview.textContent='Выберите корректный диапазон.';return;}
    if(resetBusy){preview.textContent='Очищаем локальный сбор…';return;}
    if(locked){preview.textContent=this.exporting?'Идёт экспорт выбранного периода.':'Выполняется сбор переписки.';return;}
    const snapshot=this.collector.snapshot();
    if(snapshot.freshRequired){preview.textContent='Сбор сброшен · 0 сообщений. Выберите период и нажмите «Скачать ZIP». Новый сбор начнётся с последних сообщений.';return;}
    const messages=selectMessages(snapshot.messages,scope);
    const unknown=messageDateRange(snapshot.messages).undated;
    preview.textContent=`Сейчас найдено: ${messages.length} сообщений. ${scope.autoCollect?'Расширение попробует загрузить недостающую историю.':'Без дополнительной прокрутки.'}`+
      (unknown&&(scope.dateFrom||scope.dateTo)?` Без даты: ${unknown} (в основной диапазон не входят).`:'');
  }

  async run(action) {
    this.showError('');
    try{await action();}catch(error){if(this.root)this.showError(error.message||String(error));}
  }

  async runExport(options={}) {
    if(this.exporting||this.resetting||this.collector.resetting)return;
    this.exporting=true;
    this.lastExportCompleted=false;
    this.showError('');
    this.cancelExportButton.disabled=false;
    this.root.toggleAttribute('data-exporting',true);
    this.exportController=new AbortController();
    this.refreshControls();
    try{await this.onExport(detail=>this.showExportProgress(detail),this.exportController.signal,options);}
    catch(error){
      if(!this.root)return;
      if(error?.name==='AbortError'||this.exportController.signal.aborted){
        const health=this.root.querySelector('[data-health]');health.dataset.state='warn';health.textContent=this.collector.freshRequired?'Сбор сброшен · 0 сообщений':'Экспорт отменён · архив не создан';
      }else this.showError(error.message||String(error));
    }finally{
      this.exporting=false;this.exportController=null;
      if(!this.root)return;
      this.cancelExportButton.disabled=false;
      this.root.toggleAttribute('data-exporting',false);
      this.refreshControls();
    }
  }

  cancelExport(){
    if(!this.exporting||!this.exportController)return;
    this.exportController.abort();
    this.cancelExportButton.disabled=true;
    const health=this.root.querySelector('[data-health]');health.dataset.state='warn';health.textContent='Отмена экспорта…';
  }
  showExportProgress(detail){
    if(!this.root)return;
    const health=this.root.querySelector('[data-health]');
    const partial=detail.stage==='complete'&&((detail.termination!=='collected_only'&&!detail.newestSettled)||['history_top_unconfirmed','history_loading_timeout','scroll_stalled','scroll_container_missing','collection_error'].includes(detail.termination)||detail.excludedWithoutDate>0||detail.unverifiedGaps>0||detail.failed>0);
    health.dataset.state=detail.stage==='complete'?(partial?'warn':'ok'):'idle';
    if(detail.stage==='complete')this.lastExportCompleted=true;
    const mb=detail.bytes?` · ${(detail.bytes/1048576).toFixed(1)} МБ`:'';
    const labels={
      collecting:detail.phase==='batch'?`Пакетный сбор API · ${detail.count}/${detail.total??'…'} · в периоде ${detail.selected}`:detail.phase==='fallback'?'API недоступен · переход на сбор прокруткой…':detail.phase==='newest'?'Переход к последним сообщениям…':detail.phase==='retry'?`Повторная загрузка старых сообщений · попытка ${detail.attempt}/${detail.maxAttempts}`:detail.phase==='waiting'?'Ожидание загрузки истории ВК…':`Сбор истории · шаг ${detail.iteration} · в периоде ${detail.selected}/${detail.count}`,
      preparing:'Подготовка данных…',
      'media-skipped':`Сохранено ссылками: ${detail.total||0} вложений`,
      building:`Упаковка архива${mb}…`,encrypting:`Шифрование архива${mb}…`,downloading:`Подготовка скачивания${mb}…`,
      complete:`${partial?'Архив с предупреждениями':'Готово'} · ${detail.messages||0} сообщений · ${detail.mediaSkipped?'вложения ссылками: '+(detail.linked||0):'медиа '+(detail.downloaded||0)+'/'+(detail.total||0)+' · ошибок '+(detail.failed||0)} · ${formatDuration(detail.durationMs)}${mb}`
    };
    health.textContent=detail.stage==='media'?`Вложения ${detail.current}/${detail.total} · готово ${detail.downloaded} · ошибок ${detail.failed||0}${mb}`:labels[detail.stage]||'Экспорт…';
    if(detail.oldestVisibleDate)health.textContent+=' · дошли до '+new Date(detail.oldestVisibleDate).toLocaleDateString('ru-RU');
    if(detail.stage==='complete'&&['history_top_unconfirmed','history_loading_timeout','scroll_stalled','scroll_container_missing'].includes(detail.termination))health.textContent+=' · не удалось подтвердить начало выбранной истории';
    if(detail.stage==='complete'&&detail.method==='api')health.textContent+=' · страницы API сверены';
    if(detail.stage==='complete'&&detail.fallbackReason)health.textContent+=' · резервный DOM-сбор';
    if(detail.stage==='complete'&&detail.retryCount)health.textContent+=` · повторных загрузок: ${detail.retryCount}`;
    if(detail.recoveredCalendarDays)health.textContent+=` · дата восстановлена по CMID: ${detail.recoveredCalendarDays}`;
    if(detail.excludedWithoutDate)health.textContent+=` · без даты: ${detail.excludedWithoutDate}`+(detail.undatedSaved?` (отдельно: ${detail.undatedSaved})`:' (не включены)');
    if(detail.unverifiedGaps)health.textContent+=` · непроверенные пропуски CMID: ${detail.unverifiedGaps}`;
    if(partial)health.textContent+=' · см. archive.json';
    this.exportButton.textContent=detail.stage==='media'&&detail.total?`Скачивание ${Math.round(detail.current/detail.total*100)}%`:'Экспорт выполняется…';
  }

  update(stats) {
    if(!this.root)return;
    const snapshot=this.collector.snapshot();
    if(this.lastPeer!==snapshot.peerId){this.lastPeer=snapshot.peerId;this.lastExportCompleted=false;}
    this.root.querySelector('[data-dialog-title]').textContent=snapshot.title||`Диалог ${snapshot.peerId??'—'}`;
    this.root.querySelector('[data-count]').textContent=String(stats.count);
    this.root.querySelector('[data-range]').textContent=stats.min==null?'—':`${stats.min} – ${stats.max}`;
    this.root.querySelector('[data-gaps]').textContent=String(stats.gaps||0);
    this.root.querySelector('[data-uncollected-label]').textContent='Непроверенные CMID:';
    this.root.querySelector('[data-uncollected]').textContent=String(stats.uncollected||0);
    this.root.querySelector('[data-progress]').style.width=`${stats.coverage??0}%`;
    const bytes=snapshot.messages.reduce((n,m)=>n+utf8Encoder.encode(m.text||'').length,0);
    this.root.querySelector('[data-size]').textContent=bytes<1e6?`${Math.ceil(bytes/1024)} КБ`:`${(bytes/1048576).toFixed(1)} МБ`;
    this.updateHealth(stats,snapshot.collection);
    this.refreshControls();
  }

  setExportFormat(encrypted) {
    if(this.encryptInput&&!this.encryptTouched)this.encryptInput.checked=Boolean(encrypted);
    this.refreshControls();
  }
  setExportOptions(settings={}) {
    this.exportOptions={...this.exportOptions,...settings};
    if(!this.periodControls)return;
    this.periodControls.setDefault(this.exportOptions.incremental?'incremental':'all');
    if(!this.mediaTouched)this.mediaInput.checked=this.exportOptions.downloadMedia!==false;
    if(!this.encryptTouched)this.encryptInput.checked=Boolean(this.exportOptions.encrypt);
    this.refreshControls();
  }
  updateHealth(stats,collection){
    if(this.exporting||this.lastExportCompleted)return;
    const health=this.root.querySelector('[data-health]');
    health.dataset.state='idle';
    if(collection?.active)health.textContent=collection.paused?'Сбор приостановлен':collection.method==='api'?`API · ${collection.count??0}/${collection.total??'…'}`:`Сбор истории · шаг ${collection.iteration}`;
    else if(collection?.status==='reset'){health.dataset.state='ok';health.textContent='Сбор сброшен · 0 сообщений';}
    else if(collection?.status==='cancelled'){health.dataset.state='warn';health.textContent='Сбор остановлен пользователем';}
    else if(collection?.verifiedFromServer&&['complete','period-complete'].includes(collection.status)){health.dataset.state='ok';health.textContent=`Страницы API сверены · ${collection.serverFetched}/${collection.serverTotal}`;}
    else if(collection?.status==='complete'){health.dataset.state=stats.uncollected?'warn':'ok';health.textContent=stats.uncollected?'Прокрутка достигла верхней границы, но есть непроверенные пропуски CMID':'Достигнута верхняя граница истории в интерфейсе';}
    else if(collection?.status==='period-complete'){health.dataset.state='ok';health.textContent='Граница выбранного периода пройдена';}
    else if(collection?.status==='stable'){health.dataset.state='warn';health.textContent='Сбор завершён · полнота не подтверждена'+(collection.oldestVisibleDate?' · дошли до '+new Date(collection.oldestVisibleDate).toLocaleDateString('ru-RU'):'');}
    else health.textContent=stats.count?`Собрано ${stats.count} сообщений`:'Сбор ещё не запускался';
  }
  showCacheStatus(status){
    if(!this.root)return;
    const node=this.root.querySelector('[data-cache-status]');
    const descriptions={
      reset_cleanup:'Сбор сброшен. Часть старого кэша не удалось удалить; он не будет использован для нового сбора.',
      quota:'Кэш не сохранён: хранилище переполнено. Освободите место. ZIP доступен; не закрывайте вкладку до экспорта.',
      save_error:'Кэш не сохранён. Повторим позже. ZIP доступен; не закрывайте вкладку до экспорта.',
      restore_error:'Не удалось восстановить сохранённую историю. Повторите сбор; старый кэш не удалён.',
      checkpoint_error:'Архив скачан, но точка инкрементального экспорта не сохранена. Следующий экспорт может захватить повторные сообщения.'
    };
    node.hidden=!descriptions[status?.status];
    node.dataset.state='warn';
    node.textContent=descriptions[status?.status]||'';
  }
  showError(message){if(!this.root)return;const node=this.root.querySelector('.error');node.textContent=message;node.hidden=!message;}
  setVisible(visible){if(this.host){this.host.hidden=!visible;if(visible)this.update(this.collector.store.stats());}}
  unmount(){this.exportController?.abort();this.unsubscribers.forEach(off=>off());this.unsubscribers=[];this.host?.remove();this.host=null;this.root=null;}
}
