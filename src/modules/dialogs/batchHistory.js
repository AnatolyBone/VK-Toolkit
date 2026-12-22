import { normalizeHistoryPage } from './parser.js';
import { contains, messageTime } from './period.js';
import { messageKey } from './dedupe.js';

export const BATCH_SIZE=200;
const OVERLAP=5;
export class HistoryBatchError extends Error {
  constructor(code){super(code);this.code=code;}
}
const same=(a,b)=>a.length===b.length&&a.every((v,i)=>v===b[i]);

// Each run starts at offset zero, independent of the local cache. Overlap and
// a final head check detect offset shifts due to concurrent additions/removals.
export async function collectBatches(adapter, scope, peerId, {size=BATCH_SIZE,overlap=OVERLAP}={}){
  if(!Number.isInteger(size)||overlap<1||overlap>=size)throw new HistoryBatchError('invalid_page_size');
  let offset=0,total=null,previous=[],head=[],oldest=Infinity,lastTime=Infinity;
  let ordered=true,undated=0,selected=0,pages=0,retries=0;
  const seen=new Set(),messages=[];
  const request=async(offset,count)=>{
    for(let attempt=0;;attempt++){
      await adapter.check();
      try{
        const raw=await adapter.page({peerId,offset,count});
        await adapter.check();
        return normalizeHistoryPage(raw,peerId,count);
      }catch(error){
        await adapter.check();
        if(!['rate_limit','temporary'].includes(error.code)||attempt>=2)throw error;
        retries++;await adapter.wait(2000*2**attempt);
      }
    }
  };
  const report=()=>({phase:'batch',iteration:pages,count:messages.length,total,selected:scope.mode==='recent'?Math.min(scope.recentCount,messages.length):selected,oldestVisibleDate:Number.isFinite(oldest)?new Date(oldest).toISOString():null,retryCount:retries});
  let termination;
  for(;;){
    const page=await request(offset,size);pages++;
    if(total==null)total=page.count;
    if(page.count!==total)throw new HistoryBatchError('history_changed');
    const keys=page.messages.map(messageKey);
    if(new Set(keys).size!==keys.length)throw new HistoryBatchError('duplicate_page_items');
    const expected=Math.min(size,total-offset);
    // A short response is not EOF if the API advertises more items.
    if(page.messages.length!==expected)throw new HistoryBatchError('unexpected_page_length');
    const repeated=offset?overlap:0;
    if(offset&&!same(previous.slice(-repeated),keys.slice(0,repeated)))throw new HistoryBatchError('page_overlap_mismatch');
    const next=page.messages.slice(repeated);
    for(const m of next){
      const key=messageKey(m);
      if(seen.has(key))throw new HistoryBatchError('duplicate_history_item');
      seen.add(key);messages.push(m);
      const time=messageTime(m);
      if(time==null){undated++;ordered=false;}
      else {if(time>lastTime)ordered=false;lastTime=time;oldest=Math.min(oldest,time);}
      if(contains(scope,m))selected++;
    }
    if(!offset)head=keys.slice(0,Math.min(5,keys.length));
    previous=keys;adapter.accept?.(next);adapter.progress?.(report());
    if(messages.length===total){termination='api_history_end';break;}
    if(scope.mode==='recent'&&messages.length>=scope.recentCount){termination='api_recent_count';break;}
    // Require a complete page older than the lower bound. If a date was
    // missing or out of order, continue through the full history instead.
    if(scope.fromMs!=null&&ordered&&next.length&&next.every(m=>messageTime(m)<scope.fromMs)){
      termination='api_date_boundary';break;
    }
    offset+=page.messages.length-overlap;
    await adapter.wait(800);
  }
  await adapter.wait(800);
  const verification=await request(0,Math.max(1,head.length));
  if(verification.count!==total||!same(head,verification.messages.map(messageKey)))throw new HistoryBatchError('history_changed');
  await adapter.check();
  return {messages,collection:{...report(),method:'api',termination,reachedStart:termination==='api_history_end',newestSettled:true,verifiedFromServer:true,unverifiedGaps:0,serverTotal:total,serverFetched:messages.length,undated,coverageVerified:termination!=='api_date_boundary'||ordered}};
}
