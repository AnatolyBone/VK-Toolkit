import { DialogCollector } from './collector.js';
import { DialogNetwork } from './network.js';
import { exportDialog } from './exporter.js';
import { DialogRenderer } from './renderer.js';
import { getPeerId, isMessagesPage } from './parser.js';

import { resolvePeriod } from './period.js';
import { createDialogMessageHandler } from './popupBridge.js';
import {removeExtensionListener} from '../../core/lifecycle.js';
import {storageErrorCode,resetKey} from './sessionPersistence.js';

let state = null;

export default {
  id: 'dialogs',
  name: 'Экспорт переписок',
  version: '1.2.0',
  enabledByDefault: true,

  init(ctx) {
    const logger = ctx.logger.child('dialogs');
    const collector = new DialogCollector({ logger, events: ctx.events, lifecycle:ctx.lifecycle,historyPage:(params,check)=>network.historyPage(params,check) });
    const network = new DialogNetwork((payload) => collector.ingestNetwork(payload), logger);
    let exportInProgress = false;
    const exportCurrent = async (onProgress, signal, overrides = {}) => {
      ctx.lifecycle?.require();
      if (exportInProgress) throw new Error('Экспорт уже выполняется');
      exportInProgress = true;
      try {
        const peer = getPeerId();
        const savedSettings = await ctx.storage.get('dialogs', { incremental: false, anonymize: false, includeAttachments: true, downloadMedia: true, encrypt: false });
        const settings = { ...savedSettings, ...overrides };
        const scope = resolvePeriod(settings);
        // A date-limited archive must not update or be truncated by the
        // incremental checkpoint. The wizard explicitly selects incremental.
        settings.incremental = scope.mode === 'incremental';
        settings.resolvedPeriod = scope;
        if (peer == null || peer !== getPeerId()) throw new Error('Откройте диалог VK');
        let password = '';
        if (settings.encrypt) {
          password = window.prompt('Придумайте пароль для этого архива .vkt. Он понадобится для расшифровки:') || '';
          if (!password) throw new Error('Шифрование отменено: пароль не задан');
          const confirmation = window.prompt('Повторите пароль:') || '';
          if (password !== confirmation) throw new Error('Пароли не совпадают');
        }
        if (signal?.aborted || peer !== getPeerId()) { const error=new Error('Диалог изменился или экспорт отменён');error.name='AbortError';throw error; }
        const snapshot = await collector.collectForExport(scope,{signal,onProgress});
        if (signal?.aborted || peer !== getPeerId() || snapshot.peerId !== peer || snapshot.collection.cancelled) {
          const error = new Error('Экспорт отменён или открыт другой диалог'); error.name='AbortError'; throw error;
        }
        // Non-incremental exports don't depend on checkpoint storage reads.
        const previous=settings.incremental?await collector.persistence.checkpoint(snapshot.peerId,snapshot.generation):{};
        const result = await exportDialog(snapshot, { logger, settings, password, onProgress, signal, incrementalFrom: settings.incremental ? previous.lastCmid : null });
        if (result.maxCmid != null && ['all','incremental'].includes(scope.mode) && snapshot.collection.reachedStart && snapshot.collection.newestSettled && !snapshot.collection.unverifiedGaps && snapshot.messages.every(m=>Number.isFinite(m.conversation_message_id))) {
          try{
            // The archive was already generated. A failed checkpoint must not
            // turn that successful download into a failed export.
            ctx.lifecycle?.require();
            await collector.persistence.saveCheckpoint(snapshot.peerId,snapshot.generation,{lastCmid:result.maxCmid,exportedAt:new Date().toISOString(),title:snapshot.title});
          }catch(error){
            if(!ctx.lifecycle?.handleError(error)&&snapshot.peerId===collector.peerId)collector.setCacheStatus({status:'checkpoint_error',code:storageErrorCode(error)});
          }
        }
      } catch(error){
        if(ctx.lifecycle?.handleError(error))throw Object.assign(new Error('Расширение обновилось. Перезагрузите страницу VK (F5).'),{name:'AbortError'});
        throw error;
      } finally { exportInProgress = false; }
    };
    const renderer = new DialogRenderer({
      collector,
      onCollect: () => collector.collectFullHistory(),
      onPause: () => collector.togglePause(),
      onStop: () => collector.cancel(),
      onExport: exportCurrent,
    });
    const updateExportFormat = async () => {
      const settings = await ctx.storage.get('dialogs', { encrypt: false });
      if(ctx.lifecycle&&!ctx.lifecycle.check())return;
      renderer.setExportFormat(Boolean(settings.encrypt));
      renderer.setExportOptions(settings);
    };
    const onStorageChange = (changes, area) => {
      if(ctx.lifecycle&&!ctx.lifecycle.check())return;
      if(area==='local'&&collector.peerId!=null&&changes[resetKey(collector.peerId)]&&!collector.resetting){
        const generation=changes[resetKey(collector.peerId)].newValue||null;
        if(generation!==collector.generation){renderer.cancelExport();collector.applyReset(collector.peerId,generation);}
      }
      if (area === 'sync' && changes.dialogs) {
        renderer.setExportFormat(Boolean(changes.dialogs.newValue?.encrypt));
        renderer.setExportOptions(changes.dialogs.newValue || {});
      }
    };
    const refresh = () => { if(ctx.lifecycle&&!ctx.lifecycle.check())return; collector.syncPeer(); renderer.setVisible(isMessagesPage() && Boolean(getPeerId())); };

    const onMessage=createDialogMessageHandler({extensionId:chrome.runtime.id,collector,renderer,readPeer:getPeerId,isMessagesPage,refresh});
    state={collector,network,renderer,refresh,refreshTimer:null,onStorageChange,onMessage,lifecycle:ctx.lifecycle};
    network.start();
    collector.start();
    renderer.mount();
    updateExportFormat().catch(error=>{if(!ctx.lifecycle?.handleError(error))renderer.showError(error.message||String(error));});
    chrome.storage.onChanged.addListener(onStorageChange);
    chrome.runtime.onMessage.addListener(onMessage);
    refresh();
    const refreshTimer = setInterval(refresh, 1000);
    window.addEventListener('popstate', refresh);
    window.addEventListener('hashchange', refresh);
    if(state?.collector===collector)state.refreshTimer=refreshTimer;else clearInterval(refreshTimer);
    logger.info('Initialized');
  },

  async destroy() {
    if(!state)return;
    const old=state;state=null;
    clearInterval(old.refreshTimer);
    window.removeEventListener('popstate',old.refresh);
    window.removeEventListener('hashchange',old.refresh);
    old.renderer.unmount();
    old.network.stop();
    const saved=old.collector.stop({persist:!old.lifecycle?.invalidated});
    removeExtensionListener(()=>chrome.storage.onChanged,old.onStorageChange);
    removeExtensionListener(()=>chrome.runtime.onMessage,old.onMessage);
    await saved;
  },
};
