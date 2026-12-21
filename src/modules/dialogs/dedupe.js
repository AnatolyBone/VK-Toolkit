import { messageTime } from './period.js';

export function messageKey(message) {
  if (message.conversation_message_id != null) return `cmid:${message.conversation_message_id}`;
  if (message.id != null) return `id:${message.id}`;
  return `fallback:${message.peer_id || ''}:${message.date || ''}:${message.text || ''}`;
}

export class MessageStore {
  constructor() { this.messages = new Map(); this.fallbackKeys = new Set(); }
  clear() { this.messages.clear(); this.fallbackKeys.clear(); }
  add(message) {
    const key = messageKey(message);
    const previous = this.messages.get(key);
    if (message.conversation_message_id != null) {
      const fallback = this.findFallback(message);
      if (fallback) { this.messages.delete(fallback[0]); this.fallbackKeys.delete(fallback[0]); }
    } else if (this.hasNetworkEquivalent(message)) {
      return false;
    }
    if (!previous) { this.messages.set(key,message); if (message.conversation_message_id==null) this.fallbackKeys.add(key); return true; }
    const preferred = previous.source === 'network' && message.source !== 'network' ? previous : message.source === 'network' && previous.source !== 'network' ? message : previous;
    const other = preferred === previous ? message : previous;
    const merged = {...other,...preferred};
    if (messageTime(preferred)!=null) merged.dateVerified=true;
    if (messageTime(preferred)==null && messageTime(other)!=null) {
      merged.date=other.date; merged.dateVerified=other.dateVerified !== false;
    }
    if (!merged.attachments?.length && other.attachments?.length) merged.attachments=other.attachments;
    if (JSON.stringify(previous)===JSON.stringify(merged)) return false;
    this.messages.set(key,merged);
    return true;
  }
  addMany(messages) { return messages.reduce((count, message) => count + Number(this.add(message)), 0); }
  values() {
    return [...this.messages.values()].sort((a, b) => (a.conversation_message_id ?? Infinity) - (b.conversation_message_id ?? Infinity) || String(a.date).localeCompare(String(b.date)));
  }
  stats() {
    return { count: this.messages.size, ...analyzeCmids(this.values()) };
  }

  findFallback(message) {
    if (message.conversation_message_id == null) return null;
    for(const key of this.fallbackKeys) {const item=this.messages.get(key);if(item&&equivalentContent(item,message))return [key,item];}
    return null;
  }
  hasNetworkEquivalent(message) {
    return [...this.messages.values()].some((item) => item.conversation_message_id != null && equivalentContent(item, message));
  }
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

function equivalentContent(left, right) {
  if (Number(left.peer_id) !== Number(right.peer_id)) return false;
  if (normalizeText(left.text) !== normalizeText(right.text)) return false;
  if (left.id != null && right.id != null) return Number(left.id) === Number(right.id);
  const leftTime=messageTime(left), rightTime=messageTime(right);
  return leftTime!=null && rightTime!=null && Math.floor(leftTime/60000)===Math.floor(rightTime/60000) && Boolean(left.text || right.text);
}
function normalizeText(value) { return String(value || '').replace(/\s+/g, ' ').trim(); }

