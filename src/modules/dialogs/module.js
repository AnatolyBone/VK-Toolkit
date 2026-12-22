import { DialogCollector } from './collector.js';
import { DialogNetwork } from './network.js';
import { exportDialog } from './exporter.js';
import { DialogRenderer } from './renderer.js';
import { getPeerId, isMessagesPage } from './parser.js';

import { resolvePeriod } from './period.js';
import { createDialogMessageHandler } from './popupBridge.js';

let state = null;

export default {
  id: 'dialogs',
  name: 'Экспорт переписок',
  version: '1.1.0',
  enabledByDefault: true,

  init(ctx) {
    const logger = ctx.logger.child('dialogs');
    const collector = new DialogCollector({ logger, events: ctx.events });
    const network = new DialogNetwork((payload) => collector.ingestNetwork(payload), logger);
    let exportInProgress = false;
    const exportCurrent = async (onProgress, signal, overrides = {}) => {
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
        const local = await chrome.storage.local.get('dialogArchiveState');
        const previous = local.dialogArchiveState?.[snapshot.peerId] || {};
        const result = await exportDialog(snapshot, { logger, settings, password, onProgress, signal, incrementalFrom: settings.incremental ? previous.lastCmid : null });
        if (result.maxCmid != null && ['all','incremental'].includes(scope.mode) && snapshot.collection.reachedStart && snapshot.collection.newestSettled && !snapshot.collection.unverifiedGaps) {
          // Re-read before writing to preserve updates from other tabs.
          const current = (await chrome.storage.local.get('dialogArchiveState')).dialogArchiveState || {};
          const lastCmid = Math.max(current[snapshot.peerId]?.lastCmid || 0,result.maxCmid);
          await chrome.storage.local.set({ dialogArchiveState: { ...current, [snapshot.peerId]: { lastCmid, exportedAt: new Date().toISOString(), title: snapshot.title } } });
        }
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
      renderer.setExportFormat(Boolean(settings.encrypt));
      renderer.setExportOptions(settings);
    };
    const onStorageChange = (changes, area) => {
      if (area === 'sync' && changes.dialogs) {
        renderer.setExportFormat(Boolean(changes.dialogs.newValue?.encrypt));
        renderer.setExportOptions(changes.dialogs.newValue || {});
      }
    };
    const refresh = () => { collector.syncPeer(); renderer.setVisible(isMessagesPage() && Boolean(getPeerId())); };

    const onMessage=createDialogMessageHandler({extensionId:chrome.runtime.id,collector,renderer,readPeer:getPeerId,isMessagesPage,refresh});
    network.start();
    collector.start();
    renderer.mount();
    updateExportFormat();
    chrome.storage.onChanged.addListener(onStorageChange);
    chrome.runtime.onMessage.addListener(onMessage);
    refresh();
    const refreshTimer = setInterval(refresh, 1000);
    window.addEventListener('popstate', refresh);
    window.addEventListener('hashchange', refresh);
    state = { collector, network, renderer, refresh, refreshTimer, onStorageChange, onMessage };
    logger.info('Initialized');
  },

  destroy() {
    if (!state) return;
    state.network.stop();
    state.collector.stop();
    state.renderer.unmount();
    chrome.storage.onChanged.removeListener(state.onStorageChange);
    chrome.runtime.onMessage.removeListener(state.onMessage);
    window.removeEventListener('popstate', state.refresh);
    window.removeEventListener('hashchange', state.refresh);
    clearInterval(state.refreshTimer);
    state = null;
  },
};

