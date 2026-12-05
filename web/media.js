window.LaunchpadMedia = (() => {
  const native = window.LaunchpadNative;
  if (typeof native?.media === 'function') {
    const call = (op, input) => native.media(op, input);
    return {
      async get(key) {
        const { asset } = await call('get', { key });
        if (!asset) return null;
        if (!Number.isSafeInteger(asset.size) || asset.size <= 0 || asset.size > 64 * 1024 * 1024) throw new Error('本机媒体记录无效');
        const C = window.LaunchpadTransferCore, parts = [];
        let offset = 0;
        while (offset < asset.size) {
          const chunk = await call('chunk', { id: asset.id, offset });
          const bytes = C.decode(chunk.data);
          if (!bytes.length || bytes.length > C.chunkSize || chunk.offset !== offset + bytes.length || chunk.offset > asset.size) throw new Error('本机媒体文件不完整');
          parts.push(bytes); offset = chunk.offset;
        }
        return { name: asset.name, blob: new Blob(parts, { type: asset.type }) };
      },
      async put(key, blob, name) {
        const C = window.LaunchpadTransferCore;
        const record = await call('begin', { key, name, size: blob.size, type: blob.type });
        try {
          const hash = new C.Hash();
          for (let offset = 0; offset < blob.size; offset += C.chunkSize) {
            const bytes = new Uint8Array(await blob.slice(offset, offset + C.chunkSize).arrayBuffer());
            hash.update(bytes);
            const reply = await call('append', { id: record.id, offset, data: C.encode(bytes) });
            if (reply.offset !== offset + bytes.length) throw new Error('媒体保存进度无效');
          }
          await call('finish', { id: record.id, sha256: hash.digest() });
        } catch (error) {
          await call('abort', { id: record.id }).catch(() => {});
          throw error;
        }
      },
      remove: key => call('remove', { key }),
    };
  }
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
