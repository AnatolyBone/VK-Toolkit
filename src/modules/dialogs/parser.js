const MESSAGE_SELECTORS = [
  '[data-cmid]', '[data-conversation-message-id]', '.im-mess[data-msgid]',
  '[data-testid="message"]', '[data-testid*="message-item"]', '[data-message-id]',
  '[class*="MessageItem"]', '[class*="HistoryMessage"]',
  '.ConvoHistory__messageBlock',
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

export function findMessageContainer() {
  const explicit = document.querySelector([
    '[data-testid="conversation-messages"]', '[data-testid="message-list"]',
    '[role="log"]', '.im-page--history', '.im-page--chat-body', '.MailHistory',
    '[class*="ConversationMessages"]', '[class*="MessageList"]', '[class*="ChatHistory"]',
  ].join(','));
  const explicitScrollable = explicit && closestScrollable(explicit);
  if (explicitScrollable) return explicitScrollable;

  const first = document.querySelector(MESSAGE_SELECTORS);
  const messageScrollable = first && closestScrollable(first);
  if (messageScrollable) return messageScrollable;
  // A short conversation may fit entirely in its designated viewport.
  if (explicit && explicit.clientHeight > 0) return closestScrollable(explicit, true) || explicit;

  const candidates = [...document.querySelectorAll('main,section,div')]
    .filter(isScrollable)
    .filter((element) => !element.closest('#vk-toolkit-dialogs'))
    .map((element) => ({ element, score: containerScore(element) }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score);
  return candidates[0]?.element || (isScrollable(document.scrollingElement) ? document.scrollingElement : null);
}

function closestScrollable(element, allowShort = false) {
  let node = element;
  while (node && node !== document.body) {
    if (isScrollable(node) || (allowShort && node.clientHeight > 0 && /(auto|scroll|overlay)/.test(getComputedStyle(node).overflowY))) return node;
    node = node.parentElement;
  }
  return null;
}

function isScrollable(element) {
  if (!element || element.clientHeight < 180 || element.clientWidth < 280) return false;
  const style = getComputedStyle(element);
  return element.scrollHeight > element.clientHeight + 80 && /(auto|scroll|overlay)/.test(style.overflowY);
}

function containerScore(element) {
  const rect = element.getBoundingClientRect();
  if (rect.width < 280 || rect.height < 180 || rect.bottom < 0 || rect.top > innerHeight) return -1;
  const messages = element.querySelectorAll(MESSAGE_SELECTORS).length;
  const inputs = element.querySelectorAll('textarea,[contenteditable="true"],[data-testid*="composer"]').length;
  const centerBonus = rect.left < innerWidth * 0.8 && rect.right > innerWidth * 0.35 ? 30 : 0;
  return messages * 100 + inputs * 40 + centerBonus + Math.min(rect.height, 900) / 10;
}

export function parseDomMessages(root = document) {
  const nodes = root.matches?.(MESSAGE_SELECTORS) ? [root, ...root.querySelectorAll(MESSAGE_SELECTORS)] : [...root.querySelectorAll(MESSAGE_SELECTORS)];
  return nodes.map(parseDomMessage).filter(Boolean);
}

export function parseVisibleDomMessages(container) {
  const bounds = container === document.scrollingElement ? {top:0,bottom:innerHeight} : container.getBoundingClientRect();
  const nodes = [...container.querySelectorAll(MESSAGE_SELECTORS)].filter(el => {
    const rect = el.getBoundingClientRect();
    return rect.height > 0 && rect.bottom > bounds.top && rect.top < bounds.bottom;
  });
  return nodes.map(parseDomMessage).filter(Boolean);
}

export function parseDomMessage(element) {
  const cmid = numberFrom(element.dataset.cmid || element.dataset.conversationMessageId || element.getAttribute('data-cmid'));
  const id = numberFrom(element.dataset.msgid || element.dataset.messageId || element.getAttribute('data-msgid'));
  const peerId = numberFrom(element.dataset.peerId || element.dataset.peer) || getPeerId();
  const textNode = element.querySelector('.MessageText, .ConvoMessageWithoutBubble__text, [class*="message__text"], .im-mess--text, [data-testid="message-text"]');
  const authorNode = element.querySelector('.ConvoMessageHeader__authorLink, [class*="author"], .im-mess-stack--pname, [data-testid="message-author"]');
  const dateNode = element.querySelector('time, .ConvoMessageInfoWithoutBubbles__date');
  // A bare HH:MM is not a date. Older versions treated it as today,
  // which silently corrupted date-filtered archives of historical messages.
  const time = [element.dataset.timestamp,element.dataset.date,dateNode?.dateTime,dateNode?.getAttribute('datetime'),dateNode?.getAttribute('title'),dateNode?.textContent].map(parseMessageDate).find(Boolean) || '';
  const attachments = [...element.querySelectorAll([
    '[class*="Attachment"] a[href]', '[class*="Attachment"] img[src]', '[class*="Attachment"] video[src]', '[class*="Attachment"] audio[src]',
    '[class*="MediaGrid"] a[href]', '[class*="MediaGrid"] img[src]', '[class*="Photo"] img[src]',
    '.MessageText a[href]', 'video[src]', 'audio[src]',
  ].join(','))]
    .map((node) => node.href || node.currentSrc || node.src).filter(Boolean);
  const text = (textNode || element).textContent?.trim() || '';
  if (!cmid && !id && !text) return null;
  return normalizeMessage({ id, conversation_message_id: cmid, peer_id: peerId, date: time, dateVerified:Boolean(time), author: authorNode?.textContent?.trim(), text, attachments }, 'dom');
}

export function parseNetworkPayload(payload) {
  let data;
  try { data = typeof payload?.text === 'string' ? JSON.parse(payload.text) : payload; } catch { return []; }
  const profiles = buildProfiles(data);
  const found = [];
  walk(data, (value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return;
    if (value.conversation_message_id == null && value.conversationMessageId == null && value.cmid == null) return;
    if (value.date == null && value.from_id == null && value.fromId == null && value.sender_id == null && value.text == null && value.attachments == null) return;
    const fromId = value.from_id ?? value.fromId ?? value.sender_id;
    found.push(normalizeMessage({
      ...value,
      conversation_message_id: value.conversation_message_id ?? value.conversationMessageId ?? value.cmid,
      peer_id: value.peer_id ?? value.peerId ?? getPeerId(),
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

export function normalizeMessage(message, source = 'unknown') {
  const rawDate = message.date;
  const date = parseMessageDate(rawDate);
  const parsedDate = new Date(date || NaN);
  return {
    id: numberFrom(message.id),
    conversation_message_id: numberFrom(message.conversation_message_id),
    peer_id: numberFrom(message.peer_id),
    date,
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
  const raw=String(value).trim();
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
    const russian=raw.toLowerCase().match(/^(\d{1,2}) +([а-яё]+) +(\d{4})(?: г\.?)?(?:[ ,]+(?:в +)?(\d{1,2}):(\d{2}))?$/u);
    if(russian && months.includes(russian[2])) {
      const [,d,m,y,h='0',min='0']=russian;
      const month=months.indexOf(m);const date=new Date(+y,month,+d,+h,+min);
      if(date.getFullYear()===+y&&date.getMonth()===month&&date.getDate()===+d&&+h<24&&+min<60) return date.toISOString();
    }
    const match=raw.match(/^(\d{1,2})[./](\d{1,2})[./](\d{4})(?:[ ,]+(\d{1,2}):(\d{2}))?$/);
    if(match) {
      const [,d,m,y,h='0',min='0']=match;
      const date=new Date(+y,+m-1,+d,+h,+min);
      if(date.getFullYear()===+y&&date.getMonth()===+m-1&&date.getDate()===+d&&+h<24&&+min<60) time=date.getTime();
    }
  }
  return Number.isFinite(time)?new Date(time).toISOString():'';
}
