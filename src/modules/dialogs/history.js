import { contains, messageTime } from './period.js';
import { messageKey } from './dedupe.js';

// The walker only stops for a date when the *currently visible* window has
// moved entirely before that date. Cached/preloaded messages elsewhere in
// the list cannot trigger an early stop. No private API calls.
export async function walkHistory(adapter, scope, { quietRounds = 8, newestRounds = 4 } = {}) {
  const visited = new Set();
  let iteration = 0, unchanged = 0, newestSettled = false;
  const read = async () => {
    await adapter.check();
    const snapshot = await adapter.read();
    for (const message of snapshot.visible) if (Number.isFinite(message.conversation_message_id)) visited.add(messageKey(message));
    return snapshot;
  };
  if (!scope.autoCollect) return {termination:'collected_only',iteration,newestSettled,reachedStart:false};
  let previous = '', stable = 0;
  // Seek newest UI position first; then walk overlapping viewports upward.
  // Some app layouts fetch additional newer messages when the bottom is hit.
  for (let i=0;i<80;i++) {
    await adapter.check();
    adapter.move('newest',true);
    await adapter.wait(true);
    const snap = await read();
    const signature = snap.signature;
    stable = snap.atNewest && signature===previous ? stable+1 : 0;
    previous=signature;
    adapter.progress({phase:'newest',iteration:i+1,unchanged:stable,count:snap.count,selected:snap.selected});
    if (stable>=newestRounds) {newestSettled=true;break;}
  }
  visited.clear(); // only count viewports seen on the upward walk
  let snap=await read();
  let stalled=0;
  while (true) {
    await adapter.check();
    if (scope.fromMs!=null && snap.visible.length && snap.visible.every(m=>messageTime(m)!=null&&messageTime(m)<scope.fromMs)) {
      return {termination:'start_date_crossed',iteration,newestSettled,reachedStart:false};
    }
    if (scope.mode==='recent' && newestSettled && visited.size>=scope.recentCount) {
      return {termination:'recent_count_reached',iteration,newestSettled,reachedStart:false};
    }
    if (snap.atOldest && unchanged>=quietRounds) return {termination:'history_top_quiet',iteration,newestSettled,reachedStart:true};
    if (stalled>=quietRounds) return {termination:'scroll_stalled',iteration,newestSettled,reachedStart:false};
    const before=snap;
    adapter.move('older',false);
    await adapter.wait(before.atOldest);
    snap=await read();
    iteration++;
    const changed=snap.signature!==before.signature;
    unchanged=snap.atOldest&&!changed?unchanged+1:0;
    stalled=!snap.atOldest&&!changed&&Math.abs(snap.position-before.position)<1?stalled+1:0;
    adapter.progress({phase:'older',iteration,unchanged,count:snap.count,selected:snap.selected,visible:snap.visible.filter(m=>contains(scope,m)).length});
  }
}
