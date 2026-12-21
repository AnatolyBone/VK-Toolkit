import { MessageStore, messageKey } from './dedupe.js';
import { findMessageContainer, getDialogTitle, getPeerId, parseDomMessages, parseVisibleDomMessages, parseNetworkPayload } from './parser.js';

import { contains, resolvePeriod } from './period.js';
import { walkHistory } from './history.js';

const idleCollection = () => ({ active:false,paused:false,cancelled:false,reachedStart:false,iteration:0,unchanged:0,status:'idle',termination:null,newestSettled:false,verifiedFromServer:false });

export class DialogCollector {
  constructor({ logger, events }) {
    this.logger = logger;
    this.events = events;
    this.store = new MessageStore();
    this.observer = null;
    this.running = false;
    this.peerId = null;
    this.restoreToken = 0;
    this.saveTimer = null;
    this.restored = false;
    this.collection = idleCollection();
    this.runToken = 0;
  }

  start() {
    this.running = true;
    this.syncPeer();
    this.ingestDom();
    this.observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) for (const node of mutation.addedNodes) {
        if (node.nodeType === Node.ELEMENT_NODE) this.ingestDom(node);
      }
    });
    this.observer.observe(document.documentElement, { childList: true, subtree: true });
  }

  stop() { this.running = false; this.cancel(); this.observer?.disconnect(); clearTimeout(this.saveTimer); this.persistSession(); }

  ingestNetwork(payload) { this.syncPeer(); this.add(parseNetworkPayload(payload)); }
  ingestDom(root = document) { this.syncPeer(); this.add(parseDomMessages(root)); }
  add(messages) {
    const currentPeer = this.peerId;
    const relevant = messages.filter((message) => {
      if (currentPeer == null) return false;
      return message.peer_id == null || Number(message.peer_id) === currentPeer;
    });
    const added = this.store.addMany(relevant);
    if (added) {
      this.restored = false;
      this.events.emit('dialogs:progress', this.store.stats());
      this.schedulePersist();
    }
    return added;
  }

  snapshot() {
    return { peerId: this.peerId, title: getDialogTitle(), messages: this.store.values(), stats: this.store.stats(), collection: { ...this.collection }, restored: this.restored };
  }

  syncPeer() {
    const peerId = getPeerId();
    if (peerId === this.peerId) return;
    if (this.collection.active) this.cancel();
    ++this.runToken;
    if (this.peerId != null && this.store.messages.size) this.persistSession();
    this.peerId = peerId;
    this.store.clear();
    this.collection = idleCollection();
    this.events.emit('dialogs:collecting',{...this.collection});
    this.restored = false;
    this.events.emit('dialogs:progress', this.store.stats());
    this.logger.info('Active peer changed', peerId);
    this.restoreSession(peerId, ++this.restoreToken);
  }

  async restoreSession(peerId, token) {
    if (peerId == null) return;
    try {
      const key = sessionKey(peerId);
      const saved = (await chrome.storage.local.get(key))[key];
      if (!this.running || token !== this.restoreToken || peerId !== this.peerId || !Array.isArray(saved?.messages)) return;
      const added = this.store.addMany(saved.messages.map(message =>
        // v0.12 and earlier interpreted a time-only DOM label as today's date.
        // Old cached DOM dates must be re-observed before they can be filtered.
        saved.dateSchema !== 1 && message.source === 'dom' ? {...message,date:'',dateVerified:false} : message));
      this.restored = added > 0;
      if (added) {
        if (!this.collection.active) this.collection = { ...this.collection, reachedStart: Boolean(saved.reachedStart), status: saved.reachedStart ? 'complete' : 'restored' };
        this.events.emit('dialogs:progress', this.store.stats());
        this.events.emit('dialogs:collecting', { ...this.collection });
        this.logger.info('Restored collection session', peerId, added);
      }
    } catch (error) { this.logger.warn('Could not restore collection session', error); }
  }

  schedulePersist() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.persistSession(), 750);
  }

  async persistSession() {
    clearTimeout(this.saveTimer);
    if (this.peerId == null || !this.store.messages.size) return;
    const key = sessionKey(this.peerId);
    try {
      await chrome.storage.local.set({ [key]: { peerId: this.peerId, title: getDialogTitle(), savedAt: new Date().toISOString(), dateSchema:1, reachedStart: Boolean(this.collection.reachedStart), messages: this.store.values() } });
    } catch (error) { this.logger.warn('Could not persist collection session', error); }
  }

  async collectFullHistory() {
    try { return await this.collectForExport(resolvePeriod({rangeMode:'all'})); } catch(error) { if(error.name!=='AbortError') throw error; return this.snapshot(); }
  }

  async collectForExport(scope, {signal,onProgress} = {}) {
    this.syncPeer();
    if (this.peerId == null) throw new Error('Откройте нужный диалог VK');
    if (this.collection.active) throw new Error('Сбор истории уже выполняется');
    if (!scope.autoCollect) {
      this.ingestDom();
      return {...this.snapshot(),collection:{...this.collection,termination:'collected_only',cancelled:false,active:false,verifiedFromServer:false}};
    }
    const peer = this.peerId;
    const token = ++this.runToken;
    const check = async () => {
      while (this.collection.paused && token===this.runToken && !signal?.aborted && !this.collection.cancelled) await delay(200);
      if (!this.running || token!==this.runToken || peer!==getPeerId() || signal?.aborted || this.collection.cancelled) {
        const error=new Error('Сбор истории отменён или открыт другой диалог');
        error.name='AbortError'; throw error;
      }
    };
    this.setCollection({...idleCollection(),active:true,status:'collecting',mode:scope.mode});
    const initialContainer = findMessageContainer();
    let container = initialContainer;
    try {
      await check();
      this.ingestDom();
      if (!container) {
        this.setCollection({active:false,status:'stable',termination:'scroll_container_missing'});
        return this.snapshot();
      }
      this.logger.info('History container selected', describeContainer(container));
      const position = () => container === document.scrollingElement ? window.scrollY : container.scrollTop;
      const height = () => Math.max(0,container.scrollHeight-container.clientHeight);
      const reverse = () => container !== document.scrollingElement && (position()< -2 || getComputedStyle(container).flexDirection==='column-reverse');
      const read = async () => {
        container=findMessageContainer() || container;
        if (!container.isConnected && container !== document.scrollingElement) throw new Error('Контейнер истории исчез; повторите экспорт');
        this.ingestDom(container);
        const visibleMap=new Map();
        for (const row of parseVisibleDomMessages(container)) {
          if (row.peer_id!=null && Number(row.peer_id)!==peer) continue;
          const key=messageKey(row);
          visibleMap.set(key,this.store.messages.get(key)||row);
        }
        const visible=[...visibleMap.values()];
        const messages=this.store.values();
        const pos=position(), max=height(), rev=reverse();
        const atNewest=rev?pos>=-2:pos>=max-2;
        const atOldest=rev?pos<=-max+2:pos<=2;
        return {visible,position:pos,atNewest,atOldest,count:messages.length,
          selected:scope.mode==='recent'?Math.min(scope.recentCount,messages.length):messages.filter(m=>contains(scope,m)).length,
          signature:JSON.stringify([messages.length,messages[0]?.conversation_message_id,messages.at(-1)?.conversation_message_id,Math.round(pos),Math.round(max),visible.map(m=>[messageKey(m),m.date])])};
      };
      const move=(direction,jump)=>{
        const rev=reverse(), max=height(), pos=position();
        const target=direction==='newest' ? (rev?0:max) : Math.max(rev?-max:0,pos-Math.max(1,Math.floor(container.clientHeight*.65)));
        if (container===document.scrollingElement) window.scrollTo(0,target);
        else container.scrollTop=target;
        container.dispatchEvent(new Event('scroll',{bubbles:true}));
      };
      const progress = detail => {
        if (token!==this.runToken) return;
        this.setCollection({iteration:detail.iteration,unchanged:detail.unchanged,phase:detail.phase,selected:detail.selected});
        onProgress?.({stage:'collecting',...detail});
      };
      const result = await walkHistory({check,read,move,wait:atEdge=>delay(atEdge?1600:450),progress},scope);
      await check();
      this.ingestDom(container);
      this.setCollection({...result,active:false,status:result.reachedStart?'complete':result.termination==='start_date_crossed'||result.termination==='recent_count_reached'?'period-complete':'stable'});
      this.persistSession();
      return this.snapshot();
    } catch (error) {
      if (token===this.runToken) this.setCollection({status:error.name==='AbortError'?'cancelled':'stable',termination:error.name==='AbortError'?'cancelled':'collection_error'});
      throw error;
    } finally {
      if (token===this.runToken) this.setCollection({active:false,paused:false});
    }
  }

  togglePause() {
    if (!this.collection.active) return;
    this.setCollection({ paused: !this.collection.paused, status: this.collection.paused ? 'collecting' : 'paused' });
  }

  cancel() {
    if (this.collection.active) this.setCollection({ cancelled: true, paused: false, status: 'cancelling' });
  }

  setCollection(patch) {
    this.collection = { ...this.collection, ...patch };
    this.events.emit('dialogs:collecting', { ...this.collection });
  }
}

function sessionKey(peerId) { return `dialogCollectorSession:${peerId}`; }

function delay(timeout) { return new Promise((resolve) => setTimeout(resolve, timeout)); }

function describeContainer(element) {
  if (element === document.scrollingElement) return 'document.scrollingElement';
  return `${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : ''}${element.className ? `.${String(element.className).trim().split(/\s+/).slice(0, 3).join('.')}` : ''}`;
}

