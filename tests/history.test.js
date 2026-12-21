import test from 'node:test';
import assert from 'node:assert/strict';
import {walkHistory} from '../src/modules/dialogs/history.js';
import {resolvePeriod,selectMessages} from '../src/modules/dialogs/period.js';
const rows=Array.from({length:80},(_,i)=>({conversation_message_id:i+1,peer_id:1,date:new Date(2026,10,Math.floor(i/10)+1,i%10).toISOString(),text:String(i+1)}));
function adapter(scope,{preloaded=false,stall=false,cancelAt=null,undated=false}={}){
  let position=30,steps=0;
  const store=new Map(preloaded?[[1,rows[0]]]:[]);
  return {store,api:{
    async check(){if(cancelAt!=null&&steps>=cancelAt)throw Object.assign(new Error('cancel'),{name:'AbortError'});},
    read(){
      const visible=rows.slice(position,position+8).map(m=>undated?{...m,date:''}:m);
      for(const row of visible) store.set(row.conversation_message_id,row);
      return {visible,position,atNewest:position===72,atOldest:position===0,count:store.size,selected:selectMessages([...store.values()],scope).length,signature:JSON.stringify([position,store.size])};
    },
    move(direction){if(direction==='newest')position=72;else if(!stall)position=Math.max(0,position-5);steps++;},
    wait:async()=>{},progress(){}
  }};
}
test('full history walks overlapping virtual windows and reaches all 80',async()=>{
  const scope=resolvePeriod({rangeMode:'all'}); const a=adapter(scope);
  const r=await walkHistory(a.api,scope);
  assert.equal(a.store.size,80);assert.equal(r.termination,'history_top_quiet');assert(r.newestSettled&&r.reachedStart);
});
test('period crosses actual viewport, not preloaded old cached message',async()=>{
  const scope=resolvePeriod({rangeMode:'custom',dateFrom:'2026-11-03',dateTo:'2026-11-05'});
  const a=adapter(scope,{preloaded:true}); const r=await walkHistory(a.api,scope);
  assert.equal(r.termination,'start_date_crossed');
  assert.deepEqual(selectMessages([...a.store.values()],scope).map(m=>m.conversation_message_id).sort((a,b)=>a-b),Array.from({length:30},(_,i)=>i+21));
  assert(!r.reachedStart);
});
test('only upper date loads oldest and recent range stops after N distinct CMIDs',async()=>{
  const upper=resolvePeriod({rangeMode:'custom',dateTo:'2026-11-02'}), a=adapter(upper);
  assert((await walkHistory(a.api,upper)).reachedStart);
  assert.equal(selectMessages([...a.store.values()],upper).length,20);
  const recent=resolvePeriod({rangeMode:'recent',recentCount:15}), b=adapter(recent);
  assert.equal((await walkHistory(b.api,recent)).termination,'recent_count_reached');
  assert.deepEqual(selectMessages([...b.store.values()],recent).map(m=>m.conversation_message_id),Array.from({length:15},(_,i)=>66+i));
});
test('unknown dates never trigger date cutoff, stalled scroll reported, abort works',async()=>{
  const scope=resolvePeriod({rangeMode:'custom',dateFrom:'2026-11-05'});
  const a=adapter(scope,{undated:true});
  assert((await walkHistory(a.api,scope)).reachedStart);assert.equal(selectMessages([...a.store.values()],scope).length,0);
  assert.equal((await walkHistory(adapter(scope,{stall:true}).api,scope)).termination,'scroll_stalled');
  await assert.rejects(walkHistory(adapter(scope,{cancelAt:3}).api,scope),{name:'AbortError'});
});
