const MESSAGE_SELECTORS = [
  '[data-cmid]', '[data-conversation-message-id]', '.im-mess[data-msgid]',
  '[data-testid="message"]', '[data-testid*="message-item"]', '[data-message-id]',
  '[class*="MessageItem"]', '[class*="HistoryMessage"]',
  '.ConvoHistory__messageBlock', '[data-msgid]', '[data-messageid]',
].join(',');

export function isMessagesPage() {
  return /^\/(?:im|mail)(?:\/|$)/.test(location.pathname) || /(?:^|[?&])(sel|peer)=/.test(location.search);
}

export function getPeerId() {
  const params = new URLSearchParams(location.search);
  const queryPeer = params.get('sel') || params.get('peer') || params.get('peer_id');
  const pathPeer = location.pathname.match(/\/(?:im\/convo|im|mail)\/(-?\d+)/)?.[1];
  const domPeer = document.querySelector('[data-peer-id], [data-peer]')?.dataset.peerId
    || document.querySelector('[data-peer-id], [data-peer]')?.dataset.peer;
  const value = queryPeer || pathPeer || domPeer;
  if (/^c\d+$/.test(value || '')) return 2_000_000_000 + Number(value.slice(1));
  return value && /^-?\d+$/.test(value) ? Number(value) : null;
}

export function getDialogTitle() {
  const selectors = [
    '[data-testid="conversation-header-title"]',
    '.ConvoHeader__title',
    '.ConvoHeader__peerTitle',
    '.im-page--title-main-inner',
    '[class*="ConvoHeader"] [class*="Title"]',
  ];
  for (const selector of selectors) {
    const text = document.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim();
    if (text) return text;
  }
  return '';
}

const CANONICAL_ROWS='.ConvoHistory__messageBlock,[data-cmid],[data-conversation-message-id],.im-mess[data-msgid]';
const HISTORY_CONTAINER='[data-testid="conversation-messages"],[data-testid="message-list"],[role="log"],.im-page--history,.im-page--chat-body,.MailHistory,[class*="ConversationMessages"],[class*="MessageList"],[class*="ChatHistory"],.ConvoHistory,[class*="ConvoHistory__scroll"],[class*="ConvoHistory__list"]';

export function findMessageContainer(preferred=null) {
  const usable=node=>node&&node.isConnected&&node.clientHeight>=120&&node.clientWidth>=200;
  // Only rank scroll containers that actually contain rendered message rows.
  // A sidebar or some outer page elements can themselves be scrollable.
  const canonical=[...document.querySelectorAll(CANONICAL_ROWS)].filter(row=>!row.closest(CONTEXT_SELECTOR));
  const rows=(canonical.length?canonical:[...document.querySelectorAll(MESSAGE_SELECTORS)].filter(row=>!row.closest(CONTEXT_SELECTOR))).filter(row=>row.getBoundingClientRect().height>0);
  const candidates=new Map();
  for(const row of rows.slice(0,100)){
    const scroll=closestScrollable(row,true);
    if(!scroll)continue;
    candidates.set(scroll,(candidates.get(scroll)||0)+1);
  }
  if(usable(preferred)&&rows.some(row=>preferred.contains(row))&&candidates.has(preferred)){
    candidates.set(preferred,candidates.get(preferred)+0.25);
  }
  const ranked=[...candidates.entries()].sort((a,b)=>b[1]-a[1]);
  if(ranked.length)return ranked[0][0];
  const explicit=[...document.querySelectorAll(HISTORY_CONTAINER)].filter(usable);
  if(rows.length){
    const viewport=explicit.find(node=>rows.some(row=>node.contains(row)));
    if(viewport)return closestScrollable(viewport,true)||viewport;
    const scrolling=document.scrollingElement;
    if(usable(scrolling)&&isScrollable(scrolling)&&rows.some(row=>scrolling.contains(row)))return scrolling;
    return null;
  }
  // An empty/short conversation can have a designated history viewport.
  if(usable(preferred)&&explicit.some(node=>node===preferred||preferred.contains(node)))return preferred;
  const viewport=explicit.find(node=>node.matches('[data-testid="conversation-messages"],[data-testid="message-list"],.im-page--history,.MailHistory,[class*="ConversationMessages"],[class*="MessageList"],[class*="ChatHistory"]'));
  return viewport?(closestScrollable(viewport,true)||viewport):null;
}
function closestScrollable(element, allowShort=false) {
  let node=element;
  while(node&&node!==document.body&&node!==document.documentElement){
    if(isScrollable(node)||(allowShort&&node.clientHeight>=120&&node.clientWidth>=200&&/(auto|scroll|overlay)/.test(getComputedStyle(node).overflowY)))return node;
    node=node.parentElement;
  }
  return null;
}
function isScrollable(element){
  return Boolean(element&&element.clientHeight>=120&&element.clientWidth>=200&&element.scrollHeight>element.clientHeight+2&&/(auto|scroll|overlay)/.test(getComputedStyle(element).overflowY));
}

export function historyLoading(container){
  if(!container)return false;
  if(container.getAttribute?.('aria-busy')==='true')return true;
  return [...container.querySelectorAll('[aria-busy="true"],[role="progressbar"],[data-testid*="history-loader"],[data-testid*="message-loader"],[class*="ConvoHistory"][class*="Loader"],.im-page--history-loading')].some(node=>{
    const rect=node.getBoundingClientRect();return rect.height>0&&rect.width>0&&!node.closest(MESSAGE_SELECTORS);
  });
}

export function parseDomMessages(root = document) {
  const nodes = root.matches?.(MESSAGE_SELECTORS) ? [root, ...root.querySelectorAll(MESSAGE_SELECTORS)] : [...root.querySelectorAll(MESSAGE_SELECTORS)];
  return nodes.filter(isTopLevelMessage).map(parseDomMessage).filter(Boolean);
}

export function parseVisibleDomMessages(container) {
  const bounds = container === document.scrollingElement ? {top:0,bottom:innerHeight} : container.getBoundingClientRect();
  const nodes = [...container.querySelectorAll(MESSAGE_SELECTORS)].filter(el => {
    const rect = el.getBoundingClientRect();
    return rect.height > 0 && rect.bottom > bounds.top && rect.top < bounds.bottom;
  });
  return nodes.filter(isTopLevelMessage).map(parseDomMessage).filter(Boolean);
}

const CONTEXT_SELECTOR = '[class*="ReplyMessage"],[class*="ForwardedMessage"],[class*="QuotedMessage"],[data-testid*="reply"],[data-testid*="forwarded"],.im-mess--reply,.im-mess--fwd';
const DATE_SELECTOR = 'time,.ConvoMessageInfoWithoutBubbles__date,[class*="MessageInfo"][class*="date"],[class*="MessageInfo"] time,[data-testid="message-date"],[data-testid="message-time"],.im-mess--date';
const DAY_SELECTOR = '[data-testid*="date-separator"],[data-testid*="day-separator"],[class*="DateSeparator"],[class*="DaySeparator"],.ConvoHistory__date,.ConvoHistory__dateBlock,[class*="ConvoHistory__date"],.im-mess-stack--date,.im-page--date';

function ownId(node) {
  const d=node?.dataset||{};
  return {cmid:numberFrom(d.cmid||d.conversationMessageId),id:numberFrom(d.msgid||d.messageId||d.messageid)};
}
function isTopLevelMessage(node) {
  if(node.closest?.(CONTEXT_SELECTOR))return false;
  const own=ownId(node);
  const ancestor=node.parentElement?.closest?.(MESSAGE_SELECTORS);
  if(ancestor) {
    const parent=ownId(ancestor);
    if(own.cmid==null&&own.id==null&&ancestor.matches?.('.ConvoHistory__messageBlock'))return false;
    if((parent.cmid!=null||parent.id!=null)&&
      ((own.cmid==null&&own.id==null)||own.cmid!=null&&own.cmid===parent.cmid||own.id!=null&&own.id===parent.id)) return false;
  }
  // Prefer locally identified rows over generic nested wrappers.
  if(own.cmid==null&&own.id==null&&[...node.querySelectorAll(MESSAGE_SELECTORS)].some(child=>{
    if(child.closest?.(CONTEXT_SELECTOR))return false;
    const id=ownId(child);return id.cmid!=null||id.id!=null;
  }))return false;
  return true;
}
function ownNodes(element,selector) {return [...element.querySelectorAll(selector)].filter(n=>!n.closest?.(CONTEXT_SELECTOR));}
function dateValues(node) {
  if(!node)return [];
  const d=node.dataset||{};
  return [d.timestamp,d.date,d.time,d.ts,node.dateTime,node.getAttribute?.('datetime'),node.getAttribute?.('title'),node.getAttribute?.('aria-label')];
}
function extractDomDate(element, dateNodes, now = new Date()) {
  const values=[...dateValues(element),...dateNodes.flatMap(n=>[...dateValues(n),n.textContent])];
  for(const raw of values) {
    const relative=String(raw||'').trim().match(/^(сегодня|вчера|today|yesterday)[ ,]+(?:в |at )?(\d{1,2}):(\d{2})(?::(\d{2}))?$/i);
    if(relative&&+relative[2]<24&&+relative[3]<60&&+(relative[4]||0)<60){const day=parseDayHeading(relative[1],now);day.setHours(+relative[2],+relative[3],+(relative[4]||0),0);return {date:day.toISOString(),datePrecision:relative[4]?'exact':'minute',dateSource:'dom-relative-date'};}
    const date=parseMessageDate(raw);
    if(date){const exact=hasClock(raw);return {date:exact?date:calendarString(new Date(date)),datePrecision:exact?'exact':'day',dateSource:'dom-attribute'};}
  }
  // Exact day headings can supply the day for the clock-only label. Use only
  // a recognizable day separator in this row's ancestors/preceding siblings;
  // never infer the year from an ambiguous "21 декабря" label.
  const day=findDayHeading(element,now);
  if(!day)return {date:'',datePrecision:null,dateSource:null};
  const clock=values.map(v=>String(v||'').trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/)).find(Boolean);
  if(clock&&+clock[1]<24&&+clock[2]<60&&+(clock[3]||0)<60) {
    const moment=new Date(day);moment.setHours(+clock[1],+clock[2],+(clock[3]||0),0);
    return {date:moment.toISOString(),datePrecision:'minute',dateSource:'dom-day-heading'};
  }
  return {date:calendarString(day),datePrecision:'day',dateSource:'dom-day-heading'};
}
function calendarString(date) {
  return [String(date.getFullYear()).padStart(4,'0'),String(date.getMonth()+1).padStart(2,'0'),String(date.getDate()).padStart(2,'0')].join('-');
}
function hasClock(raw) {return /^\d{10}(?:\d{3})?$/.test(String(raw||'').trim())||/\d{1,2}:\d{2}/.test(String(raw||''));}
export function parseDayHeading(raw, now = new Date()) {
  if(raw==null)return null;
  const label=String(raw).trim().replace(/\s+/g,' ');
  const lower=label.toLowerCase();
  if(/^(сегодня|вчера|today|yesterday)$/.test(lower)){
    const day=new Date(now);day.setHours(0,0,0,0);
    if(/^(вчера|yesterday)$/.test(lower))day.setDate(day.getDate()-1);
    return day;
  }
  const parsed=parseMessageDate(label);
  if(!parsed)return null;
  const day=new Date(parsed);day.setHours(0,0,0,0);return day;
}
function findDayHeading(element,now) {
  const read=node=>{
    const candidates=[...dateValues(node),node.textContent];
    return candidates.map(v=>parseDayHeading(v,now)).find(Boolean)||null;
  };
  let row=element;
  for(let level=0;row&&level<5;level++,row=row.parentElement) {
    // Look backwards within a group; an ambiguous newer heading is a hard
    // boundary, not permission to borrow the day from an older group.
    for(let sibling=row.previousElementSibling,steps=0;sibling&&steps<150;sibling=sibling.previousElementSibling,steps++){
      const marker=sibling.matches?.(DAY_SELECTOR)?sibling:[...(sibling.querySelectorAll?.(DAY_SELECTOR)||[])].at(-1);
      if(marker)return read(marker);
    }
    const parent=row.parentElement;
    if(!parent||parent===document.body||parent===document.documentElement)break;
    if(parent.matches?.(DAY_SELECTOR))return read(parent);
    if(parent.matches?.('[data-testid="conversation-messages"],[data-testid="message-list"],[role="log"],.im-page--history,.MailHistory,[class*="ChatHistory"],[class*="MessageList"]'))break;
  }
  return null;
}

export function parseDomMessage(element) {
  const {cmid,id}=ownId(element);
  const peerId = numberFrom(element.dataset.peerId || element.dataset.peer) || getPeerId();
  const textNode = ownNodes(element,'.MessageText, .ConvoMessageWithoutBubble__text, [class*="message__text"], .im-mess--text, [data-testid="message-text"]')[0];
  const authorNode = ownNodes(element,'.ConvoMessageHeader__authorLink, [class*="author"], .im-mess-stack--pname, [data-testid="message-author"]')[0];
  const wrapper=element.closest?.('.ConvoHistory__messageBlock');
  const hasOtherRows=wrapper&&[...wrapper.querySelectorAll(MESSAGE_SELECTORS)].some(n=>{const other=ownId(n);return !n.closest?.(CONTEXT_SELECTOR)&&((other.cmid!=null&&cmid!=null&&other.cmid!==cmid)||(other.id!=null&&id!=null&&other.id!==id));});
  const context=wrapper&&!hasOtherRows?wrapper:element;
  const dateNodes=ownNodes(context,DATE_SELECTOR);
  let date=extractDomDate(element,dateNodes);
  if(!date.date&&context!==element)date=extractDomDate(context,dateNodes);
  const attachments = ownNodes(element,[
    '[class*="Attachment"] a[href]', '[class*="Attachment"] img[src]', '[class*="Attachment"] video[src]', '[class*="Attachment"] audio[src]',
    '[class*="MediaGrid"] a[href]', '[class*="MediaGrid"] img[src]', '[class*="Photo"] img[src]',
    '.MessageText a[href]', 'video[src]', 'audio[src]',
  ].join(',')).map(node=>node.href||node.currentSrc||node.src).filter(Boolean);
  // Generic wrappers without a real message ID or content can be rendered
  // multiple times (virtual windows, reply previews, date separator rows).
  const text=(textNode || (id!=null||cmid!=null?element:null))?.textContent?.trim()||'';
  if(cmid==null&&id==null&&!text&&!attachments.length)return null;
  return normalizeMessage({id,conversation_message_id:cmid,peer_id:peerId,...date,dateVerified:Boolean(date.date),author:authorNode?.textContent?.trim(),text,attachments},'dom');
}

export function parseNetworkPayload(payload) {
  let data;
  try { data = typeof payload?.text === 'string' ? decodeResponse(payload.text) : payload; } catch { return []; }
  const profiles = buildProfiles(data);
  const found = [];
  walk(data, (value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return;
    const cmid=value.conversation_message_id??value.conversationMessageId??value.cmid;
    const id=value.id??value.message_id??value.messageId;
    const fromId=value.from_id??value.fromId??value.sender_id??value.senderId;
    const date=value.date??value.timestamp??value.created_at??value.createdAt??value.sent_at??value.sentAt;
    if(cmid==null && !(id!=null&&fromId!=null&&date!=null&&(value.text!=null||value.attachments!=null)&&(value.peer_id!=null||value.peerId!=null)))return;
    if(date==null&&fromId==null&&value.text==null&&value.attachments==null)return;
    found.push(normalizeMessage({
      ...value,
      id, conversation_message_id:cmid, date, datePrecision:'exact', dateSource:'network',
      peer_id: value.peer_id ?? value.peerId ?? payload?.peerId ?? getPeerId(),
      author: value.author || profiles.get(Number(fromId)) || String(fromId || ''),
      attachments: value.attachments || [],
      reply: normalizeRelated(value.reply_message ?? value.replyMessage, profiles),
      forwarded: (Array.isArray(value.fwd_messages ?? value.fwdMessages) ? (value.fwd_messages ?? value.fwdMessages) : []).map((item) => normalizeRelated(item, profiles)).filter(Boolean),
      reactions: normalizeReactions(value.reactions),
      service: normalizeService(value.action),
    }, 'network'));
  }, '', new Set(['reply_message','replyMessage','fwd_messages','fwdMessages']));
  return found;
}

// A dedicated API page has an explicit schema. Do not recursively scan attachments
// or forwarded messages as if they were top-level history items.
export function normalizeHistoryPage(raw, peerId, limit=200) {
  const fail=code=>{throw Object.assign(new Error(code),{code});};
  const err=raw?.error;
  if(err){const code=Number(err.error_code);fail(code===6?'rate_limit':code===10?'temporary':'api_rejected');}
  const page=raw?.response??raw;
  if(!page||!Array.isArray(page.items)||!Number.isSafeInteger(page.count)||page.count<0||page.items.length>limit)fail('invalid_api_response');
  const profiles=buildProfiles({profiles:page.profiles,groups:page.groups});
  const messages=page.items.map(item=>{
    if(!item||Number(item.peer_id)!==peerId)fail('wrong_peer');
    const cmid=Number(item.conversation_message_id), id=Number(item.id);
    if(!(Number.isSafeInteger(cmid)&&cmid>0)&&!(Number.isSafeInteger(id)&&id>0))fail('missing_message_id');
    return normalizeMessage({
      ...item,id:Number.isSafeInteger(id)&&id>0?id:null,conversation_message_id:Number.isSafeInteger(cmid)&&cmid>0?cmid:null,peer_id:peerId,
      dateSource:'api',datePrecision:'exact',
      author:profiles.get(Number(item.from_id))||String(item.from_id??''),
      reply:normalizeRelated(item.reply_message,profiles),
      forwarded:(Array.isArray(item.fwd_messages)?item.fwd_messages:[]).map(v=>normalizeRelated(v,profiles)).filter(Boolean),
      reactions:normalizeReactions(item.reactions),service:normalizeService(item.action)
    },'network');
  });
  return {count:page.count,messages};
}

export function normalizeMessage(message, source = 'unknown') {
  const rawDate = message.date;
  const date = message.datePrecision==='day' && /^\d{4}-\d{2}-\d{2}$/.test(String(rawDate||'')) && parseMessageDate(rawDate)?rawDate:parseMessageDate(rawDate);
  const parsedDate = new Date(date || NaN);
  return {
    id: numberFrom(message.id),
    conversation_message_id: numberFrom(message.conversation_message_id),
    peer_id: numberFrom(message.peer_id),
    date,
    datePrecision:date?(message.datePrecision||'exact'):null,
    dateSource:date?(message.dateSource||source):null,
    dateVerified: message.dateVerified !== false && !Number.isNaN(parsedDate.valueOf()),
    author: String(message.author || ''),
    text: String(message.text || '').trim(),
    attachments: Array.isArray(message.attachments) ? message.attachments : [],
    reply: message.reply || null,
    forwarded: Array.isArray(message.forwarded) ? message.forwarded : [],
    reactions: Array.isArray(message.reactions) ? message.reactions : [],
    service: message.service || null,
    source,
  };
}

function normalizeRelated(value, profiles, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 2) return null;
  const fromId = value.from_id ?? value.fromId ?? value.sender_id;
  return {
    id: numberFrom(value.id ?? value.message_id ?? value.messageId),
    conversation_message_id: numberFrom(value.conversation_message_id ?? value.conversationMessageId ?? value.cmid),
    date: normalizeDate(value.date ?? value.timestamp),
    author: String(value.author || profiles.get(Number(fromId)) || fromId || ''),
    text: String(value.text || '').trim(),
    attachments: Array.isArray(value.attachments) ? value.attachments : [],
    forwarded: depth < 2 && Array.isArray(value.fwd_messages ?? value.fwdMessages) ? (value.fwd_messages ?? value.fwdMessages).map((item) => normalizeRelated(item, profiles, depth + 1)).filter(Boolean) : [],
  };
}

function normalizeReactions(value) {
  if (!Array.isArray(value)) return [];
  return value.map((item) => ({
    id: item?.reaction_id ?? item?.reactionId ?? item?.id ?? item?.emoji ?? '',
    count: Number(item?.count ?? item?.users_count ?? item?.usersCount ?? 0),
    userIds: Array.isArray(item?.user_ids ?? item?.userIds) ? (item.user_ids ?? item.userIds).map(Number).filter(Number.isFinite) : [],
  })).filter((item) => item.id !== '' || item.count > 0);
}

function normalizeService(value) {
  if (!value || typeof value !== 'object') return null;
  return { type: String(value.type || ''), memberId: numberFrom(value.member_id ?? value.memberId), text: String(value.text || value.email || '') };
}

function normalizeDate(rawDate) {
  const parsed = typeof rawDate === 'number' ? new Date(rawDate * (rawDate < 1e12 ? 1000 : 1)) : new Date(rawDate || NaN);
  return Number.isNaN(parsed.valueOf()) ? String(rawDate || '') : parsed.toISOString();
}

function decodeResponse(raw) {
  let text=String(raw).trim().replace(/^<!--\s*/,'').replace(/\s*-->$/,'').replace(/^for\s*\(\s*;;\s*\)\s*;\s*/,'').replace(/^\)\]\}',?\s*/,'');
  return JSON.parse(text);
}

function buildProfiles(data) {
  const profiles = new Map();
  walk(data, (value, key) => {
    if (!Array.isArray(value) || !['profiles', 'groups'].includes(key)) return;
    for (const item of value) {
      if (!item?.id) continue;
      const id = key === 'groups' ? -Number(item.id) : Number(item.id);
      profiles.set(id, [item.first_name, item.last_name].filter(Boolean).join(' ') || item.name || String(id));
    }
  });
  return profiles;
}

function walk(value, visitor, key = '', skip = new Set()) {
  visitor(value, key);
  if (!value || typeof value !== 'object') return;
  for (const [childKey, child] of Object.entries(value)) if (!skip.has(childKey)) walk(child, visitor, childKey, skip);
}

function numberFrom(value) {
  if (value == null || value === '') return null;
  const number = Number(String(value).match(/-?\d+/)?.[0]);
  return Number.isFinite(number) ? number : null;
}

// Accept only full calendar dates/ISO timestamps and Unix epochs, never a
// time-only label. VK network dates normally arrive as Unix seconds.
export function parseMessageDate(value) {
  if (value == null || value === '') return '';
  const raw=String(value).replace(/\s+/g,' ').trim();
  let time=NaN;
  if (/^\d{10}$/.test(raw)) time=Number(raw)*1000;
  else if (/^\d{13}$/.test(raw)) time=Number(raw);
  else if (/^\d{4}-\d{2}-\d{2}(?:T|\s|$)/.test(raw)) {
    const [y,m,d]=raw.slice(0,10).split('-').map(Number);
    const day=new Date(y,m-1,d);
    if(day.getFullYear()!==y||day.getMonth()!==m-1||day.getDate()!==d)return '';
    time=raw.length===10?day.getTime():Date.parse(raw);
  } else {
    const months=['января','февраля','марта','апреля','мая','июня','июля','августа','сентября','октября','ноября','декабря'];
    const russian=raw.toLowerCase().match(/^(\d{1,2}) +([а-яё]+) +(\d{4})(?: г\.?)?(?:[ ,]+(?:в +)?(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/u);
    if(russian && months.includes(russian[2])) {
      const [,d,m,y,h='0',min='0',sec='0']=russian;
      const month=months.indexOf(m);const date=new Date(+y,month,+d,+h,+min,+sec);
      if(date.getFullYear()===+y&&date.getMonth()===month&&date.getDate()===+d&&+h<24&&+min<60&&+sec<60) return date.toISOString();
    }
    const match=raw.match(/^(\d{1,2})[./](\d{1,2})[./](\d{4})(?:[ ,]+(?:в +)?(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
    if(match) {
      const [,d,m,y,h='0',min='0',sec='0']=match;
      const date=new Date(+y,+m-1,+d,+h,+min,+sec);
      if(date.getFullYear()===+y&&date.getMonth()===+m-1&&date.getDate()===+d&&+h<24&&+min<60&&+sec<60) time=date.getTime();
    }
  }
  return Number.isFinite(time)?new Date(time).toISOString():'';
}
