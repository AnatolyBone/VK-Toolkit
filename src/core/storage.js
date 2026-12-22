export class Storage {
  constructor(lifecycle){this.lifecycle=lifecycle;}
  async call(fn){
    this.lifecycle?.require();
    try{return await fn();}catch(error){this.lifecycle?.handleError(error);throw error;}
  }
  async get(key, fallback = null) {
    const result = await this.call(()=>chrome.storage.sync.get(key));
    return result[key] ?? fallback;
  }

  async set(key, value) {
    await this.call(()=>chrome.storage.sync.set({[key]:value}));
    return value;
  }

  async update(key, updater, fallback = {}) {
    const current = await this.get(key, fallback);
    return this.set(key, updater(current));
  }

  async remove(key) {
    await this.call(()=>chrome.storage.sync.remove(key));
  }
}
