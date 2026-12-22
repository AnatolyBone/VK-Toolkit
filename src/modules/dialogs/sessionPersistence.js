import {MessageStore} from './dedupe.js';
import {isContextInvalidated} from '../../core/lifecycle.js';

export const sessionKey=(peerId,generation=null)=>'dialogCollectorSession:'+peerId+(generation?':'+generation:'');
export const resetKey=peerId=>'dialogCollectorReset:'+peerId;
export const checkpointKey=(peerId,generation=null)=>'dialogArchiveCheckpoint:'+peerId+(generation?':'+generation:'');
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

// A reset creates a new generation (separate storage key). Even a stale tab
// finishing a write after reset cannot repopulate the new conversation cache.
export class SessionPersistence {
  constructor({area=()=>chrome.storage.local,lifecycle,makeGeneration=()=>crypto.randomUUID()}={}) {
    this.area=area;this.lifecycle=lifecycle;this.makeGeneration=makeGeneration;
    this.slots=new Map();this.resetting=new Set();
  }
  available(){return this.lifecycle?.check()??true;}
  code(error){return this.lifecycle?.handleError(error)?'context_invalidated':storageErrorCode(error);}
  async generation(peerId){const key=resetKey(peerId);return (await this.area().get(key))[key]||null;}
  async load(peerId){
    try{
      if(!this.available())return {ok:false,code:'context_invalidated'};
      const generation=await this.generation(peerId),key=sessionKey(peerId,generation);
      const slot=this.slots.get(key);
      if(slot)await slot.done;
      if(!this.available())return {ok:false,code:'context_invalidated'};
      const saved=(await this.area().get(key))[key];
      const latest=await this.generation(peerId);
      if(latest!==generation)return {ok:false,code:'stale_generation',generation:latest};
      if(!this.available())return {ok:false,code:'context_invalidated'};
      return {ok:true,saved,generation};
    }catch(error){return {ok:false,code:this.code(error)};}
  }
  save(snapshot){
    if(snapshot.peerId==null||!snapshot.messages?.length)return Promise.resolve({ok:true,skipped:true});
    if(!this.available())return Promise.resolve({ok:false,code:'context_invalidated'});
    if(this.resetting.has(snapshot.peerId))return Promise.resolve({ok:false,code:'reset_in_progress'});
    const key=sessionKey(snapshot.peerId,snapshot.generation||null);
    let slot=this.slots.get(key);
    if(!slot){slot={peerId:snapshot.peerId,pending:null,running:false,done:null};this.slots.set(key,slot);}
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
        const fresh=item.snapshot,expected=fresh.generation||null;
        if(!this.available())result={ok:false,code:'context_invalidated'};
        else if(this.resetting.has(fresh.peerId))result={ok:false,code:'reset_in_progress'};
        else {
          const actual=await this.generation(fresh.peerId);
          if(actual!==expected)result={ok:false,code:'stale_generation',generation:actual};
          else {
            const existing=(await this.area().get(key))[key];
            const latest=await this.generation(fresh.peerId);
            if(!this.available())result={ok:false,code:'context_invalidated'};
            else if(latest!==expected||this.resetting.has(fresh.peerId))result={ok:false,code:'stale_generation',generation:latest};
            else {
              const merged=new MessageStore();
              merged.addMany(fresh.messages);
              merged.addMany(validCachedMessages(existing,fresh.peerId));
              const saved={...fresh,messages:merged.values()};
              await this.area().set({[key]:saved});
              const current=await this.generation(fresh.peerId);
              if(current!==expected){
                // Old key cannot be the new generation key. Remove this late
                // write, but never touch another conversation/current cache.
                try{await this.area().remove(key);}catch{}
                result={ok:false,code:'stale_generation',generation:current};
              }else result=this.available()?{ok:true,count:saved.messages.length,savedAt:saved.savedAt}:{ok:false,code:'context_invalidated'};
            }
          }
        }
      }catch(error){result={ok:false,code:this.code(error)};}
      for(const resolve of item.waiters)resolve(result);
    }
    slot.running=false;
    if(this.slots.get(key)===slot)this.slots.delete(key);
  }
  async reset(peerId){
    if(peerId==null||!this.available())return {ok:false,code:'context_invalidated'};
    if(this.resetting.has(peerId))return {ok:false,code:'reset_in_progress'};
    this.resetting.add(peerId);
    let generation=null,committed=false;
    try{
      const previous=await this.generation(peerId);
      generation=this.makeGeneration();
      await this.area().set({[resetKey(peerId)]:generation});
      committed=true;
      // Let any in-flight local write finish and discard queued old saves.
      await Promise.all([...this.slots.values()].filter(slot=>slot.peerId===peerId).map(slot=>slot.done));
      const current=await this.generation(peerId);
      if(current!==generation)return {ok:true,generation:current,cleanupWarning:false};
      const keys=new Set([sessionKey(peerId),sessionKey(peerId,previous),checkpointKey(peerId),checkpointKey(peerId,previous)]);
      if(typeof this.area().getKeys==='function'){
        for(const key of await this.area().getKeys()){
          if(key.startsWith(sessionKey(peerId)+':')||key.startsWith(checkpointKey(peerId)+':'))keys.add(key);
        }
      }
      keys.delete(sessionKey(peerId,generation));keys.delete(checkpointKey(peerId,generation));
      // If another reset won while obtaining keys, don't remove its cache.
      if(await this.generation(peerId)!==generation)return {ok:true,generation:await this.generation(peerId),cleanupWarning:false};
      await this.area().remove([...keys]);
      const old=(await this.area().get('dialogArchiveState')).dialogArchiveState;
      if(old&&Object.hasOwn(old,String(peerId))){
        const remaining={...old};delete remaining[peerId];await this.area().set({dialogArchiveState:remaining});
      }
      return {ok:true,generation,cleanupWarning:false};
    }catch(error){return committed?{ok:true,generation,cleanupWarning:true,code:this.code(error)}:{ok:false,code:this.code(error)};}
    finally{this.resetting.delete(peerId);}
  }
  async checkpoint(peerId,generation){
    if(await this.generation(peerId)!==(generation||null))throw Error('Сбор сброшен в другой вкладке. Начните заново.');
    const key=checkpointKey(peerId,generation),saved=(await this.area().get(key))[key];
    if(saved)return saved;
    // Legacy checkpoint is only valid before the first reset.
    if(!generation)return (await this.area().get('dialogArchiveState')).dialogArchiveState?.[peerId]||{};
    return {};
  }
  async saveCheckpoint(peerId,generation,value){
    if(await this.generation(peerId)!==(generation||null))return false;
    const key=checkpointKey(peerId,generation),old=await this.checkpoint(peerId,generation);
    await this.area().set({[key]:{...value,lastCmid:Math.max(old.lastCmid||0,value.lastCmid||0)}});
    if(await this.generation(peerId)!==(generation||null)){try{await this.area().remove(key);}catch{}return false;}
    return true;
  }
}
