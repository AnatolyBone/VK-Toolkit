import {PeriodControls,periodFieldsMarkup} from '../modules/dialogs/periodControls.js';
import {resolvePeriod} from '../modules/dialogs/period.js';
import {SessionPersistence} from '../modules/dialogs/sessionPersistence.js';
import {activeDialog,dialogCommand,resetDialog} from './dialogClient.js';

const defaults = {
  modules: { dialogs: true, debug: true, photos: true, ui: true },
  dialogs: { incremental: false, anonymize: false, includeAttachments: true, downloadMedia: true, encrypt: false },
  debug: { showMessageIds: true },
  ui: { hideClips: false, hideStories: false, compactMenu: false, customCss: '' },
};
const form = document.querySelector('#settings');
const status = document.querySelector('#status');

const periodRoot=document.querySelector('#periodControls');
periodRoot.innerHTML=periodFieldsMarkup();
const activeLabel=document.querySelector('#activeDialog');
const exportStatus=document.querySelector('#exportStatus');
const startButton=document.querySelector('#startExport');
const cancelButton=document.querySelector('#cancelExport');
const resetButton=document.querySelector('#resetDialog');
let periodControls,currentDialog=null,ready=false,busy=false,polling=false,commandGeneration=0;
periodControls=new PeriodControls(periodRoot,()=>renderExportState());

function setExportStatus(text,type=''){
  exportStatus.textContent=text;
  exportStatus.className='dialog-status '+type;
}
function renderExportState(){
  if(!periodControls)return;
  let valid=true;try{resolvePeriod(periodControls.getOptions());}catch{valid=false;}
  const running=Boolean(currentDialog?.exporting||currentDialog?.collecting);
  const resetting=Boolean(currentDialog?.resetting);
  const enabled=Boolean(form.elements['module.dialogs'].checked);
  startButton.disabled=!ready||!enabled||!currentDialog||busy||running||resetting||!valid||(currentDialog?.freshRequired&&periodControls.getOptions().rangeMode==='collected');
  resetButton.disabled=!ready||!enabled||!currentDialog||busy||running||resetting;
  resetButton.textContent=resetting?'Сбрасываем сбор…':'Сбросить сбор этого диалога';
  startButton.textContent=form.elements['dialogs.encrypt'].checked?'Скачать VKT':'Скачать ZIP';
  cancelButton.hidden=!running;
  cancelButton.disabled=busy;
  periodControls.setDisabled(busy||running||resetting);
}
async function refreshDialog(){
  if(polling||busy)return;
  polling=true;
  const generation=commandGeneration;
  try{
    const next=await activeDialog(chrome.tabs);
    if(generation!==commandGeneration)return;
    currentDialog=next;
    if(next.freshRequired&&['incremental','collected'].includes(periodControls.getOptions().rangeMode))periodControls.setOptions({rangeMode:'all'});
    activeLabel.textContent=currentDialog.title+' · собрано '+currentDialog.count+' сообщений'+(currentDialog.resetting?' · сброс':currentDialog.freshRequired?' · сбор сброшен':currentDialog.exporting?' · экспорт выполняется':currentDialog.collecting?' · идёт сбор':'');
    activeLabel.className='dialog-status';
  }catch(error){
    if(generation!==commandGeneration)return;
    currentDialog=null;
    activeLabel.textContent=error.message||String(error);
    activeLabel.className='dialog-status error';
  }finally{polling=false;renderExportState();}
}
startButton.addEventListener('click',async()=>{
  if(startButton.disabled)return;
  const expected=currentDialog;
  const options={...periodControls.getOptions(),downloadMedia:form.elements['dialogs.downloadMedia'].checked,encrypt:form.elements['dialogs.encrypt'].checked};
  commandGeneration++;busy=true;renderExportState();setExportStatus('Запускаем экспорт…');
  try{
    resolvePeriod(options);
    if(!await saveSettings(''))throw new Error('Не удалось сохранить параметры');
    await dialogCommand(chrome.tabs,expected,options);
    setExportStatus('Экспорт запущен. Прогресс и остановка доступны в панели на странице VK.','ok');
    if(currentDialog)currentDialog={...currentDialog,exporting:true};
    // Close the popup if the tab needs the password prompt.
    if(options.encrypt)window.close();
  }catch(error){setExportStatus(error.message||String(error),'error');}
  finally{busy=false;renderExportState();refreshDialog();}
});
resetButton.addEventListener('click',async()=>{
  if(resetButton.disabled||!window.confirm('Сбросить локальный сбор и отметку последнего экспорта этого диалога? Сообщения ВК и скачанные архивы не удаляются.'))return;
  const expected=currentDialog;commandGeneration++;busy=true;renderExportState();setExportStatus('Сбрасываем сбор…');
  try{
    const result=await resetDialog(chrome.tabs,expected);
    currentDialog={...expected,count:0,freshRequired:true};
    if(['incremental','collected'].includes(periodControls.getOptions().rangeMode))periodControls.setOptions({rangeMode:'all'});
    setExportStatus(result.cleanupWarning?'Сбор сброшен. Старый кэш изолирован.':'Сбор сброшен · 0 сообщений. Выберите период и начните заново.','ok');
  }catch(error){setExportStatus(error.message||String(error),'error');}
  finally{busy=false;renderExportState();refreshDialog();}
});
cancelButton.addEventListener('click',async()=>{
  if(cancelButton.disabled)return;
  commandGeneration++;busy=true;renderExportState();
  try{await dialogCommand(chrome.tabs,currentDialog,null,true);setExportStatus('Останавливаем…');}
  catch(error){setExportStatus(error.message||String(error),'error');}
  finally{busy=false;renderExportState();refreshDialog();}
});
init().then(()=>{
  ready=true;
  periodControls.setDefault(form.elements['dialogs.incremental'].checked?'incremental':'all');
  renderExportState();refreshDialog();
}).catch(showError);
setInterval(refreshDialog,1200);
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  await saveSettings('Настройки сохранены');
});
form.addEventListener('change', event => {
  if(!event.target.name)return;
  if(event.target.name==='dialogs.incremental')periodControls.setDefault(event.target.checked?'incremental':'all');
  renderExportState();
  saveSettings('Сохранено автоматически');
  if(event.target.name==='module.dialogs')setTimeout(refreshDialog,300);
});

async function saveSettings(message) {
  const data = new FormData(form);
  const settings = {
    modules: Object.fromEntries(Object.keys(defaults.modules).map((id) => [id, data.has(`module.${id}`)])),
    dialogs: { incremental: data.has('dialogs.incremental'), anonymize: data.has('dialogs.anonymize'), includeAttachments: data.has('dialogs.includeAttachments'), downloadMedia: data.has('dialogs.downloadMedia'), encrypt: data.has('dialogs.encrypt') },
    debug: { showMessageIds: data.has('debug.showMessageIds') },
    ui: {
      hideClips: data.has('ui.hideClips'), hideStories: data.has('ui.hideStories'), compactMenu: data.has('ui.compactMenu'), customCss: String(data.get('ui.customCss') || ''),
    },
  };
  try {
    await chrome.storage.sync.set(settings);
    status.style.color = '#72ca84'; status.textContent = message;
    setTimeout(() => { status.textContent = ''; }, 1600);
    return true;
  }
  catch (error) { showError(error); return false; }
}
document.querySelector('#resetArchives').addEventListener('click',async()=>{
  if(!window.confirm('Сбросить локальные сборы всех сохранённых диалогов? Скачанные архивы и сообщения ВК не удаляются.'))return;
  try{
    const keys=typeof chrome.storage.local.getKeys==='function'?await chrome.storage.local.getKeys():Object.keys(await chrome.storage.local.get(null));
    const peers=new Set(keys.map(key=>key.match(/^(?:dialogCollectorSession|dialogCollectorReset|dialogArchiveCheckpoint):(-?\d+)(?::|$)/)?.[1]).filter(Boolean).map(Number));
    const old=(await chrome.storage.local.get('dialogArchiveState')).dialogArchiveState||{};
    for(const peer of Object.keys(old))if(/^-?\d+$/.test(peer))peers.add(Number(peer));
    if(currentDialog?.peerId!=null)peers.add(currentDialog.peerId);
    const repo=new SessionPersistence();
    for(const peer of peers){const result=await repo.reset(peer);if(!result.ok)throw Error('Не удалось сбросить все сборы. Повторите операцию.');}
    status.style.color='#72ca84';status.textContent='Все сохранённые сборы сброшены';refreshDialog();
  }catch(error){showError(error);}
});
async function init() {
  const saved = await chrome.storage.sync.get(Object.keys(defaults));
  const values = { modules: { ...defaults.modules, ...saved.modules }, dialogs: { ...defaults.dialogs, ...saved.dialogs }, debug: { ...defaults.debug, ...saved.debug }, ui: { ...defaults.ui, ...saved.ui } };
  for (const [id, enabled] of Object.entries(values.modules)) form.elements[`module.${id}`].checked = enabled;
  for (const key of ['incremental', 'anonymize', 'includeAttachments', 'downloadMedia', 'encrypt']) form.elements[`dialogs.${key}`].checked = values.dialogs[key];
  form.elements['debug.showMessageIds'].checked = values.debug.showMessageIds;
  for (const key of ['hideClips', 'hideStories', 'compactMenu']) form.elements[`ui.${key}`].checked = values.ui[key];
  form.elements['ui.customCss'].value = values.ui.customCss;
}
function showError(error) { status.style.color = '#ff7a7a'; status.textContent = error.message || String(error); }
