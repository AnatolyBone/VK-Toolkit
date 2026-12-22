import {resolvePeriod} from './period.js';
export const DIALOG_STATUS='vkt:dialog-status';
export const DIALOG_EXPORT='vkt:dialog-export';
export const DIALOG_CANCEL='vkt:dialog-cancel';
export const DIALOG_RESET='vkt:dialog-reset';

export function createDialogMessageHandler({extensionId,collector,renderer,readPeer,isMessagesPage,refresh}) {
  return (message,sender,sendResponse)=>{
    if(![DIALOG_STATUS,DIALOG_EXPORT,DIALOG_CANCEL,DIALOG_RESET].includes(message?.type)||sender?.id!==extensionId)return false;
    try {
      refresh();
      const peerId=readPeer();
      if(peerId==null||!isMessagesPage()||collector.peerId!==peerId){
        sendResponse({ok:false,error:'Откройте нужную переписку ВКонтакте'});return false;
      }
      if(message.type===DIALOG_STATUS){
        const snap=collector.snapshot();
        sendResponse({ok:true,peerId,title:snap.title||`Диалог ${peerId}`,count:snap.messages.length,exporting:renderer.exporting,collecting:collector.collection.active,resetting:Boolean(renderer.resetting||collector.resetting),freshRequired:Boolean(snap.freshRequired)});
        return false;
      }
      if(message.expectedPeerId!==peerId)throw new Error('Диалог изменился. Проверьте выбранную переписку и повторите.');
      if(message.type===DIALOG_RESET){
        Promise.resolve(renderer.requestReset(peerId)).then(sendResponse,error=>sendResponse({ok:false,error:error.message||String(error)}));
        return true;
      }
      if(message.type===DIALOG_CANCEL){
        if(renderer.exporting)renderer.cancelExport();else collector.cancel();
        sendResponse({ok:true});return false;
      }
      const raw=message.options||{};
      const options={
        rangeMode:raw.rangeMode,
        dateFrom:raw.dateFrom,
        dateTo:raw.dateTo,
        recentCount:raw.recentCount,
        includeUndated:raw.includeUndated===true,
        downloadMedia:raw.downloadMedia!==false,
        encrypt:Boolean(raw.encrypt)
      };
      resolvePeriod(options);
      sendResponse(renderer.requestExport(options,peerId));
    } catch(error){sendResponse({ok:false,error:error.message||String(error)});}
    return false;
  };
}
