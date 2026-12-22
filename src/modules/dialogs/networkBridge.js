(() => {
  if (window.__vkToolkitNetworkBridge) return;
  window.__vkToolkitNetworkBridge = true;
  const originalFetch = window.fetch;
  const originalOpen = XMLHttpRequest.prototype.open;
  const originalSend = XMLHttpRequest.prototype.send;
  const interesting = (url) => /message|history|conversation|im\b/i.test(String(url));
  const currentPeer=()=>{ const p=new URLSearchParams(location.search);const raw=p.get('sel')||p.get('peer')||p.get('peer_id')||location.pathname.match(/\/(?:im\/convo|im|mail)\/(-?\d+)/)?.[1];return /^c\d+$/.test(raw||'')?2_000_000_000+Number(raw.slice(1)):/^-?\d+$/.test(raw||'')?Number(raw):null; };
  // Observe only ordinary history requests already issued by the VK page.
  // Explicit exports may separately use the page API; never capture credentials.
  const historyRequests=new Map();let sequence=0;
  const isHistoryRequest=url=>/getHistory|history|al_im\.php|messages\.get(?:ById|ByConversationMessageId)?(?:[/?&#]|$)/i.test(String(url));
  const beginHistory=(url,peerId)=>{
    if(peerId==null||!isHistoryRequest(url))return null;
    const token=++sequence;historyRequests.set(token,{peerId,started:Date.now()});return token;
  };
  const endHistory=token=>{if(token!=null)historyRequests.delete(token);};
  const publishState=()=>{
    const peerId=currentPeer();let pending=0;
    for(const [token,item] of historyRequests){
      if(Date.now()-item.started>90000){historyRequests.delete(token);continue;}
      if(item.peerId===peerId)pending++;
    }
    window.postMessage({type:'vk-toolkit:network-response',payload:{kind:'history-state',peerId,pending}},location.origin);
  };
  const publish = (url, text, peerId = currentPeer()) => {
    if (!interesting(url) || !text || text.length > 25_000_000) return;
    window.postMessage({ type: 'vk-toolkit:network-response', payload: { url: String(url).split(/[?#]/,1)[0], text, peerId } }, location.origin);
  };

  let batchBusy=false,bridgeStopped=false;
  const handleBatch=async event=>{
    const d=event.data;
    if(event.source!==window||event.origin!==location.origin||d?.type!=='vk-toolkit:history-page')return;
    if(typeof d.requestId!=='string'||d.requestId.length>80||!Number.isSafeInteger(d.peerId)||d.peerId!==currentPeer()||
      !Number.isSafeInteger(d.offset)||d.offset<0||!Number.isInteger(d.count)||d.count<1||d.count>200)return;
    const respond=(payload)=>{if(!bridgeStopped)window.postMessage({type:'vk-toolkit:history-page-result',requestId:d.requestId,peerId:d.peerId,...payload},location.origin);};
    if(batchBusy){respond({code:'api_busy'});return;}
    if(typeof window.vkApi?.api!=='function'){respond({code:'api_unavailable'});return;}
    batchBusy=true;
    try{
      const data=await window.vkApi.api('messages.getHistory',{peer_id:d.peerId,offset:d.offset,count:d.count,extended:1,v:'5.199'});
      if(currentPeer()!==d.peerId){respond({code:'peer_changed'});return;}
      const error=data?.error;
      if(error){respond({code:Number(error.error_code)===6?'rate_limit':Number(error.error_code)===10?'temporary':'api_rejected'});return;}
      const page=data?.response??data;
      // Only history fields cross the bridge. No auth, request headers, or
      // unrestricted method or URL parameter is accepted.
      if(!Array.isArray(page?.items)){respond({code:'invalid_api_response'});return;}
      try{respond({page:JSON.parse(JSON.stringify({count:page.count,items:page.items,profiles:page.profiles,groups:page.groups}))});}
      catch{respond({code:'invalid_api_response'});}
    }catch(error){
      const code=Number(error?.error_code??error?.error?.error_code);
      respond({code:code===6?'rate_limit':code===10?'temporary':'api_rejected'});
    }finally{batchBusy=false;}
  };
  window.addEventListener('message',handleBatch);

  let scanned = new WeakMap();
  const ROWS='.ConvoHistory__messageBlock,[data-cmid],[data-conversation-message-id],[data-message-id],.im-mess[data-msgid]';
  const CONTEXT='[class*=ReplyMessage],[class*=ForwardedMessage],[class*=QuotedMessage],[data-testid*=reply],[data-testid*=forwarded]';
  const compactRelated = (value, depth = 0) => {
    if (!value || typeof value !== 'object' || depth > 2) return null;
    const forwarded = value.fwd_messages ?? value.fwdMessages;
    return {
      id: value.id ?? value.message_id ?? value.messageId,
      conversation_message_id: value.conversation_message_id ?? value.conversationMessageId ?? value.cmid,
      date: value.date ?? value.timestamp ?? value.created_at ?? value.createdAt ?? value.sent_at ?? value.sentAt,
      from_id: value.from_id ?? value.fromId ?? value.sender_id ?? value.senderId,
      author: typeof value.author === 'string' ? value.author : '',
      text: typeof value.text === 'string' ? value.text : '',
      attachments: Array.isArray(value.attachments) ? value.attachments : [],
      fwd_messages: depth < 2 && Array.isArray(forwarded) ? forwarded.map((item) => compactRelated(item, depth + 1)).filter(Boolean) : [],
    };
  };
  const scanReactMessage = (element) => {
    if(!element||element.closest(CONTEXT))return;
    // Virtualized rows are reused; re-read when their content or React props change.
    const propKey=Object.keys(element).find(key=>key.startsWith('__reactProps'));
    const fingerprint=[element.dataset.cmid,element.dataset.conversationMessageId,element.dataset.messageId,element.textContent].join('|');
    const prev=scanned.get(element),props=propKey?element[propKey]:null;
    if(prev?.fingerprint===fingerprint&&prev?.props===props&&prev?.complete)return;
    const roots = [];
    let node = element;
    for (let level = 0; node && level < 4; level++, node = node.parentElement) {
      for (const key of Object.keys(node)) {
        if(key.startsWith('__reactProps'))roots.push(node[key]);
        if(key.startsWith('__reactFiber')){roots.push(node[key]?.memoizedProps,node[key]?.pendingProps);}
      }
    }
    const messages = findReactMessages(roots);
    const peerId=currentPeer();
    const scoped=messages.filter(m=>m.peer_id==null||Number(m.peer_id)===peerId);
    scanned.set(element,{fingerprint,props,complete:scoped.some(m=>m.date!=null)});
    if(scoped.length)publish('im-react-dom', JSON.stringify({items:scoped}),peerId);
  };

  const findReactMessages = (roots) => {
    const found = []; const visited = new WeakSet(); let inspected = 0;
    const walk = (value, depth) => {
      if (!value || typeof value !== 'object' || visited.has(value) || depth > 12 || inspected++ > 8000) return;
      visited.add(value);
      const cmid = value.conversation_message_id ?? value.conversationMessageId ?? value.cmid;
      const id=value.id??value.message_id??value.messageId;
      const explicitPeer=value.peer_id??value.peerId;
      if ((cmid!=null||(id!=null&&explicitPeer!=null&&(value.from_id!=null||value.fromId!=null||value.senderId!=null)&&(value.date!=null||value.timestamp!=null||value.createdAt!=null))) && (value.text != null || value.date != null || value.timestamp != null || value.createdAt != null || value.from_id != null || value.fromId != null)) found.push({
        id: value.id ?? value.message_id ?? value.messageId,
        conversation_message_id: cmid,
        peer_id: value.peer_id ?? value.peerId,
        date: value.date ?? value.timestamp ?? value.created_at ?? value.createdAt ?? value.sent_at ?? value.sentAt,
        from_id: value.from_id ?? value.fromId ?? value.sender_id ?? value.senderId,
        author: typeof value.author === 'string' ? value.author : '',
        text: typeof value.text === 'string' ? value.text : '',
        attachments: Array.isArray(value.attachments) ? value.attachments : [],
        reply_message: compactRelated(value.reply_message ?? value.replyMessage),
        fwd_messages: Array.isArray(value.fwd_messages ?? value.fwdMessages) ? (value.fwd_messages ?? value.fwdMessages).map((item) => compactRelated(item)).filter(Boolean) : [],
        reactions: Array.isArray(value.reactions) ? value.reactions.map((item) => ({ reaction_id: item?.reaction_id ?? item?.reactionId ?? item?.id ?? item?.emoji, count: item?.count, user_ids: item?.user_ids ?? item?.userIds })) : [],
        action: value.action && typeof value.action === 'object' ? { type: value.action.type, member_id: value.action.member_id ?? value.action.memberId, text: value.action.text || value.action.email } : null,
      });
      if (Array.isArray(value)) { for (const child of value) walk(child, depth + 1); return; }
      for (const [key, child] of Object.entries(value)) {
        if (['return','child','sibling','stateNode','_owner','reply_message','replyMessage','fwd_messages','fwdMessages','forwarded'].includes(key)) continue;
        walk(child, depth + 1);
      }
    };
    roots.forEach((root) => walk(root, 0));
    const unique=new Map();for(const item of found){const key=String(item.peer_id??'')+':'+(item.conversation_message_id!=null?'c'+item.conversation_message_id:'i'+item.id);const prev=unique.get(key);if(!prev)unique.set(key,item);else unique.set(key,{...prev,...item,date:item.date??prev.date,attachments:item.attachments?.length?item.attachments:prev.attachments,text:item.text||prev.text});}return [...unique.values()];
  };

  const scanExisting = () => document.querySelectorAll(ROWS).forEach(scanReactMessage);
  let scanTimer;
  const requestScan=event=>{if(event.source!==window||event.origin!==location.origin||event.data?.type!=='vk-toolkit:network-scan')return;if(event.data.fresh)scanned=new WeakMap();publishState();clearTimeout(scanTimer);scanTimer=setTimeout(scanExisting,80);};
  window.addEventListener('message',requestScan);
  const reactObserver = new MutationObserver((mutations) => {
    for (const mutation of mutations) for (const added of mutation.addedNodes) {
      if (!(added instanceof Element)) continue;
      if (added.matches(ROWS)) scanReactMessage(added);
      else if(added.closest(ROWS))scanReactMessage(added.closest(ROWS));
      added.querySelectorAll?.(ROWS).forEach(scanReactMessage);
    }
  });
  const startReactObserver = () => {
    if (!document.documentElement) return;
    reactObserver.observe(document.documentElement, { childList: true, subtree: true });
    scanExisting();
  };
  if (document.documentElement) startReactObserver();
  else document.addEventListener('readystatechange', startReactObserver, { once: true });

  window.fetch = async function (...args) {
    if(batchBusy)return originalFetch.apply(this,args);
    const peerId=currentPeer(),url=args[0]?.url||args[0],token=beginHistory(url,peerId);
    try{
      const response=await originalFetch.apply(this,args);
      if(interesting(url)){
        response.clone().text().then(text=>publish(response.url||url,text,peerId)).catch(()=>{}).finally(()=>endHistory(token));
      }else endHistory(token);
      return response;
    }catch(error){endHistory(token);throw error;}
  };
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__vkToolkitUrl=url;this.__vkToolkitPeer=currentPeer();
    return originalOpen.call(this,method,url,...rest);
  };
  XMLHttpRequest.prototype.send = function (...args) {
    if(batchBusy)return originalSend.apply(this,args);
    const token=beginHistory(this.__vkToolkitUrl,this.__vkToolkitPeer);
    if(token!=null)this.addEventListener('loadend',()=>endHistory(token),{once:true});
    if(interesting(this.__vkToolkitUrl))this.addEventListener('load',()=>{
      if(!this.responseType||this.responseType==='text')publish(this.responseURL||this.__vkToolkitUrl,this.responseText,this.__vkToolkitPeer);
      else if(this.responseType==='json'&&this.response)try{publish(this.responseURL||this.__vkToolkitUrl,JSON.stringify(this.response),this.__vkToolkitPeer);}catch{}
    },{once:true});
    try{return originalSend.apply(this,args);}catch(error){endHistory(token);throw error;}
  };
  window.addEventListener('message', function stop(event) {
    if (event.source !== window || event.data?.type !== 'vk-toolkit:network-stop') return;
    bridgeStopped=true;window.removeEventListener('message',handleBatch);
    window.fetch = originalFetch;
    XMLHttpRequest.prototype.open = originalOpen;
    XMLHttpRequest.prototype.send = originalSend;
    reactObserver.disconnect();clearTimeout(scanTimer);window.removeEventListener('message',requestScan);
    window.__vkToolkitNetworkBridge = false;
    window.removeEventListener('message', stop);
  });
})();
