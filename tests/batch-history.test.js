import test from 'node:test';
import assert from 'node:assert/strict';
import {collectBatches} from '../src/modules/dialogs/batchHistory.js';
import {normalizeHistoryPage} from '../src/modules/dialogs/parser.js';
import {resolvePeriod,selectMessages} from '../src/modules/dialogs/period.js';
import {collectMediaReferences} from '../src/modules/dialogs/exporter.js';

const peer=42;
const row=(id,date=1700000000+id)=>({id,conversation_message_id:id,peer_id:peer,date,from_id:7,text:'message '+id,attachments:[]});
const fixtures=Array.from({length:610},(_,i)=>row(1000-i));
function makeAdapter(rows=fixtures,custom={}){
  const calls=[],progress=[],accepted=[];
  return {calls,progress,accepted,adapter:{
    check:async()=>{},wait:async()=>{},
    page:async({offset,count,peerId})=>{assert.equal(peerId,peer);calls.push({offset,count});return {count:rows.length,items:rows.slice(offset,offset+count),profiles:[{id:7,first_name:'Test',last_name:'User'}]};},
    accept:rows=>accepted.push(...rows),progress:detail=>progress.push(detail),...custom
  }};
}
const run=(adapter,scope={rangeMode:'all'})=>collectBatches(adapter,resolvePeriod(scope),peer);
test('610 messages fetched in four overlapping pages and head check, no cache/dedup loss',async()=>{
  const a=makeAdapter();const result=await run(a.adapter);
  assert.deepEqual(a.calls.map(c=>c.offset),[0,195,390,585,0]);
  assert.equal(result.messages.length,610);assert.equal(new Set(result.messages.map(m=>m.id)).size,610);
  assert.equal(result.messages[0].author,'Test User');assert.equal(result.collection.serverTotal,610);
  assert.equal(result.collection.verifiedFromServer,true);assert.equal(result.collection.reachedStart,true);
  assert.equal(a.accepted.length,610);
});
test('date range includes midnight and last second; full older page confirms cutoff',async()=>{
  const day=new Date(2026,0,2).getTime()/1000;
  const rows=Array.from({length:500},(_,i)=>row(1000-i,day+86400-i*500));
  const a=makeAdapter(rows);const scope=resolvePeriod({rangeMode:'dates',dateFrom:'2026-01-02',dateTo:'2026-01-02'});
  const r=await collectBatches(a.adapter,scope,peer);
  assert.equal(r.collection.termination,'api_date_boundary');assert.equal(r.collection.reachedStart,false);
  const selected=selectMessages(r.messages,scope);
  assert.equal(selected.length,172);assert(selected.every(m=>m.dateSource==='api'));
  assert(a.calls.length<4);
});
test('recent count uses newest rows, empty dialog verified separately',async()=>{
  const a=makeAdapter();const r=await run(a.adapter,{rangeMode:'recent',recentCount:10});
  assert.equal(r.collection.termination,'api_recent_count');
  assert.equal(selectMessages(r.messages,resolvePeriod({rangeMode:'recent',recentCount:10})).at(-1).id,1000);
  const b=makeAdapter([]);const empty=await run(b.adapter);
  assert.equal(empty.messages.length,0);assert(empty.collection.reachedStart);
});
test('malformed, wrong peer, short page and duplicates cannot confirm coverage',async()=>{
  for(const [response,code] of [
    [{count:2,items:[row(1)]},'unexpected_page_length'],
    [{count:1,items:[{...row(1),peer_id:5}]},'wrong_peer'],
    [{count:2,items:[row(1),row(1)]},'duplicate_page_items'],
    [{items:[]},'invalid_api_response'],
    [{count:1,items:[{...row(1),id:0,conversation_message_id:0}]},'missing_message_id'],
  ])await assert.rejects(run(makeAdapter([],{page:async()=>response}).adapter),{code});
});
test('offset drift with equal count and changed head both rejected',async()=>{
  for(const change of ['overlap','head']){
    let calls=0;
    const a=makeAdapter(fixtures,{page:async({offset,count})=>{
      calls++;const items=fixtures.slice(offset,offset+count);
      if(change==='overlap'&&offset>0)items[0]=row(99999);
      if(change==='head'&&offset===0&&calls>1)items[0]=row(99999);
      return {count:fixtures.length,items};
    }});
    await assert.rejects(run(a.adapter),{code:change==='overlap'?'page_overlap_mismatch':'history_changed'});
  }
});
test('rate limit retries bounded; permission rejection not retried; cancel checked',async()=>{
  let tries=0;
  const a=makeAdapter([],{page:async()=>{if(++tries<3)throw Object.assign(Error(),{code:'rate_limit'});return {count:0,items:[]};}});
  assert.equal((await run(a.adapter)).collection.retryCount,2);
  let denied=0;await assert.rejects(run(makeAdapter([],{page:async()=>{denied++;throw Object.assign(Error(),{code:'api_rejected'});}}).adapter),{code:'api_rejected'});assert.equal(denied,1);
  let stopped=false;await assert.rejects(run(makeAdapter(fixtures,{check:async()=>{if(stopped)throw Object.assign(Error(),{name:'AbortError'});},accept:()=>{stopped=true;}}).adapter),{name:'AbortError'});
});
test('unknown or non-monotone date disables early cutoff',async()=>{
  const day=new Date(2026,0,2).getTime()/1000;
  const rows=fixtures.map((m,i)=>({...m,date:i===3?null:day-i*86400}));
  const r=await run(makeAdapter(rows).adapter,{rangeMode:'since',dateFrom:'2026-01-01'});
  assert.equal(r.collection.termination,'api_history_end');assert.equal(r.collection.undated,1);
});
test('strict top-level parsing keeps forwards and reply attachments without promoting them',()=>{
  const attachment={type:'photo',photo:{sizes:[{url:'https://test.userapi.com/s.jpg',width:10,height:10},{url:'https://test.userapi.com/l.jpg',width:100,height:100}]}};
  const page=normalizeHistoryPage({count:1,items:[{...row(8),reply_message:{...row(7),attachments:[attachment]},fwd_messages:[{...row(6),attachments:[attachment]}]}]},peer);
  assert.equal(page.messages.length,1);assert.equal(page.messages[0].reply.id,7);
  assert.deepEqual(collectMediaReferences(page.messages).map(x=>x.url),['https://test.userapi.com/l.jpg']);
});
