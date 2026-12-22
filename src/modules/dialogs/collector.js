import { MessageStore, messageKey } from './dedupe.js';
import { findMessageContainer, historyLoading, getDialogTitle, getPeerId, parseDomMessages, parseVisibleDomMessages, parseNetworkPayload } from './parser.js';

import { contains, resolvePeriod, recoverCalendarDays } from './period.js';
import { collectBatches } from './batchHistory.js';
import { walkHistory } from './history.js';
import {SessionPersistence,validCachedMessages,SAVE_INTERVAL_MS,SAVE_ERROR_BACKOFF_MS} from './sessionPersistence.js';

const idleCollection = () => ({ active:false,paused:false,cancelled:false,reachedStart:false,iteration:0,unchanged:0,status:'idle',termination:null,newestSettled:false,verifiedFromServer:false,method:null,fallbackReason:null,serverTotal:null,serverFetched:null,coverageVerified:false,count:0,total:null,selected:0,phase:null,oldestVisibleDate:null,unverifiedGaps:0 });

export class DialogCollector {
  constructor({ logger, events, lifecycle, persistence, historyPage }) {
    this.logger = logger;
    this.historyPage=historyPage;
    this.events = events;
    this.lifecycle=lifecycle;
    this.persistence=persistence||new SessionPersistence({lifecycle});
    this.cacheStatus={status:'idle'};
    this.saveBackoffUntil=0;
    this.restoreTask=null;
    this.generation=null;
    this.freshRequired=false;
    this.resettingPeers=new Set();
    this.dialogTitle='';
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

  get resetting(){return this.resettingPeers.has(this.peerId);}

  contextAvailable(){return this.lifecycle?.check()??true;}

  setCacheStatus(status){
    if(this.cacheStatus.status===status.status&&this.cacheStatus.count===status.count&&this.cacheStatus.code===status.code&&this.cacheStatus.savedAt===status.savedAt)return;
    this.cacheStatus=status;this.events.emit('dialogs:cache',{...status});
  }

  start() {
    if(!this.contextAvailable())return;
    this.running = true;
    this.syncPeer();
    this.ingestDom();
    this.requestNetworkScan();
    this.observer = new MutationObserver((mutations) => {
      if(!this.running||!this.contextAvailable())return;
      const rows=new Set();
      for(const mutation of mutations)for(const node of mutation.addedNodes){
        if(node.nodeType!==Node.ELEMENT_NODE)continue;
        rows.add(node.closest?.('.ConvoHistory__messageBlock,[data-cmid],[data-conversation-message-id],[data-message-id],.im-mess[data-msgid]')||node);
      }
      for(const row of rows)this.ingestDom(row);
    });
    this.observer.observe(document.documentElement, { childList: true, subtree: true });
  }

  stop({persist=true}={}) {
    this.running=false;this.cancel();++this.runToken;this.observer?.disconnect();this.observer=null;
    clearTimeout(this.saveTimer);this.saveTimer=null;
    if(persist&&this.contextAvailable())return this.persistSession();
  }

  requestNetworkScan(fresh=false){if(this.running&&this.contextAvailable()&&this.peerId!=null&&!this.freshRequired&&!this.resetting)window.postMessage({type:'vk-toolkit:network-scan',fresh},location.origin);}
  ingestNetwork(payload) { if(!this.running||!this.contextAvailable())return;this.syncPeer(); if(this.freshRequired||this.resetting)return; if(payload?.peerId!=null&&Number(payload.peerId)!==this.peerId)return; if(payload?.kind==='history-state'){this.pendingHistory=Number(payload.pending)||0;this.pendingHistoryAt=Date.now();return;} this.add(parseNetworkPayload(payload)); }
  ingestDom(root = document) { if(!this.running||!this.contextAvailable())return;this.syncPeer(); if(this.freshRequired||this.resetting)return; this.add(parseDomMessages(root)); }
  add(messages) {
    if(!this.running||!this.contextAvailable()||this.freshRequired||this.resetting)return 0;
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
    if(this.peerId!=null&&getPeerId()===this.peerId)this.dialogTitle=getDialogTitle()||this.dialogTitle;
    return { peerId: this.peerId, generation:this.generation, freshRequired:this.freshRequired, resetting:this.resetting, title: this.dialogTitle, cache:{...this.cacheStatus}, messages: recoverCalendarDays(this.store.values()), stats: this.store.stats(), collection: { ...this.collection }, restored: this.restored };
  }

  syncPeer() {
    if(!this.running||!this.contextAvailable())return;
    const peerId = getPeerId();
    if (peerId === this.peerId) return;
    if (this.collection.active) this.cancel();
    ++this.runToken;
    if (this.peerId != null && this.store.messages.size) this.persistSession();
    this.peerId=peerId;this.generation=null;this.freshRequired=false;this.pendingHistory=0;this.pendingHistoryAt=0;this.dialogTitle=getDialogTitle()||'';
    this.saveBackoffUntil=0;this.setCacheStatus({status:'idle'});
    this.store.clear();
    this.collection = idleCollection();
    this.events.emit('dialogs:collecting',{...this.collection});
    this.restored = false;
    this.events.emit('dialogs:progress', this.store.stats());
    this.logger.info('Active peer changed', peerId);
    this.restoreTask=this.restoreSession(peerId, ++this.restoreToken);
  }

  async restoreSession(peerId,token){
    if(peerId==null)return;
    const result=await this.persistence.load(peerId);
    if(!this.running||token!==this.restoreToken||peerId!==this.peerId||!this.contextAvailable())return;
    if(!result.ok){
      if(result.code==='stale_generation'){this.applyReset(peerId,result.generation);return;}
      if(result.code!=='context_invalidated')this.setCacheStatus({status:'restore_error',code:result.code});
      return;
    }
    this.generation=result.generation||null;
    const saved=result.saved;
    if(!Array.isArray(saved?.messages)){if(this.generation)this.applyReset(peerId,this.generation,{force:true});return;}
    const added=this.store.addMany(validCachedMessages(saved,peerId));
    this.restored=added>0;
    this.setCacheStatus({status:'saved',count:saved.messages.length,savedAt:saved.savedAt});
    if(added){
      if(!this.collection.active)this.collection={...this.collection,reachedStart:saved.collectionSchema===2&&Boolean(saved.reachedStart),status:saved.collectionSchema===2&&saved.reachedStart?'complete':'restored'};
      this.events.emit('dialogs:progress',this.store.stats());
      this.events.emit('dialogs:collecting',{...this.collection});
      this.logger.info('Restored collection session',peerId,added);
    }
  }

  schedulePersist(){
    if(!this.running||!this.contextAvailable()||this.saveTimer!=null||this.freshRequired||this.resetting)return;
    const wait=Math.max(SAVE_INTERVAL_MS,this.saveBackoffUntil-Date.now());
    this.saveTimer=setTimeout(()=>{this.saveTimer=null;void this.persistSession();},wait);
  }

  async persistSession(){
    clearTimeout(this.saveTimer);this.saveTimer=null;
    if(!this.contextAvailable()||this.peerId==null||!this.store.messages.size||this.freshRequired||this.resetting)return;
    const peerId=this.peerId,token=this.restoreToken;
    const snapshot={peerId,generation:this.generation,title:this.dialogTitle,savedAt:new Date().toISOString(),dateSchema:1,collectionSchema:2,reachedStart:Boolean(this.collection.reachedStart),messages:this.store.values()};
    const result=await this.persistence.save(snapshot);
    if(peerId!==this.peerId||token!==this.restoreToken||!this.contextAvailable())return;
    if(result.code==='stale_generation'){this.applyReset(peerId,result.generation);return result;}
    if(result.code==='reset_in_progress')return result;
    if(result.ok){
      this.saveBackoffUntil=0;
      this.setCacheStatus({status:'saved',count:result.count,savedAt:result.savedAt});
    }else if(result.code!=='context_invalidated'){
      this.saveBackoffUntil=Date.now()+SAVE_ERROR_BACKOFF_MS;
      // Do not lose the in-memory messages or interrupt ZIP creation. Report
      // the issue in the UI and back off instead of spamming Chrome errors.
      this.setCacheStatus({status:result.code==='quota'?'quota':'save_error',code:result.code});
      if(this.running&&this.saveTimer!=null){clearTimeout(this.saveTimer);this.saveTimer=null;}
      if(this.running)this.schedulePersist();
    }
    return result;
  }

  // Clear only the selected peer, including pending restore/scroll work.
  applyReset(peerId,generation,{force=false,cleanupWarning=false}={}){
    if(peerId!==this.peerId||(!force&&(this.generation===generation||this.resetting)))return false;
    ++this.restoreToken;++this.runToken;
    clearTimeout(this.saveTimer);this.saveTimer=null;this.saveBackoffUntil=0;
    this.generation=generation||null;this.freshRequired=true;this.restored=false;
    this.pendingHistory=0;this.pendingHistoryAt=0;this.store.clear();
    this.collection={...idleCollection(),status:'reset'};
    this.restoreTask=null;this.setCacheStatus({status:cleanupWarning?'reset_cleanup':'idle'});
    this.events.emit('dialogs:collecting',{...this.collection});
    this.events.emit('dialogs:progress',this.store.stats());
    return true;
  }
  async resetCurrent(expectedPeer=this.peerId){
    if(!this.running||!this.contextAvailable())throw Error('Обновите страницу VK (F5).');
    this.syncPeer();
    if(expectedPeer==null||this.peerId!==expectedPeer)throw Error('Открыт другой диалог.');
    if(this.collection.active||this.resetting)throw Error('Сначала остановите текущий сбор.');
    this.resettingPeers.add(expectedPeer);
    ++this.restoreToken;clearTimeout(this.saveTimer);this.saveTimer=null;
    this.events.emit('dialogs:resetting',{active:true,peerId:expectedPeer});
    try{
      const result=await this.persistence.reset(expectedPeer);
      if(!result.ok){
        if(this.peerId===expectedPeer){this.restoreTask=this.restoreSession(expectedPeer,++this.restoreToken);this.schedulePersist();}
        throw Error('Не удалось сбросить локальный сбор. Повторите после обновления страницы.');
      }
      if(this.peerId===expectedPeer)this.applyReset(expectedPeer,result.generation,{force:true,cleanupWarning:result.cleanupWarning});
      return result;
    }finally{
      this.resettingPeers.delete(expectedPeer);
      this.events.emit('dialogs:resetting',{active:false,peerId:expectedPeer});
    }
  }

  async collectFullHistory() {
    try { return await this.collectForExport(resolvePeriod({rangeMode:'all'})); } catch(error) { if(error.name!=='AbortError') throw error; return this.snapshot(); }
  }

  async collectForExport(scope, {signal,onProgress} = {}) {
    if(!this.contextAvailable())throw Object.assign(new Error('Перезагрузите страницу VK (F5)'),{name:'AbortError'});
    this.syncPeer();
    const requestedPeer=this.peerId;
    await this.restoreTask;
    if(!this.contextAvailable()||requestedPeer!==this.peerId||signal?.aborted)throw Object.assign(new Error('Сбор истории отменён'),{name:'AbortError'});
    if (this.peerId == null) throw new Error('Откройте нужный диалог VK');
    if (this.collection.active||this.resetting) throw new Error('Сбор или сброс истории уже выполняется');
    if(this.freshRequired){
      if(!scope.autoCollect)throw Error('После сброса выберите период с автоматическим сбором.');
      this.freshRequired=false;this.requestNetworkScan(true);
    }
    if (!scope.autoCollect) {
      this.ingestDom();
      return {...this.snapshot(),collection:{...idleCollection(),termination:'collected_only'}};
    }
    const peer = this.peerId;
    const token = ++this.runToken;
    const check = async () => {
      while (this.contextAvailable()&&this.collection.paused && token===this.runToken && !signal?.aborted && !this.collection.cancelled) await delay(200);
      if (!this.contextAvailable() || !this.running || token!==this.runToken || peer!==getPeerId() || signal?.aborted || this.collection.cancelled) {
        const error=new Error('Сбор истории отменён или открыт другой диалог');
        error.name='AbortError'; throw error;
      }
    };
    this.setCollection({...idleCollection(),active:true,status:'collecting',mode:scope.mode});
    const initialContainer = findMessageContainer();
    let container = initialContainer;
    try {
      await check();
      if(this.historyPage){
        this.setCollection({method:'api',phase:'batch'});
        onProgress?.({stage:'collecting',phase:'batch',iteration:0,count:0,selected:0});
        try{
          const batch=await collectBatches({
            check,page:params=>this.historyPage(params,check),
            wait:async ms=>{for(let left=ms;left>0;left-=200){await delay(Math.min(left,200));await check();}},
            accept:rows=>this.add(rows),
            progress:detail=>{this.setCollection(detail);onProgress?.({stage:'collecting',...detail});}
          },scope,peer);
          await check();
          // The export uses ONLY this run's authoritative API rows, not
          // yesterday's cache or passive DOM duplicates/deleted records.
          const {collection}=batch;
          const messages=scope.mode==='recent'?batch.messages.slice(0,scope.recentCount):batch.messages;
          const current=new MessageStore();current.addMany(messages);
          this.setCollection({...collection,status:collection.reachedStart?'complete':'period-complete',active:true});
          await this.persistSession();await check();
          this.setCollection({active:false});
          return {...this.snapshot(),messages:[...messages].reverse(),stats:current.stats()};
        }catch(error){
          await check(); // cancellation/peer changes never start fallback
          const allowed=['api_unavailable','api_busy','api_timeout','api_rejected','invalid_api_response','wrong_peer','missing_message_id','history_changed','unexpected_page_length','duplicate_page_items','duplicate_history_item','page_overlap_mismatch','rate_limit','temporary','peer_changed'];
          const fallbackReason=allowed.includes(error.code)?error.code:'api_error';
          this.setCollection({...idleCollection(),active:true,status:'collecting',mode:scope.mode,method:'dom',phase:'fallback',fallbackReason});
          onProgress?.({stage:'collecting',phase:'fallback',iteration:0,count:0,selected:0,fallbackReason});
        }
      }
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
      this.setCollection({...result,method:'dom',verifiedFromServer:false,unverifiedGaps:this.store.stats().uncollected,active:true,status:result.reachedStart?'complete':result.termination==='start_date_crossed'||result.termination==='recent_count_reached'?'period-complete':'stable'});
      await this.persistSession();
      await check();
      this.setCollection({active:false});
      return this.snapshot();
    } catch (error) {
      if (token===this.runToken&&this.contextAvailable()) {this.setCollection({status:error.name==='AbortError'?'cancelled':'stable',termination:error.name==='AbortError'?'cancelled':'collection_error'});this.schedulePersist();}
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

function delay(timeout) { return new Promise((resolve) => setTimeout(resolve, timeout)); }

function describeContainer(element) {
  if (element === document.scrollingElement) return 'document.scrollingElement';
  return `${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : ''}${element.className ? `.${String(element.className).trim().split(/\s+/).slice(0, 3).join('.')}` : ''}`;
}

