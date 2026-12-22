import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {SessionPersistence,sessionKey,storageErrorCode,validCachedMessages} from '../src/modules/dialogs/sessionPersistence.js';
import {ExtensionLifecycle,removeExtensionListener} from '../src/core/lifecycle.js';
import {DialogCollector} from '../src/modules/dialogs/collector.js';
import {EventBus} from '../src/core/eventBus.js';
import {ModuleManager} from '../src/core/moduleManager.js';

const row=(id,peer=42,text='message')=>({id,conversation_message_id:id,peer_id:peer,date:'2026-01-02T00:00:00Z',source:'network',text,attachments:[]});
const snapshot=(messages,peerId=42)=>({peerId,messages,dateSchema:1,collectionSchema:2,savedAt:new Date().toISOString(),reachedStart:false});
function memoryStorage(){
  const data={};const calls={get:0,set:0};let fail=null;
  return {data,calls,setFailure(error){fail=error;},area:{
    async get(key){calls.get++;return {[key]:data[key]};},
    async set(value){calls.set++;if(fail)throw fail;Object.assign(data,value);}
  }};
}
test('manifest grants unlimitedStorage for a conversation exceeding old 10 MB limit',async()=>{
  const manifest=JSON.parse(await readFile(new URL('../manifest.json',import.meta.url),'utf8'));
  assert(manifest.permissions.includes('unlimitedStorage'));
  const storage=memoryStorage();
  const base=storage.area.set;
  storage.area.set=async value=>{
    if(!manifest.permissions.includes('unlimitedStorage')&&Buffer.byteLength(JSON.stringify(value))>10*1024*1024)throw Error('Resource::kQuotaBytes quota exceeded');
    await base(value);
  };
  const writer=new SessionPersistence({area:()=>storage.area});
  const data=snapshot([row(1,42,'x'.repeat(11*1024*1024))]);
  const result=await writer.save(data);
  assert(result.ok);assert.equal(result.count,1);
  assert.equal((await writer.load(42)).saved.messages[0].text.length,11*1024*1024);
});
test('quota errors are explicit, prior cache remains intact, a later save merges history',async()=>{
  const storage=memoryStorage(),writer=new SessionPersistence({area:()=>storage.area});
  assert((await writer.save(snapshot([row(1)]))).ok);
  storage.setFailure(Error('Resource::kQuotaBytes quota exceeded'));
  const failure=await writer.save(snapshot([row(2)]));
  assert.deepEqual(failure,{ok:false,code:'quota'});
  assert.deepEqual(storage.data[sessionKey(42)].messages.map(m=>m.id),[1]);
  storage.setFailure(null);
  assert((await writer.save(snapshot([row(2)]))).ok);
  assert.deepEqual((await writer.load(42)).saved.messages.map(m=>m.id),[1,2]);
  assert.equal(storageErrorCode(Error('Extension context invalidated.')),'context_invalidated');
});
test('queued saves coalesce and preserve all partial snapshots, peer caches isolated',async()=>{
  const storage=memoryStorage(),writer=new SessionPersistence({area:()=>storage.area});
  const realSet=storage.area.set;let release;
  const gate=new Promise(resolve=>{release=resolve;});
  let first=true;
  storage.area.set=async value=>{if(first){first=false;await gate;}await realSet(value);};
  const a=writer.save(snapshot([row(1)]));
  await Promise.resolve();
  const b=writer.save(snapshot([row(2)]));
  const c=writer.save(snapshot([row(3)]));
  const other=writer.save(snapshot([row(10,77)],77));
  release();
  const results=await Promise.all([a,b,c,other]);
  assert(results.every(x=>x.ok));
  assert.equal(storage.calls.set,3);
  assert.deepEqual((await writer.load(42)).saved.messages.map(m=>m.id),[1,2,3]);
  assert.deepEqual((await writer.load(77)).saved.messages.map(m=>m.id),[10]);
});
test('invalidated context stops storage access and invokes cleanup once',async()=>{
  const storage=memoryStorage();let alive=true,cleanups=0;
  const lifecycle=new ExtensionLifecycle({probe:()=>alive,onInvalidate:()=>cleanups++});
  const repo=new SessionPersistence({area:()=>storage.area,lifecycle});
  assert((await repo.save(snapshot([row(1)]))).ok);
  const calls={...storage.calls};
  alive=false;
  assert.equal((await repo.save(snapshot([row(2)]))).code,'context_invalidated');
  assert.equal((await repo.load(42)).code,'context_invalidated');
  assert.equal(cleanups,1);assert.deepEqual(storage.calls,calls);
  assert.doesNotThrow(()=>removeExtensionListener(()=>{throw Error('Extension context invalidated.');},()=>{}));
});
test('legacy DOM dates are not revived as verified when cache is merged',async()=>{
  const old={messages:[{...row(1),source:'dom'}],dateSchema:0};
  assert.equal(validCachedMessages(old,42)[0].dateVerified,false);
  const storage=memoryStorage();storage.data[sessionKey(42)]=old;
  const writer=new SessionPersistence({area:()=>storage.area});
  await writer.save(snapshot([row(2)]));
  assert.equal(storage.data[sessionKey(42)].messages[0].date,'');
});
test('collector quota failure retains in-memory messages, warns and backs off',async()=>{
  const events=new EventBus(),cacheEvents=[];
  const storage=memoryStorage();storage.setFailure(Error('Resource::kQuotaBytes quota exceeded'));
  const collector=new DialogCollector({events,logger:{info(){},warn(){throw Error('unexpected warning');}},persistence:new SessionPersistence({area:()=>storage.area})});
  events.on('dialogs:cache',s=>cacheEvents.push(s));
  collector.running=true;collector.peerId=42;collector.store.add(row(1));
  const result=await collector.persistSession();
  assert.equal(result.code,'quota');assert.equal(collector.store.values().length,1);
  assert.equal(cacheEvents.at(-1).status,'quota');assert(collector.saveBackoffUntil>Date.now());
  assert(collector.saveTimer!=null);
  storage.setFailure(null);await collector.persistSession();
  assert.equal(cacheEvents.at(-1).status,'saved');assert.equal(collector.saveTimer,null);
  collector.stop({persist:false});
});
test('module cleanup still runs after Chrome context becomes invalid',async()=>{
  const oldChrome=globalThis.chrome;
  const order=[];let alive=true;
  const lifecycle=new ExtensionLifecycle({probe:()=>alive});
  globalThis.chrome={storage:{onChanged:{addListener(){},removeListener(){throw Error('Extension context invalidated.');}}}};
  const manager=new ModuleManager({lifecycle,storage:{get:async()=>({})},logger:{debug(){},child(){return {error(){}};}},events:{emit(){}}});
  for(const id of ['one','two'])manager.register({id,enabledByDefault:true,init(){},destroy(){order.push(id);if(id==='two')throw Error('Extension context invalidated.');}});
  try{
    await manager.start();alive=false;
    await manager.destroy();
    assert.deepEqual(order,['two','one']);assert.equal(manager.active.size,0);assert.equal(manager.started,false);
  }finally{globalThis.chrome=oldChrome;}
});
