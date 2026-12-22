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

function pagedAdapter({canLoad=true,delayFirst=false}={}){
  // Visible history initially begins in September; older data is loaded only
  // after retryEdge moves away from the top and re-arms the history loader.
  const history=Array.from({length:120},(_,i)=>({conversation_message_id:i+1,peer_id:42,date:new Date(2026,Math.floor(i/10),1+(i%10),12).toISOString(),text:String(i+1)}));
  let floor=80,pos=112,retries=0,pending=0,waits=0;
  let cache=new Map();
  return {cache,get retries(){return retries;},get waits(){return waits;},api:{
    async check(){},
    read(){
      const visible=history.slice(pos,pos+8);for(const row of visible)cache.set(row.conversation_message_id,row);
      return {visible,position:pos-floor,atOldest:pos===floor,atNewest:pos===112,loading:pending>0,count:cache.size,selected:cache.size,signature:JSON.stringify([pos,floor,cache.size])};
    },
    move(direction){if(direction==='newest')pos=112;else pos=Math.max(floor,pos-5);if(delayFirst&&pos===floor&&floor===80&&waits===0)pending=4;},
    async wait(){if(pending>0){waits++;pending--;if(!pending&&canLoad)floor=0;}},
    async retryEdge(){retries++;if(canLoad)floor=0;},
    progress(){}
  }};
}
test('history initially stuck in September is re-armed and reaches January',async()=>{
  const scope=resolvePeriod({rangeMode:'custom',dateFrom:'2026-01-01',dateTo:'2026-12-31'});
  const a=pagedAdapter();
  const result=await walkHistory(a.api,scope,{quietRounds:2,newestRounds:1});
  assert.equal(a.retries,1);
  assert(result.reachedStart);assert.equal(result.oldestVisibleCmid,1);
  assert.equal(a.cache.size,120);
});
test('September stall never claims full history if VK still refuses older pages',async()=>{
  const a=pagedAdapter({canLoad:false});
  const result=await walkHistory(a.api,resolvePeriod({rangeMode:'custom',dateFrom:'2026-01-01',dateTo:'2026-12-31'}),{quietRounds:2,newestRounds:1,edgeRetries:3});
  assert.equal(a.retries,3);assert.equal(result.termination,'history_top_unconfirmed');
  assert.equal(result.reachedStart,false);assert.equal(result.topReached,true);
  assert.equal(new Date(result.oldestVisibleDate).getMonth(),8);assert.equal(a.cache.size,40);
});
test('an active VK history loader is waited for instead of treated as end of history',async()=>{
  const a=pagedAdapter({delayFirst:true});
  const result=await walkHistory(a.api,resolvePeriod({rangeMode:'all'}),{quietRounds:2,newestRounds:1});
  assert(result.reachedStart);assert.equal(a.cache.size,120);assert.equal(a.retries,0);assert.equal(a.waits,4);
});
