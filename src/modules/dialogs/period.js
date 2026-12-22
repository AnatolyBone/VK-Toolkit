// One calendar implementation for preview, history collection and archive.
export function parseCalendarDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(0);
  date.setFullYear(year, month - 1, day);
  date.setHours(0, 0, 0, 0);
  return year > 0 && date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day ? date : null;
}

export function localDate(date = new Date()) {
  return [String(date.getFullYear()).padStart(4,'0'), String(date.getMonth()+1).padStart(2,'0'), String(date.getDate()).padStart(2,'0')].join('-');
}

function shift(date, days) {
  const result = new Date(date);
  result.setDate(result.getDate() + days);
  return result;
}

export function presetDates(mode, now = new Date()) {
  const today = parseCalendarDate(localDate(now));
  const month = new Date(today); month.setDate(1);
  let from, to = today;
  switch (mode) {
    case 'today': from = today; break;
    case 'yesterday': from = to = shift(today,-1); break;
    case 'last7': from = shift(today,-6); break;
    case 'last30': from = shift(today,-29); break;
    case 'last90': from = shift(today,-89); break;
    case 'thisMonth': from = month; break;
    case 'lastMonth': to = shift(month,-1); from = new Date(to); from.setDate(1); break;
    case 'thisYear': from = new Date(today); from.setMonth(0,1); break;
    default: return null;
  }
  return {dateFrom:localDate(from),dateTo:localDate(to)};
}

export function resolvePeriod(settings = {}, now = new Date()) {
  // period is frozen when the user starts a collection, so midnight does not
  // change a quick preset while a long export is running.
  const mode = settings.rangeMode || 'all';
  const preset = presetDates(mode,now);
  let dateFrom = null, dateTo = null, recentCount = null;
  if (preset) ({dateFrom,dateTo} = preset);
  else if (['since','until','dates','custom'].includes(mode)) {
    dateFrom = mode === 'until' ? null : settings.dateFrom || null;
    dateTo = mode === 'since' ? null : settings.dateTo || null;
    if ((mode === 'since' || mode === 'dates') && !dateFrom) throw new Error('Выберите начальную дату');
    if ((mode === 'until' || mode === 'dates') && !dateTo) throw new Error('Выберите конечную дату');
    if (!dateFrom && !dateTo) throw new Error('Укажите хотя бы одну дату');
  } else if (mode === 'recent') {
    recentCount = Number(settings.recentCount);
    if (!Number.isInteger(recentCount) || recentCount < 1 || recentCount > 100000) throw new Error('Укажите от 1 до 100 000 сообщений');
  } else if (!['all','collected','incremental'].includes(mode)) throw new Error('Неизвестный период');
  const from = dateFrom ? parseCalendarDate(dateFrom) : null;
  const to = dateTo ? parseCalendarDate(dateTo) : null;
  if ((dateFrom && !from) || (dateTo && !to)) throw new Error('Указана некорректная дата');
  if (from && to && from > to) throw new Error('Начальная дата позже конечной');
  return {
    mode,dateFrom,dateTo,recentCount,
    fromMs:from?.getTime() ?? null,
    toExclusiveMs:to ? shift(to,1).getTime() : null,
    timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone || 'local',
    autoCollect:mode !== 'collected'
  };
}

export function messageTime(message) {
  const raw = message?.date;
  if (message?.dateVerified === false || !raw) return null;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw < 1e12 ? raw*1000 : raw;
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T|\s|$)/.test(raw)) return null;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? parseCalendarDate(raw)?.getTime() : Date.parse(raw);
  return Number.isFinite(date) ? date : null;
}
// CMIDs are ordered within one conversation. When two independently dated
// neighboring messages bound an undated CMID on the same calendar day, only
// the day is recoverable, not the clock time. Never chain inferred anchors.
export function recoverCalendarDays(messages) {
  const recovered=new Map(),groups=new Map();
  for(const m of messages){
    if(!Number.isFinite(m.conversation_message_id)||m.peer_id==null)continue;
    const peer=String(m.peer_id);if(!groups.has(peer))groups.set(peer,[]);groups.get(peer).push(m);
  }
  for(const rows of groups.values()){
    const sorted=[...rows].sort((a,b)=>a.conversation_message_id-b.conversation_message_id);
    let anchor=null,pending=[];
    for(const row of sorted){
      const time=messageTime(row);
      if(time==null){pending.push(row);continue;}
      if(anchor&&time>=anchor.time&&localDate(new Date(time))===localDate(new Date(anchor.time))){
        for(const candidate of pending)if(candidate.conversation_message_id>anchor.cmid&&candidate.conversation_message_id<row.conversation_message_id){
          recovered.set(candidate,{...candidate,date:localDate(new Date(time)),dateVerified:true,datePrecision:'day',dateSource:'cmid-neighbors'});
        }
      }
      pending=[];anchor=row.dateSource==='cmid-neighbors'?null:{time,cmid:row.conversation_message_id};
    }
  }
  return messages.map(m=>recovered.get(m)||m);
}
export function isDatePeriod(scope) { return scope.fromMs != null || scope.toExclusiveMs != null; }
export function contains(scope,message) {
  if (!isDatePeriod(scope)) return true;
  const date = messageTime(message);
  return date != null && (scope.fromMs == null || date >= scope.fromMs) && (scope.toExclusiveMs == null || date < scope.toExclusiveMs);
}
export function selectMessages(messages,scope) {
  if (scope.mode === 'recent') {
    // Network CMID is chronological; DOM-only records use timestamp. Do not
    // place all DOM-only records at the end merely because they lack CMID.
    const dated = messages.filter(message=>messageTime(message)!=null);
    const undated = messages.filter(message=>messageTime(message)==null);
    const sorted = [...dated].sort((a,b)=>messageTime(a)-messageTime(b) || (a.conversation_message_id??0)-(b.conversation_message_id??0));
    // When every message has a CMID it is a better order than coarse times.
    if (messages.every(m=>Number.isFinite(m.conversation_message_id))) return [...messages].sort((a,b)=>a.conversation_message_id-b.conversation_message_id).slice(-scope.recentCount);
    // Without a date or CMID, order cannot be established reliably.
    return [...undated,...sorted].slice(-scope.recentCount);
  }
  return messages.filter(message=>contains(scope,message));
}
export function describePeriod(scope) {
  const format = value=>value?.split('-').reverse().join('.');
  if (scope.mode==='all') return 'Вся история';
  if (scope.mode==='collected') return 'Только собранное';
  if (scope.mode==='incremental') return 'Только новые сообщения';
  if (scope.mode==='recent') return 'Последние '+scope.recentCount+' сообщений';
  if (scope.dateFrom && scope.dateTo) return format(scope.dateFrom)+' — '+format(scope.dateTo);
  return scope.dateFrom ? 'С '+format(scope.dateFrom) : 'По '+format(scope.dateTo)+' включительно';
}
export function messageDateRange(messages) {
  let min = Infinity, max = -Infinity, undated = 0;
  for (const m of messages) {
    const time = messageTime(m);
    if (time == null) { undated++; continue; }
    min = Math.min(min,time); max = Math.max(max,time);
  }
  return {earliest:Number.isFinite(min)?new Date(min).toISOString():null,latest:Number.isFinite(max)?new Date(max).toISOString():null,undated};
}
export function periodReport(messages,selected,scope) {
  const range = messageDateRange(messages);
  return {
    mode:scope.mode, dateFrom:scope.dateFrom, dateTo:scope.dateTo, endDateInclusive:true, recentCount:scope.recentCount,
    timeZone:scope.timeZone, autoCollect:scope.autoCollect, collectedCount:messages.length, selectedCount:selected.length,
    collectedRange:range, actualRange:messageDateRange(selected),
    excludedWithoutDate:isDatePeriod(scope)?range.undated:0,
    recoveredCalendarDays:selected.filter(m=>m.dateSource==='cmid-neighbors').length,
    dateOnlyCount:selected.filter(m=>m.datePrecision==='day').length,
    beforeStart:scope.fromMs==null?0:messages.filter(m=>messageTime(m)!=null&&messageTime(m)<scope.fromMs).length,
    afterEnd:scope.toExclusiveMs==null?0:messages.filter(m=>messageTime(m)!=null&&messageTime(m)>=scope.toExclusiveMs).length
  };
}
