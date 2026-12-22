import test from 'node:test';
import assert from 'node:assert/strict';
import {SessionPersistence,sessionKey,resetKey,checkpointKey} from '../src/modules/dialogs/sessionPersistence.js';
import {DialogCollector} from '../src/modules/dialogs/collector.js';
import {EventBus} from '../src/core/eventBus.js';
import {createDialogMessageHandler,DIALOG_STATUS,DIALOG_RESET} from '../src/modules/dialogs/popupBridge.js';
import {activeDialog,resetDialog} from '../src/popup/dialogClient.js';

const row=(id,peer=42)=>({id,conversation_message_id:id,peer_id:peer,date:'2026-12-22T00:00:00Z',source:'network',text:'msg '+id,attachments:[]});
const snapshot=(messages,peerId=42,generation=null)=>({peerId,generation,messages,dateSchema:1,collectionSchema:2,savedAt:new Date().toISOString()});
function memory(){
  const data={};return {data,area:{
    async get(key){return {[key]:data[key]};},
    async set(value){Object.assign(data,value);},
    async remove(keys){for(const key of Array.isArray(keys)?keys:[keys])delete data[key];},
    async getKeys(){return Object.keys(data);}
  }};
}
test('reset deletes only selected peer cache and checkpoint, rejects old generation',async()=>{
  const storage=memory(),repo=new SessionPersistence({area:()=>storage.area,makeGeneration:()=> 'fresh'});
  await repo.save(snapshot([row(1),row(2)]));await repo.save(snapshot([row(1,77)],77));
  storage.data.dialogArchiveState={42:{lastCmid:2},77:{lastCmid:1}};
  await repo.saveCheckpoint(42,null,{lastCmid:8});
  const result=await repo.reset(42);
  assert(result.ok);assert.equal(result.generation,'fresh');
  assert.equal(storage.data[sessionKey(42)],undefined);
  assert.equal(storage.data[checkpointKey(42)],undefined);
  assert.equal(storage.data[resetKey(42)],'fresh');
  assert.deepEqual(storage.data.dialogArchiveState,{77:{lastCmid:1}});
  assert.equal((await repo.load(77)).saved.messages.length,1);
  assert.equal((await repo.load(42)).saved,undefined);
  assert.deepEqual(await repo.checkpoint(42,'fresh'),{});
  assert.equal((await repo.save(snapshot([row(9)]))).code,'stale_generation');
  assert((await repo.save(snapshot([row(10)],42,'fresh'))).ok);
  assert.deepEqual((await repo.load(42)).saved.messages.map(m=>m.id),[10]);
});
test('late save from another tab after reset cannot repopulate current cache',async()=>{
  const storage=memory(),old=new SessionPersistence({area:()=>storage.area}),fresh=new SessionPersistence({area:()=>storage.area,makeGeneration:()=> 'new'});
  const real=storage.area.set;let release,entered;
  const gate=new Promise(r=>release=r),began=new Promise(r=>entered=r);
  storage.area.set=async value=>{if(Object.hasOwn(value,sessionKey(42))){entered();await gate;}await real(value);};
  const saving=old.save(snapshot([row(1)]));await began;
  assert((await fresh.reset(42)).ok);
  assert((await fresh.save(snapshot([row(2)],42,'new'))).ok);
  release();assert.equal((await saving).code,'stale_generation');
  assert.equal(storage.data[sessionKey(42)],undefined);
  assert.deepEqual((await fresh.load(42)).saved.messages.map(m=>m.id),[2]);
});
test('collector reset clears memory and prevents passive ingestion until new collection',async()=>{
  const storage=memory(),repo=new SessionPersistence({area:()=>storage.area,makeGeneration:()=> 'clean'});
  const events=new EventBus(),collector=new DialogCollector({events,persistence:repo,logger:{info(){}}});
  collector.running=true;collector.peerId=42;collector.syncPeer=()=>{};
  collector.store.add(row(1));await collector.persistSession();
  const reset=await collector.resetCurrent(42);assert(reset.ok);
  assert.equal(collector.store.values().length,0);assert(collector.freshRequired);
  assert.equal(collector.collection.status,'reset');
  assert.equal(collector.add([row(2)]),0);assert.equal(collector.saveTimer,null);
  assert.equal((await repo.load(42)).saved,undefined);
  collector.freshRequired=false;collector.add([row(3)]);await collector.persistSession();
  assert.deepEqual((await repo.load(42)).saved.messages.map(m=>m.id),[3]);
  collector.stop({persist:false});
});
test('popup reset routes only to the same selected peer and awaits confirmation result',async()=>{
  let peer=42,resetPeer=null;
  const collector={get peerId(){return peer;},collection:{active:false},snapshot:()=>({peerId:peer,messages:[]})};
  const renderer={exporting:false,async requestReset(id){resetPeer=id;return {ok:true};}};
  const handle=createDialogMessageHandler({extensionId:'abc',renderer,collector,readPeer:()=>peer,isMessagesPage:()=>true,refresh(){}});
  const tabs={query:async()=>[{id:123,url:'https://vk.ru/im?sel=42'}],sendMessage:async(id,message)=>new Promise(resolve=>handle(message,{id:'abc'},resolve))};
  const status=await activeDialog(tabs);assert((await resetDialog(tabs,status)).ok);assert.equal(resetPeer,42);
  peer=77;await assert.rejects(resetDialog(tabs,status),/другой диалог/);
  let response;handle({type:DIALOG_RESET,expectedPeerId:42},{id:'abc'},r=>response=r);assert.equal(response.ok,false);
});
