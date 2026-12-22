import {DIALOG_STATUS,DIALOG_EXPORT,DIALOG_CANCEL,DIALOG_RESET} from '../modules/dialogs/popupBridge.js';

export function isVkTab(url) {
  try {
    const parsed=new URL(url);
    return parsed.protocol==='https:'&&['vk.ru','vk.com','m.vk.ru','m.vk.com'].includes(parsed.hostname);
  } catch{return false;}
}
export async function activeDialog(tabs) {
  const [tab]=await tabs.query({active:true,currentWindow:true});
  if(!tab?.id||!isVkTab(tab.url))throw new Error('Откройте вкладку с перепиской ВКонтакте');
  let status;
  try {status=await tabs.sendMessage(tab.id,{type:DIALOG_STATUS});}
  catch {throw new Error('Обновите вкладку ВКонтакте (F5). Убедитесь, что модуль «Диалоги» включён.');}
  if(!status?.ok)throw new Error(status?.error||'Обновите вкладку ВКонтакте (F5).');
  return {...status,tabId:tab.id};
}
export async function dialogCommand(tabs,expected,options,cancel=false) {
  const current=await activeDialog(tabs);
  if(!expected||expected.tabId!==current.tabId||expected.peerId!==current.peerId)throw new Error('Открыт другой диалог. Проверьте его и повторите.');
  if(!cancel&&(current.exporting||current.collecting||current.resetting))throw new Error('Сбор или экспорт уже выполняется');
  const message=cancel?{type:DIALOG_CANCEL,expectedPeerId:current.peerId}:{type:DIALOG_EXPORT,expectedPeerId:current.peerId,options};
  const response=await tabs.sendMessage(current.tabId,message);
  if(!response?.ok)throw new Error(response?.error||'Не удалось выполнить команду');
  return response;
}

export async function resetDialog(tabs,expected){
  const current=await activeDialog(tabs);
  if(!expected||expected.tabId!==current.tabId||expected.peerId!==current.peerId)throw new Error('Открыт другой диалог. Проверьте его и повторите.');
  if(current.exporting||current.collecting||current.resetting)throw new Error('Сначала остановите сбор или экспорт.');
  const result=await tabs.sendMessage(current.tabId,{type:DIALOG_RESET,expectedPeerId:current.peerId});
  if(!result?.ok)throw new Error(result?.error||'Не удалось сбросить сбор');
  return result;
}
