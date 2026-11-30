window.LaunchpadMedia = (() => {
  let database;
  function open() {
    if (!database) database = new Promise((resolve, reject) => {
      const request = indexedDB.open('launchpad-local-media', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('assets');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(new Error('本机媒体存储不可用'));
    });
    return database;
  }
  async function operation(mode, action) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction('assets', mode), store = transaction.objectStore('assets');
      const request = action(store); let value;
      request.onsuccess = () => value = request.result;
      transaction.oncomplete = () => resolve(value);
      transaction.onerror = () => reject(new Error('媒体保存失败，请检查本机存储空间'));
      transaction.onabort = () => reject(new Error('媒体存储已中止'));
    });
  }
  return {
    get: key => operation('readonly', store => store.get(key)),
    put: (key, blob, name) => operation('readwrite', store => store.put({ blob, name }, key)),
    remove: key => operation('readwrite', store => store.delete(key))
  };
})();
