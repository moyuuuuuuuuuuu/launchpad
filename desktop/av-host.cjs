const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { randomBytes } = require('node:crypto');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const exec = promisify(execFile);

function createDesktopAVBridge({ BrowserWindow, ipcMain, resources, installer, platform = process.platform }) {
  let worker, loading, probe, probeTime = 0;
  const active = new Map(), pending = new Map();
  const workerURL = pathToFileURL(path.join(__dirname, 'av-host.html')).href;
  const helper = path.join(resources, platform === 'win32' ? 'agent/native/av/windows/bin/av-helper.exe' : 'agent/native/av/av-audio-helper');
  const speakerHelper = platform === 'win32' ? path.join(resources,'agent/native/av/free/build/system-audio-helper.exe') : helper;
  const trusted = event => worker && event.sender === worker.webContents && event.senderFrame?.url === workerURL;
  async function ensureWorker() {
    if (worker && !worker.isDestroyed()) { await loading; return; }
    worker = new BrowserWindow({ show: false, webPreferences: { preload: path.join(__dirname, 'av-host-preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' } });
    worker.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    worker.webContents.on('will-navigate', e => e.preventDefault());
    worker.webContents.on('render-process-gone', () => {
      for (const s of active.values()) { s.error = '音视频进程已退出'; s.child?.kill(); }
      for (const p of pending.values()) { clearTimeout(p.timer); p.reject(new Error('音视频进程已退出')); } pending.clear();
      worker.destroy(); worker = null;
    });
    loading = worker.loadFile(path.join(__dirname, 'av-host.html')); await loading;
  }
  async function task(command, payload = {}) {
    await ensureWorker();
    return new Promise((resolve, reject) => {
      const rpcId = randomBytes(12).toString('hex');
      const timer = setTimeout(() => { pending.delete(rpcId); reject(new Error('电脑音视频处理超时')); }, 14000);
      pending.set(rpcId, { resolve, reject, timer });
      worker.webContents.send('av:task', { ...payload, command, rpcId });
    });
  }
  ipcMain.on('av:reply', (event, id, result, error) => {
    if (!trusted(event)) return;
    const p = pending.get(id); if (!p) return;
    pending.delete(id); clearTimeout(p.timer);
    error ? p.reject(new Error(String(error).slice(0, 300))) : p.resolve(result);
  });
  function packet(s, type, value) {
    if (!s?.child?.stdin.writable || s.child.stdin.writableLength > (type === 1 ? 65536 : 8 * 1024 * 1024)) return;
    const data = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
    const frame = Buffer.allocUnsafe(5 + data.length); frame[0] = type; frame.writeUInt32LE(data.length, 1); data.copy(frame, 5);
    s.child.stdin.write(frame);
  }
  ipcMain.on('av:microphone', (event, id, pcm) => {
    if (!trusted(event) || !(pcm instanceof Float32Array) || pcm.byteLength > 16384 || pcm.byteLength % 8) return;
    const s = active.get(id); if (s?.channel === 'microphone') packet(s, 1, pcm);
  });
  ipcMain.on('av:camera', (event, id, rgba) => {
    if (!trusted(event) || !(rgba instanceof Uint8Array || rgba instanceof Uint8ClampedArray) || rgba.byteLength !== 1280 * 720 * 4) return;
    const s = active.get(id); if (s?.channel === 'camera') packet(s, 3, rgba);
  });
  async function capabilities() {
    const channels = ['microphone', 'speaker', 'camera'];
    if (!['darwin', 'win32'].includes(platform)) return Object.fromEntries(channels.map(c => [c, { available: false, reason: '此平台暂不支持虚拟音视频设备' }]));
    if (probe && Date.now() - probeTime < 2000) return probe;
    try {
      const { stdout } = await exec(helper, ['--probe'], { timeout: 4000, maxBuffer: 16000 });
      probe = JSON.parse(stdout);
    } catch { probe = Object.fromEntries(channels.map(c => [c, { available: false, reason: platform === 'win32' ? '当前构建未包含 Windows 原生音视频组件' : '请先安装启动台虚拟音视频组件' }])); }
    if (platform === 'win32') {
      try { probe.speaker = JSON.parse((await exec(speakerHelper,['--probe'],{timeout:4000,maxBuffer:16000})).stdout).speaker; }
      catch { probe.speaker={available:false,mode:'system-output',reason:'当前构建未包含免费系统声音采集组件'}; }
    }
    for (const channel of channels) {
      probe[channel] = { ...probe[channel], installation: await installer?.state(channel) };
      if (platform === 'win32' && channel !== 'camera' && probe[channel].installed && !probe[channel].available) {
        probe[channel].installation = { ...probe[channel].installation, canInstall: false };
        probe[channel].reason = '虚拟音频组件已安装，请在电脑的声音设置中启用对应设备';
      }
      if (!probe[channel].available && probe[channel].installation?.message) probe[channel].reason = probe[channel].installation.message;
    }
    probeTime = Date.now(); return probe;
  }
  async function close(id) {
    const s = active.get(id); if (!s) return;
    active.delete(id); s.child?.stdin.end();
    const child = s.child;
    const kill = setTimeout(() => child?.kill(), 1200); kill.unref();
    child?.once('exit', () => clearTimeout(kill));
    if (worker && !worker.isDestroyed()) await task('close', { id }).catch(() => {});
  }
  async function open(session) {
    const channel = session.channels[0], caps = await capabilities();
    if (!caps[channel]?.available) throw new Error(caps[channel]?.reason || '虚拟设备未准备好');
    const args = channel === 'camera' && platform === 'darwin' ? ['--camera', caps.camera.framePath] : ['--' + channel];
    const s = { channel, nativeReady:channel !== 'speaker', state: 'connecting', error: '', child: spawn(channel === 'speaker' ? speakerHelper : helper, args, { stdio: ['pipe', 'pipe', 'pipe'] }) };
    active.set(session.id, s);
    s.child.stdin.on('error', () => {});
    s.child.on('error', error => { s.error = error.message; });
    s.child.once('exit', code => { if (active.has(session.id)) { s.error = '虚拟设备连接已退出（' + code + '）'; void task('close', { id: session.id }).catch(() => {}); } });
    let buffered = Buffer.alloc(0), errors = '';
    s.child.stderr.on('data', chunk => { errors = (errors + chunk.toString()).slice(-2000); s.error = errors.trim(); });
    s.child.stdout.on('data', chunk => {
      buffered = Buffer.concat([buffered, chunk]);
      if (buffered.length > 1024 * 1024) { s.error = '无效音频帧'; s.child.kill(); return; }
      while (buffered.length >= 5) {
        const type = buffered[0], length = buffered.readUInt32LE(1);
        if (type === 4 && length === 0 && channel === 'speaker') { s.nativeReady=true;buffered=buffered.subarray(5);continue; }
        if (type !== 2 || length > 16384 || length % 8) { s.error = '无效音频帧'; s.child.kill(); return; }
        if (buffered.length < 5 + length) break;
        const pcm = new Float32Array(length / 4); Buffer.from(pcm.buffer).set(buffered.subarray(5, 5 + length));
        if (worker && !worker.isDestroyed()) worker.webContents.send('av:speaker', session.id, pcm);
        buffered = buffered.subarray(5 + length);
      }
    });
    try {
      const answer = await task('open', session);
      if (s.error) throw new Error(s.error);
      return answer;
    } catch (error) { await close(session.id); throw error; }
  }
  return {
    capabilities, open, close,
    install: async channel => { const caps = await capabilities(); const result = await installer?.install(channel, caps[channel]?.installed === true); if (!result) throw new Error('当前构建未包含音视频安装组件'); probeTime = 0; return result; },
    status: async id => { const s = active.get(id); if(!s||s.error)return{state:'failed',error:s?.error||'音视频已断开'};const report=await task('status',{id});return !s.nativeReady&&report.state==='connected'?{...report,state:'connecting'}:report; },
    mute: (id, muted) => task('mute', { id, muted }),
    closeAll: async () => { await Promise.all([...active.keys()].map(close)); if (worker && !worker.isDestroyed()) worker.destroy(); worker = null; },
  };
}
module.exports = { createDesktopAVBridge };
