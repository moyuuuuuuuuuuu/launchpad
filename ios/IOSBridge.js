(() => {
  'use strict';
  let saved = window.__launchpadInitialState || '{}', sequence = 0;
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
  window.LaunchpadNative = {
    platform: 'ios', deviceName: window.__launchpadDeviceName || 'iOS 启动台',
    loadState: () => saved,
    saveState: value => { saved = value; send('save', { value }); },
    request: (id, method, address, token, body) => send('request', { id, method, address, token, body }),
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
