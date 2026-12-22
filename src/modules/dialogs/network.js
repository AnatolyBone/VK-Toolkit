const MESSAGE_TYPE = 'vk-toolkit:network-response';

export class DialogNetwork {
  constructor(onResponse, logger) {
    this.onResponse = onResponse;
    this.logger = logger;
    this.listener = this.listener.bind(this);
    this.script = null;
    this.inject=null;
    this.active=false;
  }

  start() {
    this.active=true;
    window.addEventListener('message', this.listener);
    this.script = document.createElement('script');
    this.script.src = chrome.runtime.getURL('src/modules/dialogs/networkBridge.js');
    this.script.onload = () => this.script?.remove();
    this.inject=()=>{if(this.active&&this.script)(document.documentElement||document.head||document.body)?.appendChild(this.script);};
    if(document.documentElement)this.inject();
    else document.addEventListener('readystatechange',this.inject,{once:true});
  }

  stop() {
    this.active=false;
    if(this.inject)document.removeEventListener('readystatechange',this.inject);this.inject=null;
    window.removeEventListener('message', this.listener);
    this.script?.remove();
    window.postMessage({ type: 'vk-toolkit:network-stop' }, location.origin);
  }

  listener(event) {
    if (!this.active || event.source !== window || event.origin !== location.origin || event.data?.type !== MESSAGE_TYPE) return;
    this.onResponse(event.data.payload);
  }
}
