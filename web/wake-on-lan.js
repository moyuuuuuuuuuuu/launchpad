/* Shared WOL validation and client orchestration. No packet is sent on load or reconnect. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.LaunchpadWake = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  function mac(value) {
    if (typeof value !== 'string') throw new Error('请输入有线网卡的 MAC 地址');
    const text = value.trim();
    if (!/^(?:[\da-f]{12}|(?:[\da-f]{2}:){5}[\da-f]{2}|(?:[\da-f]{2}-){5}[\da-f]{2}|(?:[\da-f]{4}\.){2}[\da-f]{4})$/i.test(text)) throw new Error('MAC 地址格式无效，例如 00:11:22:33:44:55');
    const compact = text.replace(/[:.\-]/g, '').toUpperCase();
    if (/^0{12}$/.test(compact) || (parseInt(compact.slice(0, 2), 16) & 1)) throw new Error('请选择有效的单播网卡 MAC 地址');
    return compact.match(/../g).join(':');
  }
  function ipv4(value) {
    if (typeof value !== 'string' || !/^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/.test(value)) return null;
    const bytes = value.split('.').map(Number);
    return bytes.every(n => n <= 255) ? bytes : null;
  }
  function privateIPv4(value) {
    const a = ipv4(value);
    return !!a && (a[0] === 10 || a[0] === 172 && a[1] >= 16 && a[1] <= 31 || a[0] === 192 && a[1] === 168);
  }
  function normalize(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('网络唤醒配置无效');
    const broadcast = value.broadcast === undefined || value.broadcast === '' ? 'auto' : value.broadcast;
    if (broadcast !== 'auto' && broadcast !== '255.255.255.255' && !privateIPv4(broadcast)) throw new Error('广播地址须为本地 IPv4 地址，或选择自动');
    const port = value.port === undefined || value.port === '' ? 9 : Number(value.port);
    if (!Number.isInteger(port) || ![7, 9].includes(port)) throw new Error('唤醒端口仅支持 UDP 7 或 9');
    const via = value.via === undefined ? 'local' : value.via;
    if (typeof via !== 'string' || !via || via.length > 128) throw new Error('请选择有效的发送设备');
    return { enabled: value.enabled !== false, mac: mac(value.mac), broadcast, port, via };
  }
  function packet(value) {
    const bytes = mac(value).split(':').map(v => parseInt(v, 16)), data = new Uint8Array(102);
    data.fill(255, 0, 6);
    for (let i = 0; i < 16; i++) data.set(bytes, 6 + i * 6);
    return data;
  }
  function createController(context) {
    const { devices, statusFor, native, api, callbacks, nextId, checkDevice, changed = () => {}, notify = () => {}, active = () => true,
      now = Date.now, schedule = setTimeout, cancel = clearTimeout, waitMs = 90000 } = context;
    const jobs = new Map();
    function valid(target) { return devices().includes(target); }
    function finish(job, phase, message) {
      if (jobs.get(job.target.id) !== job) return;
      cancel(job.timer); cancel(job.expiryTimer); job.phase = phase; job.message = message; changed();
      if (valid(job.target)) notify(message, phase === 'online' ? 'success' : 'info');
    }
    async function observe(job) {
      if (jobs.get(job.target.id) !== job || job.phase !== 'waiting') return;
      if (!valid(job.target) || !active()) return finish(job, 'unconfirmed', '已停止等待上线；唤醒请求不会自动重发');
      if (statusFor(job.target.id)?.online) return finish(job, 'online', '「' + job.target.name + '」的控制端已上线');
      if (now() >= job.deadline) return finish(job, 'unconfirmed', '尚未确认「' + job.target.name + '」上线，请检查电脑电源、网络和唤醒设置');
      try { await checkDevice(job.target); } catch { /* Offline is not proof of power state. */ }
      if (jobs.get(job.target.id) !== job || job.phase !== 'waiting') return;
      if (!valid(job.target) || !active()) return finish(job, 'unconfirmed', '已停止等待上线；唤醒请求不会自动重发');
      if (statusFor(job.target.id)?.online) return finish(job, 'online', '「' + job.target.name + '」的控制端已上线');
      job.timer = schedule(() => void observe(job), Math.min(3000, Math.max(0, job.deadline - now())));
    }
    function localSend(config) {
      return new Promise((resolve, reject) => {
        const id = 'wol-' + nextId();
        const timer = schedule(() => { callbacks.delete(id); reject(new Error('未能确认唤醒包已发送，请检查网络后手动重试')); }, 8000);
        callbacks.set(id, { timer, resolve: value => { cancel(timer); resolve(value); }, reject: error => { cancel(timer); reject(error); } });
        try { native.wakeOnLan(id, JSON.stringify(config)); }
        catch (error) { callbacks.delete(id); cancel(timer); reject(error); }
      });
    }
    return {
      state(id) { const job = jobs.get(id); return job ? { phase: job.phase, message: job.message } : null; },
      busy(id) { return ['sending', 'waiting'].includes(jobs.get(id)?.phase); },
      async send(target) {
        if (context.isDemo?.()) throw new Error('演示模式不会发送真实唤醒包');
        if (!valid(target) || !active()) throw new Error('请返回启动台并选择已配对的电脑');
        if (this.busy(target.id)) throw new Error('唤醒请求正在处理中，请等待结果');
        if (!target.wakeOnLan?.enabled) throw new Error('请先保存并启用网络唤醒配置');
        const config = normalize(target.wakeOnLan);
        if (statusFor(target.id)?.online) throw new Error('电脑控制端已在线，无需网络唤醒');
        let relay;
        if (config.via === 'local') {
          if (typeof native?.wakeOnLan !== 'function') throw new Error('当前客户端不支持直接发送，请选择另一台已配对电脑代发');
        } else {
          relay = devices().find(d => d.id === config.via);
          if (!relay || relay.id === target.id) throw new Error('代发电脑已移除或与目标相同，请重新配置');
          // A transient offline flag may be stale. The authenticated request below is authoritative.
        }
        const job = { target, phase: 'sending', message: '正在发送唤醒请求' }; jobs.set(target.id, job); changed();
        try {
          const result = relay ? await api('wake-on-lan', 'POST', { mac: config.mac, broadcast: config.broadcast, port: config.port }, relay) : await localSend(config);
          if (result?.sent !== true) throw new Error('未能确认唤醒包已发送，请检查发送设备后手动重试');
          if (!valid(target) || !active()) { finish(job, 'unconfirmed', '已发送唤醒请求；已停止等待上线'); return; }
          job.phase = 'waiting'; job.message = '已发送唤醒请求，等待控制端上线'; job.deadline = now() + waitMs; changed(); notify(job.message, 'info');
          job.expiryTimer = schedule(() => finish(job, 'unconfirmed', '尚未确认「' + target.name + '」上线，请检查电脑电源、网络和唤醒设置'), waitMs);
          job.timer = schedule(() => void observe(job), 1000);
        } catch (error) { job.phase = 'error'; job.message = error.message; changed(); throw error; }
      },
      suspend() { for (const job of jobs.values()) if (job.phase === 'waiting') finish(job, 'unconfirmed', '已停止等待上线；唤醒请求不会自动重发'); },
    };
  }
  return { mac, ipv4, privateIPv4, normalize, packet, createController };
});
