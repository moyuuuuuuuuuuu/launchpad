import { randomBytes } from 'node:crypto';

export const AV_CHANNELS = ['microphone', 'speaker', 'camera'];
const fail = (message, status = 400) => Object.assign(new Error(message), { status });

// One expiring lease per tablet/channel, exclusive ownership of each endpoint.
// Media never passes through these HTTP endpoints: WebRTC supplies DTLS/SRTP.
export function createAVService({ bridge, now = Date.now, leaseMs = 18000 } = {}) {
  const sessions = new Map();
  const installing = new Map();
  const installAttempts = new Map();
  let closed = false;
  const publicSession = s => ({ id: s.id, channels: [...s.channels], state: s.state, expiresAt: s.expiresAt, error: s.error || '', muted: s.muted });
  async function capabilities() {
    if (closed || !bridge) return Object.fromEntries(AV_CHANNELS.map(c => [c, { available: false, reason: '请使用支持音视频的电脑控制端' }]));
    const result = await bridge.capabilities();
    return Object.fromEntries(AV_CHANNELS.map(c => [c, {
      available: result?.[c]?.available === true, reason: String(result?.[c]?.reason || '').slice(0, 500),
      ...(c === 'speaker' && result?.[c]?.mode === 'system-output' ? {mode:'system-output'} : {}),
      ...(typeof result?.[c]?.deviceId === 'string' ? { deviceId: result[c].deviceId } : {}),
      installation: {
        canInstall: typeof bridge.install === 'function' && result?.[c]?.installation?.canInstall === true,
        component: c === 'camera' ? 'camera' : 'audio',
        state: ['idle', 'installing', 'cancelled', 'failed', 'restart'].includes(result?.[c]?.installation?.state) ? result[c].installation.state : 'idle',
        message: String(result?.[c]?.installation?.message || '').slice(0, 500),
      },
    }]));
  }
  async function install(owner, input) {
    if (closed) throw fail('音视频服务已关闭', 503);
    if (!AV_CHANNELS.includes(input?.channel) || input.confirmed !== true) throw fail('请先确认安装对应的音视频组件');
    const caps = await capabilities(), channel = input.channel;
    if (caps[channel].available) return { status: 'complete' };
    if (!caps[channel].installation.canInstall) throw fail(caps[channel].reason || '此安装包未包含可安装的音视频组件', 503);
    const component = channel === 'camera' ? 'camera' : 'audio';
    if (installing.has(component)) throw fail('电脑正在处理此组件的安装，请稍后重试', 409);
    const key = owner + ':' + component;
    if (now() - (installAttempts.get(key) ?? -Infinity) < 60000) throw fail('安装提示已发送，请先在电脑上完成安装', 429);
    installAttempts.set(key, now());
    const operation = Promise.resolve().then(() => bridge.install(channel));
    installing.set(component, operation);
    try { return await operation; }
    finally { if (installing.get(component) === operation) installing.delete(component); }
  }
  function own(owner, id) {
    const s = sessions.get(id);
    if (!s || s.owner !== owner) throw fail('音视频会话已结束或不属于此平板', 404);
    return s;
  }
  async function remove(id) {
    const s = sessions.get(id);
    if (!s) return;
    sessions.delete(id); s.state = 'closed';
    await bridge?.close(id).catch(() => {});
  }
  async function stop(owner, id) { own(owner, id); await remove(id); return { ok: true }; }
  async function revoke(owner) { await Promise.all([...sessions.values()].filter(s => s.owner === owner).map(s => remove(s.id))); }
  async function start(owner, input, clientName = '') {
    if (closed) throw fail('音视频服务已关闭', 503);
    if (!Array.isArray(input.channels) || input.channels.length !== 1 || input.channels.some(c => !AV_CHANNELS.includes(c))) throw fail('每个音视频会话必须只包含一个独立通道');
    if (typeof input.offer !== 'string' || input.offer.length > 131072 || !input.offer.startsWith('v=0') || !input.offer.includes('a=fingerprint:')) throw fail('WebRTC 协商信息无效');
    const caps = await capabilities();
    for (const c of input.channels) if (!caps[c].available) throw fail(caps[c].reason || '电脑尚未安装对应的虚拟设备', 503);
    for (const s of sessions.values()) if (s.owner !== owner && s.channels.some(c => input.channels.includes(c))) throw fail('此音视频设备正在被另一台平板使用，请先断开', 409);
    await Promise.all([...sessions.values()].filter(s => s.owner === owner && s.channels.some(c => input.channels.includes(c))).map(s => remove(s.id)));
    // Recheck after asynchronous teardown; another tablet may have acquired a lease.
    if (closed) throw fail('音视频服务已关闭', 503);
    for (const s of sessions.values()) if (s.channels.some(c => input.channels.includes(c))) throw fail('音视频设备已被占用', 409);
    const s = { id: randomBytes(12).toString('hex'), owner, clientName: String(clientName).slice(0, 60), channels: [...input.channels], state: 'connecting', muted: false, expiresAt: now() + leaseMs };
    sessions.set(s.id, s);
    try {
      const answer = await bridge.open({ ...publicSession(s), offer: input.offer });
      if (sessions.get(s.id) !== s) { await bridge.close(s.id).catch(() => {}); throw fail('音视频连接已取消', 409); }
      if (typeof answer !== 'string' || answer.length > 131072 || !answer.startsWith('v=0')) throw fail('电脑未能建立音视频连接', 502);
      s.expiresAt = now() + leaseMs;
      return { ...publicSession(s), answer };
    } catch (error) { await remove(s.id); throw error; }
  }
  async function heartbeat(owner, id) {
    const s = own(owner, id);
    if (s.expiresAt <= now()) { await remove(id); throw fail('音视频会话已过期，请重新连接', 410); }
    const report = await bridge.status(id);
    if (sessions.get(id) !== s) throw fail('音视频会话已结束', 410);
    if (['failed', 'closed'].includes(report?.state)) { await remove(id); throw fail(report.error || '音视频连接已断开', 502); }
    s.state = report?.state === 'connected' ? 'connected' : 'connecting';
    s.expiresAt = now() + leaseMs;
    return publicSession(s);
  }
  async function mute(owner, id, muted) {
    const s = own(owner, id);
    if (!s.channels.includes('microphone') || typeof muted !== 'boolean') throw fail('麦克风静音参数无效');
    await bridge.mute(id, muted); s.muted = muted; return publicSession(s);
  }
  const timer = setInterval(() => { for (const s of sessions.values()) if (s.expiresAt <= now()) void remove(s.id); }, Math.min(2000, leaseMs));
  timer.unref();
  return {
    capabilities, install, start, heartbeat, stop, mute, revoke, disconnect: remove,
    status: async owner => ({ capabilities: await capabilities(), sessions: [...sessions.values()].filter(s => s.owner === owner).map(publicSession) }),
    list: () => [...sessions.values()].map(s => ({ ...publicSession(s), deviceId: s.owner, name: s.clientName })),
    close: async () => { closed = true; clearInterval(timer); await Promise.all([...sessions.keys()].map(remove)); },
  };
}
