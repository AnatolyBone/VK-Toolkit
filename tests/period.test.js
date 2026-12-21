import test from 'node:test';
import assert from 'node:assert/strict';
import {resolvePeriod,presetDates,contains,selectMessages,messageTime,periodReport} from '../src/modules/dialogs/period.js';
import {parseMessageDate,parseNetworkPayload,normalizeMessage} from '../src/modules/dialogs/parser.js';
import {MessageStore} from '../src/modules/dialogs/dedupe.js';
import {prepareSnapshot} from '../src/modules/dialogs/exporter.js';

const now=new Date(2026,11,21,15);
const custom=(dateFrom,dateTo)=>resolvePeriod({rangeMode:'custom',dateFrom,dateTo});
const message=(date,cmid=1)=>({date,conversation_message_id:cmid,peer_id:5,source:'network',text:'msg '+cmid,attachments:[]});
test('all presets use local calendar days',()=>{
  const expected={today:['2026-12-21','2026-12-21'],yesterday:['2026-12-20','2026-12-20'],last7:['2026-12-15','2026-12-21'],last30:['2026-11-22','2026-12-21'],last90:['2026-09-23','2026-12-21'],thisMonth:['2026-12-01','2026-12-21'],lastMonth:['2026-11-01','2026-11-30'],thisYear:['2026-01-01','2026-12-21']};
  for(const [mode,dates] of Object.entries(expected))assert.deepEqual(presetDates(mode,now),{dateFrom:dates[0],dateTo:dates[1]});
  assert.deepEqual(presetDates('lastMonth',new Date(2024,2,1)),{dateFrom:'2024-02-01',dateTo:'2024-02-29'});
  assert.deepEqual(presetDates('lastMonth',new Date(2026,0,1)),{dateFrom:'2025-12-01',dateTo:'2025-12-31'});
});
test('full day inclusive including DST',()=>{
  for(const day of ['2026-03-29','2026-10-25','2026-12-21']){
    const scope=custom(day,day);
    const end=new Date(scope.fromMs);end.setDate(end.getDate()+1);
    assert.equal(scope.toExclusiveMs,end.getTime());
    assert(contains(scope,message(new Date(scope.fromMs).toISOString())));
    assert(contains(scope,message(new Date(end.getTime()-1).toISOString())));
    assert(!contains(scope,message(end.toISOString())));
  }
});
test('open boundaries and invalid dates',()=>{
  assert(contains(custom('2026-11-01',null),message('2026-12-31T12:00:00')));
  assert(contains(custom(null,'2026-11-01'),message('2020-12-31T12:00:00')));
  assert.throws(()=>custom('2026-02-30',null));assert.throws(()=>custom('2026-11-02','2026-11-01'));assert.throws(()=>custom(null,null));
  assert.throws(()=>resolvePeriod({rangeMode:'recent',recentCount:0}));
});
test('full ignores stale dates and includes unknown date',()=>{
  const scope=resolvePeriod({rangeMode:'all',dateFrom:'2026-11-02',dateTo:'2026-11-01'});
  assert.equal(scope.dateFrom,null);assert(contains(scope,message('')));
  assert(!contains(custom('2026-11-01',null),message('')));
});
test('unknown dates not fabricated, and explicit epoch and full Russian date work',()=>{
  assert.equal(parseMessageDate('14:32'),'');assert.equal(parseMessageDate('31.02.2026'),'');
  assert.equal(parseMessageDate('21 декабря 2026 в 15:10'),new Date(2026,11,21,15,10).toISOString());
  assert.equal(parseMessageDate('1767225600'),'2026-01-01T00:00:00.000Z');
  assert.equal(messageTime(normalizeMessage({date:'14:32'},'dom')),null);
  assert.equal(messageTime({...message('2026-11-01T12:00:00'),dateVerified:false}),null);
});
test('network updates unknown cached timestamp, does not ingest nested replies as top-level messages',()=>{
  globalThis.location={search:'?sel=5',pathname:'/im'};
  globalThis.document={querySelector:()=>null};
  const store=new MessageStore();
  store.add({...message('',1),source:'dom',dateVerified:false});
  assert(store.add(message('2026-11-01T12:00:00',1)));assert.equal(store.values().length,1);assert(messageTime(store.values()[0])!=null);
  const items=parseNetworkPayload({items:[{peer_id:5,conversation_message_id:2,date:1767225600,text:'reply',reply_message:{conversation_message_id:88,date:1767225500,text:'original'}}]});
  assert.equal(items.length,1);assert.equal(items[0].reply.conversation_message_id,88);
});
test('selection and report match; recent messages sorted by CMID',()=>{
  const messages=[message('2026-11-01T12:00:00',1),message('2026-11-02T00:00:00',2),message('2026-11-02T23:59:59',3),message('2026-11-03T00:00:00',4),message('',5)];
  const scope=custom('2026-11-02','2026-11-02');
  const chosen=selectMessages(messages,scope);
  assert.deepEqual(chosen.map(m=>m.conversation_message_id),[2,3]);
  const report=periodReport(messages,chosen,scope);
  assert.equal(report.beforeStart,1);assert.equal(report.afterEnd,1);assert.equal(report.excludedWithoutDate,1);
  assert.deepEqual(selectMessages([...messages].reverse(),resolvePeriod({rangeMode:'recent',recentCount:2})).map(m=>m.conversation_message_id),[4,5]);
  const snapshot=prepareSnapshot({messages,peerId:5}, {resolvedPeriod:scope}, null);
  assert.equal(snapshot.stats.count,2);assert.equal(snapshot.period.selectedCount,2);
});
