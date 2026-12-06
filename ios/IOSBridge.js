(() => {
  'use strict';
  const initial = window.__launchpadStateStatus === undefined ? {schema:1,ready:true,state:window.__launchpadInitialState || '{}'} : window.__launchpadStateStatus;
  let saved = initial?.state, sequence = 0, stateReady = initial?.schema === 1 && initial?.ready === true && typeof saved === 'string';
  let saveQueue = Promise.resolve();
  function readable() { if (!stateReady) throw new Error('本机配置暂时无法读取，请重新打开后核查；原数据已保留'); }
  const send = (op, data = {}) => window.webkit.messageHandlers.launchpad.postMessage({ op, ...data });
  const pending = new Map();
  window.IOSLocal = {
    resolve(id, value, error) {
      const call = pending.get(id); if (!call) return;
      pending.delete(id); clearTimeout(call.timer);
      error ? call.reject(new Error(error)) : call.resolve(value);
    },
    invoke(op, data = {}, timeout = 120000) {
      return new Promise((resolve, reject) => {
        const id = 'ios-local-' + (++sequence);
        const timer = setTimeout(() => { pending.delete(id); reject(new Error('本机操作超时，请重试')); }, timeout);
        pending.set(id, { resolve, reject, timer });
        try { send(op, { ...data, id }); }
        catch (error) { clearTimeout(timer); pending.delete(id); reject(error); }
      });
    },
  };
  window.IOSProof = {
    async verify(key, id, challenge, response) {
      return !!(await window.IOSLocal.invoke('verify', { key, computer: id, challenge, response }, 5000))?.valid;
    },
  };
  function persist(value) {
    readable();
    const task = saveQueue.then(async () => {
      readable();
      const result = await window.IOSLocal.invoke('saveConfirmed', { value }, 10000);
      if (result?.ok !== true) throw new Error('本机配置保存尚未确认');
      saved = value; return true;
    }).catch(error => {
      if (stateReady) {
        stateReady = false;
        window.dispatchEvent(new CustomEvent('launchpad-native-error', {detail:'本机配置保存尚未确认，请重新打开后核查；尚未提交后台任务'}));
      }
      throw error;
    });
    saveQueue = task.catch(() => {});
    return task;
  }
  window.LaunchpadNative = {
    platform: 'ios', deviceName: window.__launchpadDeviceName || 'iOS 启动台',
    licenseIdentity: (operation, input = {}) => window.IOSLocal.invoke('licenseIdentity', { operation, json: JSON.stringify(input) }, 10000),
    licenseAccount: (operation, input = {}) => window.IOSLocal.invoke('licenseAccount', { operation, json: JSON.stringify(input) }, 25000),
    releaseCatalog: (operation, input = {}) => window.IOSLocal.invoke('releaseCatalog', { operation, json: JSON.stringify(input) }, 25000),
    stateStatus: () => JSON.stringify(stateReady ? {schema:1,ready:true,state:saved} : {schema:1,ready:false}),
    reloadState: () => send('reloadState'),
    loadState: () => { readable(); return saved; },
    saveState: value => {
      readable();
      if (window.__launchpadIntegrationTesting === true) { saved = value; return; }
      persist(value).catch(() => {});
    },
    saveStateConfirmed: async value => persist(value),
    request: (id, method, address, token, body) => send('request', { id, method, address, token, body }),
    secureRequest: (id, method, address, token, body, publicKey, hostID) => send('secureRequest', { id, method, address, token, body, publicKey, hostID }),
    discover: id => send('discover', { id }),
    setTheme: theme => send('theme', { theme, mode: document.querySelector('.lp-theme')?.value || 'dark' }),
    screenPolicy: (awake, direction, dim) => send('screen', { awake, direction, dim }),
    readLocalClipboard: id => send('readLocalClipboard', { id }),
    writeLocalClipboard: (id, text) => send('writeLocalClipboard', { id, text }),
    saveFile: (id, name, data) => send('saveFile', { id, name, data }),
    shelf: (id, operation, json) => send('shelf', { id, operation, json }),
    media: (operation, input = {}) => window.IOSLocal.invoke('media', { operation, json: JSON.stringify(input) }),
    backgroundApp: () => {}, // iOS does not provide a public API to minimize an app.
  };
  const install = () => {
    if (window.LaunchpadConnection) window.LaunchpadConnection.verifyIdentity = async (key, id, challenge, response) => {
      try { return await window.IOSProof.verify(key, id, challenge, response); } catch { return false; }
    };
    const hint = document.querySelector('.lp-screenhint');
    if (hint) hint.textContent = 'iPhone / iPad 支持前台常亮、屏保调暗与方向切换；部分方向受设备和系统旋转锁定限制。';
  };
  document.addEventListener('DOMContentLoaded', install, { once: true });
})();
