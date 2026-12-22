import {MessageStore} from './dedupe.js';
import {isContextInvalidated} from '../../core/lifecycle.js';

export const sessionKey=peerId=>'dialogCollectorSession:'+peerId;
export const SAVE_INTERVAL_MS=5000;
export const SAVE_ERROR_BACKOFF_MS=30000;

export function storageErrorCode(error){
  if(isContextInvalidated(error))return 'context_invalidated';
  if(/quota|kQuotaBytes|QUOTA_BYTES|disk full|no space|not enough space/i.test(String(error?.message||error||'')))return 'quota';
  return 'storage_error';
}

export function validCachedMessages(saved,peerId){
  if(!Array.isArray(saved?.messages))return [];
  return saved.messages.filter(m=>m&&typeof m==='object'&&(m.peer_id==null||Number(m.peer_id)===Number(peerId))).map(m=>
    saved.dateSchema!==1&&m.source==='dom'?{...m,date:'',dateVerified:false,datePrecision:null,dateSource:null}:m);
}

// All writes for a conversation are serialized. While one is running, keep
// only the newest queued snapshot. Merge with the existing cache first: a peer
// change during restore (or another tab's previous save) must not erase history.
export class SessionPersistence {
  constructor({area=()=>chrome.storage.local,lifecycle}={}) {
    this.area=area;this.lifecycle=lifecycle;this.slots=new Map();
  }
  available(){return this.lifecycle?.check()??true;}
  code(error){return this.lifecycle?.handleError(error)?'context_invalidated':storageErrorCode(error);}
  async load(peerId){
    const key=sessionKey(peerId);
    try{
      const slot=this.slots.get(key);
      if(slot)await slot.done;
      if(!this.available())return {ok:false,code:'context_invalidated'};
      const saved=(await this.area().get(key))[key];
      if(!this.available())return {ok:false,code:'context_invalidated'};
      return {ok:true,saved};
    }catch(error){return {ok:false,code:this.code(error)};}
  }
  save(snapshot){
    if(snapshot.peerId==null||!snapshot.messages?.length)return Promise.resolve({ok:true,skipped:true});
    if(!this.available())return Promise.resolve({ok:false,code:'context_invalidated'});
    const key=sessionKey(snapshot.peerId);
    let slot=this.slots.get(key);
    if(!slot){slot={pending:null,running:false,done:null};this.slots.set(key,slot);}
    const result=new Promise(resolve=>{
      if(!slot.pending)slot.pending={snapshot,waiters:[]};
      else {
        const merged=new MessageStore();
        merged.addMany(snapshot.messages);merged.addMany(slot.pending.snapshot.messages);
        slot.pending.snapshot={...snapshot,messages:merged.values()};
      }
      slot.pending.waiters.push(resolve);
    });
    if(!slot.running){slot.running=true;slot.done=this.drain(key,slot);}
    return result;
  }
  async drain(key,slot){
    while(slot.pending){
      const item=slot.pending;slot.pending=null;
      let result;
      try{
        if(!this.available()){result={ok:false,code:'context_invalidated'};}
        else {
          const existing=(await this.area().get(key))[key];
          if(!this.available())result={ok:false,code:'context_invalidated'};
          else{
            const fresh=item.snapshot;
            const merged=new MessageStore();
            merged.addMany(fresh.messages);
            merged.addMany(validCachedMessages(existing,fresh.peerId));
            const saved={...fresh,messages:merged.values()};
            await this.area().set({[key]:saved});
            result=this.available()?{ok:true,count:saved.messages.length,savedAt:saved.savedAt}:{ok:false,code:'context_invalidated'};
          }
        }
      }catch(error){result={ok:false,code:this.code(error)};}
      for(const resolve of item.waiters)resolve(result);
    }
    slot.running=false;
    if(this.slots.get(key)===slot)this.slots.delete(key);
  }
}
