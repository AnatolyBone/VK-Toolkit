// A content script can outlive the extension context after reload/update.
// Check before accessing extension APIs; the page must be refreshed manually.
export function isContextInvalidated(error) {
  return /extension context invalidated|extension context is invalidated/i.test(String(error?.message||error||''));
}
export function extensionAvailable() {
  try {return Boolean(globalThis.chrome?.runtime?.id);} catch{return false;}
}
export class ExtensionLifecycle {
  constructor({probe=extensionAvailable,onInvalidate=()=>{}}={}) {
    this.probe=probe;this.onInvalidate=onInvalidate;this.invalidated=false;this.timer=null;
  }
  check() {
    if(this.invalidated)return false;
    try{if(this.probe())return true;}catch{}
    this.invalidate();
    return false;
  }
  handleError(error) {
    if(isContextInvalidated(error)){this.invalidate();return true;}
    return !this.check();
  }
  require() {
    if(!this.check())throw Object.assign(new Error('Расширение обновилось. Перезагрузите страницу VK (F5).'),{name:'AbortError'});
  }
  start() {
    if(this.check()&&this.timer==null)this.timer=setInterval(()=>this.check(),1000);
  }
  stop(){clearInterval(this.timer);this.timer=null;}
  invalidate(){
    if(this.invalidated)return;
    this.invalidated=true;this.stop();this.onInvalidate();
  }
}

// Listener removal must not throw during teardown after invalidation.
export function removeExtensionListener(getEvent,listener) {
  try{getEvent()?.removeListener(listener);}catch(error){if(!isContextInvalidated(error)&&extensionAvailable())throw error;}
}
