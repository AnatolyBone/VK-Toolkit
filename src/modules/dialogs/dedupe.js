import { messageTime } from './period.js';

export function messageKey(message) {
  if (message.conversation_message_id != null) return `cmid:${message.conversation_message_id}`;
  if (message.id != null) return `id:${message.id}`;
  return `fallback:${message.peer_id || ''}:${message.date || ''}:${message.text || ''}`;
}

export class MessageStore {
  constructor() { this.messages = new Map(); this.byId = new Map(); }
  clear() { this.messages.clear(); this.byId.clear(); }
  add(message) {
    const key=messageKey(message);
    const id=message.id!=null?String(message.id):null;
    const indexed=id!=null?this.byId.get(id):null;
    const alternate=indexed&&indexed!==key?this.messages.get(indexed):null;
    // The global message ID is a stronger match than mutable DOM text and
    // dates. Never collapse two different messages merely for equal text.
    let target=key;
    let previous=this.messages.get(key);
    if(alternate&&Number(alternate.peer_id)===Number(message.peer_id)){
      if(message.conversation_message_id==null&&alternate.conversation_message_id!=null){
        target=indexed;previous=alternate;
      }else if(message.conversation_message_id!=null&&alternate.conversation_message_id==null){
        previous=previous?mergeMessages(previous,alternate):alternate;
        this.messages.delete(indexed);
      }
    }
    const merged=previous?mergeMessages(previous,message):message;
    // Preserve the known CMID / global ID when upgrading DOM-only rows.
    if(id!=null)this.byId.set(id,target);
    if(merged.id!=null)this.byId.set(String(merged.id),target);
    if(previous&&target===key&&this.messages.has(target)&&JSON.stringify(this.messages.get(target))===JSON.stringify(merged))return false;
    if(previous&&target!==key&&JSON.stringify(previous)===JSON.stringify(merged))return false;
    this.messages.set(target,merged);
    return true;
  }

  addMany(messages) { return messages.reduce((count, message) => count + Number(this.add(message)), 0); }
  values() {
    return [...this.messages.values()].sort((a, b) => (a.conversation_message_id ?? Infinity) - (b.conversation_message_id ?? Infinity) || String(a.date).localeCompare(String(b.date)));
  }
  stats() {
    return { count: this.messages.size, ...analyzeCmids(this.values()) };
  }

}

function mergeMessages(left,right) {
  const preferred=left.source==='network'&&right.source!=='network'?left:right.source==='network'&&left.source!=='network'?right:left;
  const other=preferred===left?right:left;
  const merged={...other,...preferred};
  merged.id=preferred.id??other.id;
  merged.conversation_message_id=preferred.conversation_message_id??other.conversation_message_id;
  if(!merged.text&&other.text)merged.text=other.text;
  if(!merged.author&&other.author)merged.author=other.author;
  const precision=m=>messageTime(m)==null?0:m.datePrecision==='day'?1:m.datePrecision==='minute'?2:3;
  const date=precision(other)>precision(preferred)?other:preferred;
  if(precision(date)){
    merged.date=date.date;merged.dateVerified=true;
    merged.datePrecision=date.datePrecision||'exact';merged.dateSource=date.dateSource||date.source;
  }else{merged.date='';merged.dateVerified=false;merged.datePrecision=null;}
  if(!merged.attachments?.length&&other.attachments?.length)merged.attachments=other.attachments;
  if(!merged.reply&&other.reply)merged.reply=other.reply;
  if(!merged.forwarded?.length&&other.forwarded?.length)merged.forwarded=other.forwarded;
  return merged;
}

export function analyzeCmids(messages, unloadedThreshold = 20) {
  const ids = [...new Set(messages.map((item) => item.conversation_message_id).filter(Number.isFinite))].sort((a, b) => a - b);
  if (!ids.length) return { min: null, max: null, gaps: 0, uncollected: 0, missingTotal: 0, missingRanges: [], uncollectedRanges: [], segments: [], coverage: null };
  const missingRanges = []; const uncollectedRanges = []; const segments = [];
  let segmentStart = ids[0]; let gaps = 0; let uncollected = 0;
  for (let index = 1; index < ids.length; index++) {
    const previous = ids[index - 1]; const current = ids[index];
    if (current === previous + 1) continue;
    segments.push({ from: segmentStart, to: previous, count: previous - segmentStart + 1 });
    const range = { from: previous + 1, to: current - 1, count: current - previous - 1 };
    if (range.count > unloadedThreshold) { uncollectedRanges.push(range); uncollected += range.count; }
    else { missingRanges.push(range); gaps += range.count; }
    segmentStart = current;
  }
  segments.push({ from: segmentStart, to: ids.at(-1), count: ids.at(-1) - segmentStart + 1 });
  const min = ids[0]; const max = ids.at(-1); const span = max - min + 1;
  return { min, max, gaps, uncollected, missingTotal: gaps + uncollected, missingRanges, uncollectedRanges, segments, coverage: Math.round((ids.length / span) * 10_000) / 100 };
}
