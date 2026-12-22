import test from 'node:test';
import assert from 'node:assert/strict';
import {exportDialog} from '../src/modules/dialogs/exporter.js';
import {resolvePeriod} from '../src/modules/dialogs/period.js';

function entries(zip){
  const files=new Map();const view=new DataView(zip.buffer,zip.byteOffset,zip.byteLength);let pos=0;
  while(pos+30<=zip.length&&view.getUint32(pos,true)===0x04034b50) {
    const size=view.getUint32(pos+18,true),nameLength=view.getUint16(pos+26,true),extra=view.getUint16(pos+28,true);
    const name=new TextDecoder().decode(zip.slice(pos+30,pos+30+nameLength));
    const start=pos+30+nameLength+extra;
    files.set(name,zip.slice(start,start+size));pos=start+size;
  }
  return files;
}
test('real ZIP export filters media and records actual / requested dates, including empty period',async()=>{
  const messages=[1,2,3,4].map((day,i)=>({id:i+1,conversation_message_id:i+1,peer_id:42,source:'network',date:new Date(2026,10,day,23,59).toISOString(),text:'message '+day,author:'Alice',attachments:[`https://test.userapi.com/photo-${day}.jpg`]}));
  messages.push({...messages[3],id:5,conversation_message_id:5,date:'',dateVerified:false,attachments:[]});
  const snapshot={peerId:42,title:'Synthetic',messages,collection:{reachedStart:false,newestSettled:true,termination:'start_date_crossed',iteration:9}};
  let captured,filename;
  const fetched=[];
  const oldCreate=URL.createObjectURL,oldRevoke=URL.revokeObjectURL,oldTimeout=globalThis.setTimeout;
  globalThis.document={createElement:()=>({click(){filename=this.download;}})};
  URL.createObjectURL=blob=>{captured=blob;return 'blob:test';};URL.revokeObjectURL=()=>{};
  globalThis.setTimeout=(fn,ms,...args)=>ms===60000?0:oldTimeout(fn,ms,...args);
  globalThis.chrome={runtime:{getManifest:()=>({version:'0.13.2'}),sendMessage:async msg=>{
    if(msg.type==='media:fetch'){fetched.push(msg.url);return {ok:true,token:'fake',size:3,chunks:1,contentType:'image/jpeg'};}
    if(msg.type==='media:chunk')return {ok:true,base64:'AQID'};
    return {ok:true};
  }}};
  const exportFor=async(from,to,options={})=>{
    const scope=resolvePeriod({rangeMode:'custom',dateFrom:from,dateTo:to});
    const result=await exportDialog(snapshot,{settings:{resolvedPeriod:scope,downloadMedia:true,...options}});
    return {result,files:entries(new Uint8Array(await captured.arrayBuffer()))};
  };
  try {
    let output=await exportFor('2026-11-02','2026-11-03');
    const parse=(files,name)=>JSON.parse(new TextDecoder().decode(files.get('VK Dialog Export/'+name)));
    let report=parse(output.files,'archive.json');
    assert.equal(output.result.count,2);assert.equal(report.schemaVersion,7);
    assert.deepEqual(parse(output.files,'dialog.json').map(m=>m.id),[2,3]);
    assert.deepEqual(fetched,['https://test.userapi.com/photo-2.jpg','https://test.userapi.com/photo-3.jpg']);
    assert.equal(report.requestedPeriod.excludedWithoutDate,1);assert.equal(report.requestedPeriod.selectedCount,2);
    assert.equal(report.collection.termination,'start_date_crossed');assert.equal(report.media.downloaded,2);
    assert(filename.includes('2026-11-02_to_2026-11-03'));
    assert.equal([...output.files.keys()].filter(k=>k.includes('/media/')&&!k.endsWith('/')).length,2);
    // Verify every manifest entry's recorded SHA-256 from the actual ZIP.
    for(const entry of report.files) {
      const file=output.files.get('VK Dialog Export/'+entry.path);
      assert(file);assert.equal(file.length,entry.bytes);
      const digest=Buffer.from(await crypto.subtle.digest('SHA-256',file)).toString('hex');
      assert.equal(digest,entry.sha256);
    }
    output=await exportFor('2026-12-01','2026-12-02');
    report=parse(output.files,'archive.json');
    assert.equal(report.messages.count,0);assert.equal(report.requestedPeriod.excludedWithoutDate,1);
    assert.deepEqual(parse(output.files,'dialog.json'),[]);
    assert.equal(fetched.length,2);
    output=await exportFor('2026-11-02','2026-11-03',{downloadMedia:false,includeUndated:true});
    report=parse(output.files,'archive.json');
    assert.equal(report.messages.count,2);
    assert.equal(report.media.downloadSkipped,true);
    assert.equal(report.media.unavailable.length,0);
    assert.equal(report.media.skipped.length,2);
    assert.equal(report.requestedPeriod.undatedSavedSeparately,1);
    assert.equal(parse(output.files,'undated-messages.json').messages[0].id,5);
    assert.deepEqual(parse(output.files,'failed-media.json'),[]);
    assert.equal(parse(output.files,'linked-media.json').length,2);
    assert.equal(fetched.length,2);
    const diagnostic=parse(output.files,'date-diagnostics.json');
    assert.equal(diagnostic.withoutDate,1);assert.equal(diagnostic.bySource.network.total,5);
    assert(!JSON.stringify(diagnostic).includes('Alice'));assert(!JSON.stringify(diagnostic).includes('photo-'));
    output=await exportFor('2026-11-02','2026-11-03',{downloadMedia:false,includeUndated:true,anonymize:true});
    const undated=parse(output.files,'undated-messages.json').messages[0];
    assert.equal(undated.id,null);assert.notEqual(undated.author,'Alice');assert.deepEqual(undated.attachments,[]);
    output=await exportFor('2026-11-02','2026-11-03',{downloadMedia:false});
    assert(!output.files.has('VK Dialog Export/undated-messages.json'));
  } finally {URL.createObjectURL=oldCreate;URL.revokeObjectURL=oldRevoke;globalThis.setTimeout=oldTimeout;delete globalThis.chrome;delete globalThis.document;}
});
