import { ModuleManager } from './core/moduleManager.js';
import { Storage } from './core/storage.js';
import { EventBus } from './core/eventBus.js';
import { ExtensionLifecycle } from './core/lifecycle.js';
import { Logger } from './core/logger.js';
import dialogs from './modules/dialogs/module.js';
import debug from './modules/debug/module.js';
import photos from './modules/photos/module.js';
import ui from './modules/ui/module.js';

const logger = new Logger('runtime');
const lifecycle=new ExtensionLifecycle({onInvalidate:()=>{
  // The old isolated world cannot reconnect after an extension reload.
  // Don't try Chrome APIs again; stop modules and offer an explicit reload.
  void manager.destroy().finally(()=>showReloadNotice());
}});
const context = { storage: new Storage(lifecycle), events: new EventBus(), logger, lifecycle };
const manager = new ModuleManager(context);

[dialogs, debug, photos, ui].forEach((module) => manager.register(module));
lifecycle.start();
manager.start().catch(error=>{if(!lifecycle.handleError(error))logger.error('Startup failed',error);});

globalThis.VKToolkit = { manager, context };


function showReloadNotice(){
  if(!document.documentElement||document.getElementById('vk-toolkit-reload-notice'))return;
  // A fresh instance, if present, must not be obscured by the stale one.
  if(document.getElementById('vk-toolkit-dialogs'))return;
  const host=document.createElement('div');
  host.id='vk-toolkit-reload-notice';
  Object.assign(host.style,{position:'fixed',bottom:'14px',right:'14px',zIndex:'2147483647',width:'min(320px,calc(100vw - 28px))'});
  const root=host.attachShadow({mode:'open'});
  const panel=document.createElement('section');
  panel.setAttribute('role','status');
  panel.style.cssText='padding:13px;border:1px solid #474950;border-radius:12px;background:#19191a;color:#fff;box-shadow:0 6px 26px #0005;font:13px/1.4 system-ui,sans-serif';
  const title=document.createElement('strong');title.textContent='VK Toolkit: требуется обновление страницы';
  const info=document.createElement('p');info.textContent='Расширение обновилось или было отключено. Старый сбор остановлен. Нажмите F5; несохранённые данные могли потеряться.';
  const refresh=document.createElement('button');refresh.textContent='Перезагрузить страницу';refresh.style.cssText='width:100%;padding:9px;border:0;border-radius:7px;background:#447bba;color:#fff;font:inherit;cursor:pointer';refresh.onclick=()=>location.reload();
  panel.append(title,info,refresh);root.append(panel);document.documentElement.append(host);
}
