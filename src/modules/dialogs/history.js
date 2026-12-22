import { contains, messageTime } from './period.js';
import { messageKey } from './dedupe.js';

// Scroll through overlapping visible windows. A temporarily stable scrollTop
// is NOT proof that VK has loaded the beginning of a conversation.
export async function walkHistory(adapter, scope, { quietRounds=8, newestRounds=4, edgeRetries=3, loadingRounds=45 } = {}) {
  const visited = new Set();
  let iteration=0,unchanged=0,newestSettled=false,minCmid=Infinity,oldestTime=Infinity;
  let retryCount=0, edgeAttempts=0, stalled=0, loadingWait=0, crossed=0;
  let oldestCmidAtProgress=Infinity, oldestTimeAtProgress=Infinity;
  const read=async()=>{
    await adapter.check();
    const snapshot=await adapter.read();
    for(const message of snapshot.visible){
      if(Number.isFinite(message.conversation_message_id)){
        visited.add(messageKey(message));minCmid=Math.min(minCmid,message.conversation_message_id);
      }
      const time=messageTime(message);
      if(time!=null)oldestTime=Math.min(oldestTime,time);
    }
    return snapshot;
  };
  const report=(snap,phase,extra={})=>adapter.progress({phase,iteration,unchanged,count:snap.count,selected:snap.selected,visible:snap.visible.filter(m=>contains(scope,m)).length,oldestVisibleDate:Number.isFinite(oldestTime)?new Date(oldestTime).toISOString():null,retryCount,...extra});
  const result=(termination,extra={})=>({termination,iteration,newestSettled,reachedStart:false,retryCount,oldestVisibleDate:Number.isFinite(oldestTime)?new Date(oldestTime).toISOString():null,oldestVisibleCmid:Number.isFinite(minCmid)?minCmid:null,...extra});
  if(!scope.autoCollect)return result('collected_only');

  let previous='',stable=0;
  for(let i=0;i<80;i++){
    await adapter.check();
    adapter.move('newest',true);
    await adapter.wait(true);
    const snap=await read();
    stable=snap.atNewest&&!snap.loading&&snap.signature===previous?stable+1:0;
    previous=snap.signature;
    report(snap,'newest',{iteration:i+1,unchanged:stable});
    if(stable>=newestRounds){newestSettled=true;break;}
  }
  visited.clear();minCmid=Infinity;oldestTime=Infinity;
  let snap=await read();
  while(true){
    await adapter.check();
    const datedBefore=scope.fromMs!=null&&snap.visible.length>0&&snap.visible.every(m=>{
      const t=messageTime(m);return t!=null&&m.dateSource!=='cmid-neighbors'&&t<scope.fromMs;
    });
    // Confirm with another read; don't terminate on a single transient DOM window.
    crossed=datedBefore&&!snap.loading?crossed+1:0;
    if(crossed>=2)return result('start_date_crossed');
    if(scope.mode==='recent'&&newestSettled&&visited.size>=scope.recentCount)return result('recent_count_reached');

    if(snap.loading){
      loadingWait++;
      if(loadingWait>=loadingRounds)return result('history_loading_timeout',{topReached:Boolean(snap.atOldest)});
      report(snap,'waiting');
      await adapter.wait(true);
      snap=await read();iteration++;
      continue;
    }
    loadingWait=0;
    // At a stuck boundary, re-arm infinite scrolling by moving away then back.
    // Retry budget resets only after actually seeing an older CMID or date.
    if(minCmid<oldestCmidAtProgress||oldestTime<oldestTimeAtProgress){
      oldestCmidAtProgress=minCmid;oldestTimeAtProgress=oldestTime;edgeAttempts=0;
    }
    if((snap.atOldest&&unchanged>=quietRounds)||stalled>=quietRounds){
      const atTop=snap.atOldest;
      if(atTop&&(minCmid===1||snap.startMarker)&&snap.visible.length){
        return result('history_top_quiet',{reachedStart:true,topReached:true});
      }
      if(edgeAttempts>=edgeRetries){
        return result(atTop?'history_top_unconfirmed':'scroll_stalled',{topReached:atTop});
      }
      edgeAttempts++;retryCount++;
      report(snap,'retry',{attempt:edgeAttempts,maxAttempts:edgeRetries});
      if(adapter.retryEdge)await adapter.retryEdge(edgeAttempts,atTop);
      else {adapter.move('older',false);await adapter.wait(true);}
      await adapter.check();
      snap=await read();iteration++;unchanged=0;stalled=0;crossed=0;
      continue;
    }

    const before=snap;
    adapter.move('older',false);
    await adapter.wait(before.atOldest);
    snap=await read();iteration++;
    const changed=snap.signature!==before.signature;
    unchanged=snap.atOldest&&!changed?unchanged+1:0;
    stalled=!snap.atOldest&&!changed&&Math.abs(snap.position-before.position)<1?stalled+1:0;
    report(snap,'older');
  }
}
