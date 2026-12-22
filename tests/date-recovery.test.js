import test from 'node:test';
import assert from 'node:assert/strict';
import {parseDomMessage,parseMessageDate,parseDayHeading,parseNetworkPayload,normalizeMessage} from '../src/modules/dialogs/parser.js';
import {MessageStore} from '../src/modules/dialogs/dedupe.js';
import {recoverCalendarDays,resolvePeriod,contains,messageTime} from '../src/modules/dialogs/period.js';

function setup(){
  globalThis.location={search:'?sel=42',pathname:'/im'};
  globalThis.document={querySelector:()=>null,body:{},documentElement:{}};
}
test('network timestamp aliases, JSON wrappers, global message IDs and reply isolation',()=>{
  setup();
  const data={items:[{messageId:102,conversationMessageId:4,peerId:42,senderId:8,createdAt:1767225600,text:'message',replyMessage:{cmid:9,date:1767225600,text:'reply'}},{messageId:103,peerId:42,senderId:8,timestamp:'1767225600000',text:'id only'}]};
  const messages=parseNetworkPayload({peerId:42,text:'<!--'+JSON.stringify(data)+'-->'});
  assert.equal(messages.length,2);
  assert.equal(messages[0].id,102);assert.equal(messages[0].conversation_message_id,4);
  assert.equal(messages[0].date,'2026-01-01T00:00:00.000Z');assert.equal(messages[1].date,messages[0].date);
});
test('network global ID reconciles a DOM-only message and preserves the best date',()=>{
  const store=new MessageStore();
  const dom=normalizeMessage({id:9,peer_id:42,date:'2026-11-05',datePrecision:'day',text:'VK text with edit'},'dom');
  const network=normalizeMessage({id:9,conversation_message_id:21,peer_id:42,date:'2026-11-05T13:12:07',text:'text'},'network');
  store.add(dom);store.add(network);
  assert.equal(store.values().length,1);assert.equal(store.values()[0].conversation_message_id,21);
  assert.equal(store.values()[0].datePrecision,'exact');assert.equal(store.values()[0].date,network.date);
  store.add({...dom,date:'',dateVerified:false});
  assert.equal(store.values().length,1);assert.equal(store.values()[0].date,network.date);
  // Same text and same time are not proof that two different IDs are one message.
  store.add({...network,id:10,conversation_message_id:22});
  assert.equal(store.values().length,2);
});
test('known calendar day and standalone clock combine; ambiguous year is not guessed',()=>{
  setup();
  const attrs=()=>null;
  const time={dataset:{},getAttribute:attrs,textContent:'14:32',closest:()=>null};
  const text={textContent:'Test',closest:()=>null};
  const separator={dataset:{},getAttribute:attrs,textContent:'21 декабря 2026 г.',matches:()=>true};
  const element={dataset:{cmid:'17'},getAttribute:attrs,closest:()=>null,previousElementSibling:separator,parentElement:document.body,
    querySelectorAll:selector=>selector.startsWith('time,')?[time]:selector.startsWith('.MessageText')?[text]:[]};
  let message=parseDomMessage(element);
  assert.equal(message.date,new Date(2026,11,21,14,32).toISOString());
  assert.equal(message.dateSource,'dom-day-heading');assert.equal(message.datePrecision,'minute');
  separator.textContent='21 декабря';
  assert.equal(parseDomMessage(element).date,'');
  separator.textContent='21 декабря 2026 г.';time.textContent='';message=parseDomMessage(element);
  assert.equal(message.date,'2026-12-21');assert.equal(message.datePrecision,'day');
  assert.equal(parseDayHeading('Вчера',new Date(2026,11,21,12)).getDate(),20);
  assert.equal(parseMessageDate('21.12.2026 в 14:32:10'),new Date(2026,11,21,14,32,10).toISOString());
  time.textContent='Сегодня, 14:32';element.previousElementSibling=null;
  assert.equal(parseDomMessage(element).dateSource,'dom-relative-date');
});
test('CMID day recovery requires two dated neighboring anchors on the same day and same peer',()=>{
  const m=(n,date,peer=42)=>({conversation_message_id:n,peer_id:peer,date,source:'network'});
  const rows=[m(1,''),m(2,'2026-11-05T09:00:00'),m(3,''),m(4,'2026-11-05T17:00:00'),m(5,''),m(6,'2026-11-06T09:00:00'),m(7,''),m(8,'2026-11-06T17:00:00',99)];
  const result=recoverCalendarDays(rows);
  assert.equal(result[2].date,'2026-11-05');assert.equal(result[2].datePrecision,'day');assert.equal(result[2].dateSource,'cmid-neighbors');
  assert.equal(rows[2].date,'');
  for(const i of [0,4,6])assert.equal(messageTime(result[i]),null);
  assert(contains(resolvePeriod({rangeMode:'custom',dateFrom:'2026-11-05',dateTo:'2026-11-05'}),result[2]));
});
