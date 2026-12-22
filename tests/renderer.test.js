import test from 'node:test';
import assert from 'node:assert/strict';
import {PeriodControls,periodFieldsMarkup} from '../src/modules/dialogs/periodControls.js';
import {DialogRenderer} from '../src/modules/dialogs/renderer.js';
import {createDialogMessageHandler,DIALOG_STATUS,DIALOG_EXPORT,DIALOG_CANCEL} from '../src/modules/dialogs/popupBridge.js';
import {activeDialog,dialogCommand} from '../src/popup/dialogClient.js';

function fakeRoot(){
  const nodes=new Map();
  const root={querySelector(selector){
    if(!nodes.has(selector)){
      const node={value:selector==='[data-period]'?'all':selector==='[data-recent]'?'1000':'',checked:false,hidden:false,textContent:'',style:{},dataset:{},events:{},disabled:false,
        addEventListener(type,fn){(this.events[type]??=[]).push(fn);},fire(type){for(const fn of this.events[type]||[])fn({target:this});},toggleAttribute(){}};
      nodes.set(selector,node);
    }return nodes.get(selector);
  },toggleAttribute(){}};
  return root;
}

test('period control is visible with custom dates editable and validates reversed ranges',()=>{
  const html=periodFieldsMarkup();
  assert.match(html,/<select data-period/);assert.match(html,/value="custom">Произвольный диапазон дат/);
  const root=fakeRoot(),changes=[];
  const controls=new PeriodControls(root,(scope,error)=>changes.push({scope,error}));
  assert.equal(controls.getOptions().rangeMode,'all');
  controls.select.value='custom';controls.select.fire('change');
  assert.equal(root.querySelector('[data-period-dates]').hidden,false);
  assert.equal(controls.from.readOnly,false);
  assert.equal(controls.to.readOnly,false);
  assert(changes.at(-1).error);
  controls.from.value='2026-11-02';controls.from.fire('input');
  controls.to.value='2026-11-01';controls.to.fire('change');
  assert(changes.at(-1).error);
  controls.to.value='2026-11-03';controls.to.fire('input');
  assert.equal(changes.at(-1).error,null);
  assert.deepEqual(controls.getOptions(),{rangeMode:'custom',recentCount:1000,dateFrom:'2026-11-02',dateTo:'2026-11-03'});
  controls.select.value='all';controls.select.fire('change');
  assert.equal(controls.getOptions().dateFrom,'');assert.equal(root.querySelector('[data-period-dates]').hidden,true);
  controls.select.value='custom';controls.select.fire('change');
  assert.equal(controls.getOptions().dateFrom,'2026-11-02');
  controls.select.value='last7';controls.select.fire('change');
  assert(controls.from.readOnly);assert(controls.from.value);
});
test('inline renderer passes exact chosen date range even if nothing has been collected',()=>{
  const root=fakeRoot(),collector={peerId:5,collection:{active:false},snapshot:()=>({peerId:5,messages:[]})};
  const r=new DialogRenderer({collector});
  r.root=root;
  r.exportButton=root.querySelector('[data-export]');r.collectButton=root.querySelector('[data-collect]');r.mediaInput=root.querySelector('[data-wizard-media]');r.encryptInput=root.querySelector('[data-wizard-encrypt]');
  r.periodControls=new PeriodControls(root,()=>r.refreshControls());
  r.periodControls.setOptions({rangeMode:'custom',dateFrom:'2026-11-01',dateTo:'2026-11-30'});
  r.refreshControls();assert.equal(r.exportButton.disabled,false);
  let dispatched;
  r.runExport=options=>{r.exporting=true;dispatched=options;r.refreshControls();};
  const result=r.requestExport({...r.readOptions(),downloadMedia:true},5);
  assert(result.ok);assert.equal(dispatched.dateFrom,'2026-11-01');assert.equal(dispatched.dateTo,'2026-11-30');
  assert(dispatched.downloadMedia);assert(r.exportButton.disabled);assert(r.periodControls.from.disabled);
  assert(!r.requestExport(r.readOptions(),5).ok);
});
test('popup bridge and popup client start exact period, reject changed peers and allow cancellation',async()=>{
  let peer=42,started=null,cancelled=false;
  const collector={get peerId(){return peer;},collection:{active:false},snapshot:()=>({peerId:peer,title:'Synthetic chat',messages:[]}),cancel(){cancelled=true;}};
  const renderer={exporting:false,requestExport(options,expected){assert.equal(expected,peer);started=options;this.exporting=true;return {ok:true};},cancelExport(){cancelled=true;this.exporting=false;}};
  const handle=createDialogMessageHandler({extensionId:'abc',renderer,collector,readPeer:()=>peer,isMessagesPage:()=>true,refresh(){}});
  const tabs={query:async()=>[{id:123,url:'https://vk.ru/im?sel=42'}],sendMessage:async(id,message)=>{assert.equal(id,123);let response;handle(message,{id:'abc'},r=>response=r);return response;}};
  const status=await activeDialog(tabs);
  assert.equal(status.peerId,42);
  await dialogCommand(tabs,status,{rangeMode:'custom',dateFrom:'2026-11-01',dateTo:'2026-11-30',downloadMedia:true});
  assert.equal(started.dateFrom,'2026-11-01');assert.equal(started.dateTo,'2026-11-30');
  await assert.rejects(dialogCommand(tabs,status,{rangeMode:'all'}),/уже выполняется/);
  await dialogCommand(tabs,status,null,true);assert(cancelled);
  peer=43;await assert.rejects(dialogCommand(tabs,status,{rangeMode:'all'}),/другой диалог/);
  let response;
  handle({type:DIALOG_EXPORT,expectedPeerId:42,options:{rangeMode:'all'}},{id:'abc'},r=>response=r);assert.equal(response.ok,false);
  handle({type:DIALOG_EXPORT,expectedPeerId:43,options:{rangeMode:'custom',dateFrom:'2026-11-30',dateTo:'2026-11-01'}},{id:'abc'},r=>response=r);assert.equal(response.ok,false);
  let untrusted=false;
  handle({type:DIALOG_STATUS},{id:'other'},()=>{untrusted=true;});assert(!untrusted);
});
test('popup tells user to refresh when content script is not installed on the tab',async()=>{
  await assert.rejects(activeDialog({query:async()=>[{id:123,url:'https://vk.com/im'}],sendMessage:async()=>{throw Error('Receiving end does not exist');}}),/F5/);
  await assert.rejects(activeDialog({query:async()=>[{id:123,url:'https://example.com/'}]}),/ВКонтакте/);
});
test('mount exposes the period selector immediately in the shadow panel and ZIP click uses it',()=>{
  const inner=fakeRoot(), controls=fakeRoot();
  const oldQuery=inner.querySelector.bind(inner);
  inner.querySelector=selector=>selector==='[data-period-controls]'?controls:oldQuery(selector);
  let attached=null,shadowChild=null;
  const host={hidden:false,attachShadow(options){assert.equal(options.mode,'open');return {appendChild(el){shadowChild=el;}};},remove(){}};
  const previous=globalThis.document;
  globalThis.document={getElementById:()=>null,createElement:tag=>tag==='div'?host:inner,documentElement:{appendChild(el){attached=el;}}};
  const stats={count:0,min:null,max:null,gaps:0,uncollected:0};
  const collector={peerId:5,collection:{active:false,status:'idle'},store:{stats:()=>stats},snapshot:()=>({peerId:5,messages:[],collection:{active:false}}),events:{on:()=>()=>{}}};
  try {
    const r=new DialogRenderer({collector,onCollect(){},onPause(){},onStop(){},onExport(){}});
    r.mount();
    assert.equal(attached.id,'vk-toolkit-dialogs');assert.equal(shadowChild,inner);
    assert.match(inner.innerHTML,/data-period-controls><label/);
    assert.match(inner.innerHTML,/data-export>Скачать ZIP/);
    assert.match(inner.innerHTML,/data-reset>Сбросить сбор этого диалога/);
    assert(!inner.innerHTML.includes('data-export-wizard'));
    r.setVisible(true);assert.equal(host.hidden,false);
    r.periodControls.select.value='custom';r.periodControls.select.fire('change');
    assert.equal(controls.querySelector('[data-period-dates]').hidden,false);
    r.periodControls.from.value='2026-11-01';r.periodControls.from.fire('input');
    r.periodControls.to.value='2026-11-30';r.periodControls.to.fire('input');
    assert(!r.exportButton.disabled);
    let options;
    r.runExport=o=>{options=o;};
    r.exportButton.fire('click');
    assert.equal(options.rangeMode,'custom');assert.equal(options.dateFrom,'2026-11-01');assert.equal(options.dateTo,'2026-11-30');
  } finally {globalThis.document=previous;}
});
