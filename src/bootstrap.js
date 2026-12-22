(() => {
  const report=error=>{if(!/extension context invalidated/i.test(String(error?.message||error||'')))console.error('[VK Toolkit] Startup failed',error);};
  try{
    if(!chrome.runtime?.id)return;
    const runtimeUrl=chrome.runtime.getURL('src/runtime.js');
    import(runtimeUrl).catch(report);
  }catch(error){report(error);}
})();
