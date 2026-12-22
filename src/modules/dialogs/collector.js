import { MessageStore, messageKey } from './dedupe.js';
import { findMessageContainer, historyLoading, getDialogTitle, getPeerId, parseDomMessages, parseVisibleDomMessages, parseNetworkPayload } from './parser.js';

import { contains, resolvePeriod, recoverCalendarDays } from './period.js';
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
    this.pendingHistory=0;
    this.pendingHistoryAt=0;
  }

  start() {
    this.running = true;
    this.syncPeer();
    this.ingestDom();
    this.requestNetworkScan();
    this.observer = new MutationObserver((mutations) => {
      const rows=new Set();
      for(const mutation of mutations)for(const node of mutation.addedNodes){
        if(node.nodeType!==Node.ELEMENT_NODE)continue;
        rows.add(node.closest?.('.ConvoHistory__messageBlock,[data-cmid],[data-conversation-message-id],[data-message-id],.im-mess[data-msgid]')||node);
      }
      for(const row of rows)this.ingestDom(row);
    });
    this.observer.observe(document.documentElement, { childList: true, subtree: true });
  }

  stop() { this.running = false; this.cancel(); this.observer?.disconnect(); clearTimeout(this.saveTimer); this.persistSession(); }

  requestNetworkScan(){if(this.peerId!=null)window.postMessage({type:'vk-toolkit:network-scan'},location.origin);}
  ingestNetwork(payload) { this.syncPeer(); if(payload?.peerId!=null&&Number(payload.peerId)!==this.peerId)return; if(payload?.kind==='history-state'){this.pendingHistory=Number(payload.pending)||0;this.pendingHistoryAt=Date.now();return;} this.add(parseNetworkPayload(payload)); }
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
    return { peerId: this.peerId, title: getDialogTitle(), messages: recoverCalendarDays(this.store.values()), stats: this.store.stats(), collection: { ...this.collection }, restored: this.restored };
  }

  syncPeer() {
    const peerId = getPeerId();
    if (peerId === this.peerId) return;
    if (this.collection.active) this.cancel();
    ++this.runToken;
    if (this.peerId != null && this.store.messages.size) this.persistSession();
    this.peerId = peerId;this.pendingHistory=0;this.pendingHistoryAt=0;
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
        if (!this.collection.active) this.collection = { ...this.collection, reachedStart: saved.collectionSchema===2&&Boolean(saved.reachedStart), status: saved.collectionSchema===2&&saved.reachedStart ? 'complete' : 'restored' };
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
      await chrome.storage.local.set({ [key]: { peerId: this.peerId, title: getDialogTitle(), savedAt: new Date().toISOString(), dateSchema:1, collectionSchema:2, reachedStart: Boolean(this.collection.reachedStart), messages: this.store.values() } });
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
      this.requestNetworkScan();
      await delay(180);
      await check();
      container=findMessageContainer(container);
      for(let attempt=0;!container&&attempt<5;attempt++){await delay(600);await check();container=findMessageContainer();}
      if (!container) {
        this.setCollection({active:false,status:'stable',termination:'scroll_container_missing'});
        return this.snapshot();
      }
      this.logger.info('History container selected', describeContainer(container));
      const position = () => container === document.scrollingElement ? window.scrollY : container.scrollTop;
      const height = () => Math.max(0,container.scrollHeight-container.clientHeight);
      const reverse = () => container !== document.scrollingElement && (position()< -2 || getComputedStyle(container).flexDirection==='column-reverse');
      const read = async () => {
        // Keep the real message viewport when it temporarily loses overflow.
        container=findMessageContainer(container) || container;
        if (!container.isConnected && container !== document.scrollingElement) throw new Error('Контейнер истории исчез; повторите экспорт');
        this.ingestDom(container);
        this.requestNetworkScan();
        await delay(180);
        await check();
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
        const loading=historyLoading(container)||(this.pendingHistory>0&&Date.now()-this.pendingHistoryAt<2000);
        return {visible,position:pos,atNewest,atOldest,loading,count:messages.length,
          selected:scope.mode==='recent'?Math.min(scope.recentCount,messages.length):messages.filter(m=>contains(scope,m)).length,
          signature:JSON.stringify([messages.length,messages[0]?.conversation_message_id,messages.at(-1)?.conversation_message_id,Math.round(pos),Math.round(max),visible.map(m=>[messageKey(m),m.date])])};
      };
      const scrollTo=target=>{
        if(container===document.scrollingElement)window.scrollTo({top:target,behavior:'instant'});
        else if(typeof container.scrollTo==='function')container.scrollTo({top:target,behavior:'instant'});
        else container.scrollTop=target;
        container.dispatchEvent(new Event('scroll',{bubbles:true}));
      };
      const move=(direction)=>{
        const rev=reverse(),max=height(),pos=position(),step=Math.max(1,Math.floor(container.clientHeight*.65));
        const oldest=rev?-max:0,newest=rev?0:max;
        const target=direction==='newest'?newest:direction==='newer'?Math.min(newest,pos+step):Math.max(oldest,pos-step);
        scrollTo(target);
      };
      const waitChecked=async(ms)=>{
        for(let left=ms;left>0;left-=Math.min(400,left)){await delay(Math.min(400,left));await check();}
      };
      const retryEdge=async(attempt,atTop)=>{
        // Leave the threshold and scroll back so VK receives a real position
        // change instead of repeated synthetic scroll events at zero.
        container=findMessageContainer(container)||container;
        const before=position(),max=height(),newest=reverse()?0:max;
        const oldest=reverse()?-max:0;
        scrollTo(Math.min(newest,before+Math.max(150,Math.floor(container.clientHeight*.8))));
        await waitChecked(500);
        this.ingestDom(container);
        const currentOldest=reverse()?-height():0;
        scrollTo(atTop?currentOldest:Math.max(currentOldest,before-Math.max(100,Math.floor(container.clientHeight*.35))));
        this.requestNetworkScan();
        await waitChecked(2200+attempt*1800);
      };
      const progress = detail => {
        if (token!==this.runToken) return;
        this.setCollection({iteration:detail.iteration,unchanged:detail.unchanged,phase:detail.phase,selected:detail.selected,oldestVisibleDate:detail.oldestVisibleDate,retryCount:detail.retryCount});
        onProgress?.({stage:'collecting',...detail});
      };
      const result = await walkHistory({check,read,move,retryEdge,wait:atEdge=>waitChecked(atEdge?1600:450),progress},scope);
      await check();
      this.ingestDom(container);
      this.requestNetworkScan();
      await delay(350);await check();
      this.setCollection({...result,unverifiedGaps:this.store.stats().uncollected,active:false,status:result.reachedStart?'complete':result.termination==='start_date_crossed'||result.termination==='recent_count_reached'?'period-complete':'stable'});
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

