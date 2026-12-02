import http from 'node:http';
import { readFile, writeFile, mkdir, rename as renameFile } from 'node:fs/promises';
import { randomBytes, randomInt, timingSafeEqual, createHash, generateKeyPairSync, createPublicKey, sign } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as realPlatform from './platform.mjs';
import { createHistory } from './history.mjs';
import { createDiscovery } from './discovery.mjs';
import { operationError } from './errors.mjs';
import { createCommands, validateScenes } from './commands.mjs';
import { createTransfers } from './transfers.mjs';
import { createFileMesh } from './file-mesh.mjs';
import { createSwitcher } from './switcher.mjs';
import { createRunningApps } from './running-apps.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const hash = token => createHash('sha256').update(token).digest('hex');
const equal = (a, b) => { if (typeof a !== 'string' || typeof b !== 'string') return false; const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

export async function createAgent(options = {}) {
  const platform = options.platform || realPlatform;
  const runningApps = createRunningApps(platform);
  const defaultData = process.platform === 'darwin' ? path.join(os.homedir(), 'Library/Application Support/LaunchpadAgent') : process.platform === 'win32' ? path.join(process.env.APPDATA || os.homedir(), 'LaunchpadAgent') : path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'launchpad-agent');
  const dataDir = options.dataDir || process.env.LAUNCHPAD_DATA_DIR || defaultData;
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const configPath = path.join(dataDir, 'config.json');
  let config;
  try { config = JSON.parse(await readFile(configPath, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; config = { id: randomBytes(12).toString('hex'), devices: [], apps: [] }; }
  if (!config.identityKey) config.identityKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1', privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } }).privateKey;
  const publicKey = createPublicKey(config.identityKey).export({ format: 'jwk' });
  const history = await createHistory(dataDir);
  let saving = Promise.resolve();
  function save() { const snapshot=JSON.stringify(config,null,2); saving = saving.catch(()=>{}).then(async()=>{await writeFile(configPath+'.tmp',snapshot,{mode:0o600});await renameFile(configPath+'.tmp',configPath);}); return saving; }
  await save();
  let pairCode = options.pairCode || String(randomInt(100000, 1000000));
  let pairExpiry = Date.now() + 10 * 60 * 1000;
  const attempts = new Map();
  let installed = [], scanTime = 0;
  async function catalog(force = false) {
    if (force || !scanTime || Date.now() - scanTime > 60000) { installed = await platform.listInstalledApps(); scanTime = Date.now(); }
    return [...new Map([...installed, ...config.apps].map(app => [app.id, app])).values()];
  }
  const switcher=createSwitcher(options.switcher);
  const commands = createCommands({platform,catalog,history});
  const transfers = await createTransfers(dataDir,options.receiveDir);
  const info = () => ({ id: config.id, name: config.displayName || platform.system.name, os: platform.system.os, version: '0.4.6-beta.1', capabilities: ['scenes','audioDevices','micMute','clipboard','transfers','fileMesh','wake','switcher',...(runningApps.supported ? ['runningApps'] : [])], actions: platform.actions, publicKey });
  let discovery, discoveryError = '';
  function refreshDiscovery() {
    discovery?.close(); discovery=undefined;
    if (options.discovery !== false && server.listening) discovery=createDiscovery(info(),server.address().port,error=>discoveryError=error);
  }
  async function rename(name) {
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 80) throw new Error('请填写 1–80 字的主机显示名称');
    config.displayName=name.trim(); await save(); refreshDiscovery(); return info();
  }
  const fileMesh = await createFileMesh({dataDir,config,saveConfig:save,info,transfers,discover:()=>discovery?.list()||[],fetcher:options.fileFetch,now:options.fileNow});
  const publicApp = app => ({ id: app.id, name: app.name, path: app.target, kind: app.kind });
  function json(res, status, data) { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(JSON.stringify(data)); }
  async function body(req, limit = 32768) {
    const chunks = []; let length = 0;
    for await (const chunk of req) { length += chunk.length; if (length > limit) throw Object.assign(new Error('请求过大'), { status: 413 }); chunks.push(chunk); }
    try { return JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch { throw Object.assign(new Error('请求内容格式错误'), { status: 400 }); }
  }
  const server = http.createServer(async (req, res) => {
    try {
      const host = req.headers.host || '';
      // Literal LAN hosts prevent a browser DNS-rebinding page from reaching the control API.
      const hostname = host.replace(/:\d+$/, '');
      if (!(hostname === 'localhost' || /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname) || hostname === '[::1]')) return json(res, 403, { error: '请使用电脑的局域网 IP 地址连接' });
      const origin = req.headers.origin;
      const allowedOrigins = ['https://appassets.androidplatform.net', 'https://launchpad.local', 'http://' + host, 'https://' + host];
      if (origin && !allowedOrigins.includes(origin)) return json(res, 403, { error: '不允许此网页连接控制端' });
      if (origin) { res.setHeader('Access-Control-Allow-Origin', origin); res.setHeader('Vary', 'Origin'); }
      if (req.method === 'OPTIONS') { res.writeHead(204, { 'Access-Control-Allow-Methods': 'GET,POST,DELETE', 'Access-Control-Allow-Headers': 'Authorization,Content-Type' }); return res.end(); }
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname === '/api/file-peer' && req.method === 'POST') return json(res,200,await fileMesh.handle(await body(req,800000)));
      if (url.pathname === '/api/info' && req.method === 'GET') {
        const challenge = url.searchParams.get('challenge');
        if (challenge && !/^[a-f0-9]{64}$/.test(challenge)) return json(res, 400, { error: '身份校验请求无效' });
        return json(res, 200, { ...info(), ...(challenge ? { proof: sign('sha256', Buffer.from('launchpad:' + config.id + ':' + challenge), { key: config.identityKey, dsaEncoding: 'ieee-p1363' }).toString('base64') } : {}) });
      }
      if (url.pathname === '/api/pair' && req.method === 'POST') {
        const address = req.socket.remoteAddress;
        const record = attempts.get(address) || { count: 0, until: 0 };
        if (record.until > Date.now()) return json(res, 429, { error: '配对尝试过多，请 1 分钟后再试' });
        const input = await body(req);
        if (Date.now() > pairExpiry) return json(res, 403, { error: '配对码已过期，请在电脑控制端刷新配对码' });
        if (!equal(String(input.code || ''), pairCode)) {
          record.count++; if (record.count >= 5) { record.until = Date.now() + 60000; record.count = 0; } attempts.set(address, record);
          return json(res, 403, { error: '配对码不正确' });
        }
        attempts.delete(address);
        const token = randomBytes(32).toString('hex');
        const device = { id: randomBytes(8).toString('hex'), name: String(input.name || 'Android 启动台').slice(0, 60), tokenHash: hash(token), created: new Date().toISOString() };
        config.devices.push(device); await save();
        return json(res, 200, { ...info(), token, deviceId: device.id });
      }
      if (url.pathname.startsWith('/api/')) {
        const token = (req.headers.authorization || '').replace(/^Bearer /, '');
        const paired = config.devices.find(d => equal(d.tokenHash, hash(token)));
        if (!token || !paired) return json(res, 401, { error: '请先配对，或重新连接这台电脑' });
        if (url.pathname === '/api/status' && req.method === 'GET') {
          const audio = await platform.getAudio().catch(() => ({ available: false }));
          const metrics = platform.getMetrics ? await platform.getMetrics().catch(() => null) : null;
          return json(res, 200, { ...info(), audio, metrics });
        }
        if (url.pathname === '/api/switcher' && req.method === 'POST') {const input=await body(req);return json(res,200,input.command==='begin'?await switcher.begin(paired.id):await switcher.command(paired.id,input));}
        if (url.pathname === '/api/audio-devices' && req.method === 'GET') return json(res,200,await platform.getAudioDevices());
        if (url.pathname === '/api/audio-devices' && req.method === 'POST') { const input=await body(req); return json(res,200,await platform.setAudioDevice(input.direction,input.id)); }
        if (url.pathname === '/api/microphone' && req.method === 'POST') return json(res,200,await platform.setMicrophoneMuted((await body(req)).muted));
        if (url.pathname === '/api/wake' && req.method === 'POST') { await platform.wakeDisplay(); return json(res,200,{ok:true}); }
        if (url.pathname === '/api/clipboard' && req.method === 'GET') { const content=await platform.readClipboard(); if (typeof content.text !== 'string' || Buffer.byteLength(content.text)>200000) throw new Error('电脑剪贴板文字超过 200 KB'); return json(res,200,content); }
        if (url.pathname === '/api/clipboard' && req.method === 'POST') { await platform.writeClipboard((await body(req,1250000)).text); return json(res,200,{ok:true}); }
        if (url.pathname === '/api/execute' && req.method === 'POST') return json(res,200,await commands.execute(paired.id,await body(req),paired.name));
        if (url.pathname === '/api/scenes' && req.method === 'GET') return json(res,200,{scenes:config.scenes || []});
        if (url.pathname === '/api/scenes' && req.method === 'POST') { config.scenes=validateScenes((await body(req,2100000)).scenes); await save(); return json(res,200,{ok:true}); }
        if (url.pathname === '/api/file-mesh/peers' && req.method === 'POST') return json(res,200,await fileMesh.register(paired.id,(await body(req,100000)).peers));
        if (url.pathname === '/api/file-mesh/presence' && req.method === 'POST') return json(res,200,fileMesh.presence(paired.id,await body(req)));
        if (url.pathname === '/api/file-mesh/targets' && req.method === 'GET') return json(res,200,{targets:await fileMesh.refreshTargets()});
        if (url.pathname === '/api/file-mesh/jobs' && req.method === 'GET') return json(res,200,{jobs:fileMesh.list(paired.id)});
        if (url.pathname === '/api/file-mesh/send' && req.method === 'POST') {const input=await body(req);return json(res,200,await fileMesh.send(input.fileIds,input.targetIds,paired.id,input.requestId));}
        if (url.pathname === '/api/file-mesh/update' && req.method === 'POST') {const input=await body(req);return json(res,200,await fileMesh.update(input.id,input.action,paired.id,input.offset,input.receipt,input.error));}
        if (url.pathname === '/api/file-mesh/relay' && req.method === 'POST') return json(res,200,await fileMesh.relay(paired.id,await body(req,800000)));
        if (url.pathname === '/api/files' && req.method === 'GET') return json(res,200,await transfers.list(paired.id));
        if (url.pathname === '/api/files' && req.method === 'POST') return json(res,200,await transfers.begin(paired.id,await body(req)));
        const fileRoute=/^\/api\/files\/([a-f0-9]{24})(?:\/(chunk|finish|prefix))?$/.exec(url.pathname);
        if (fileRoute) {
          const [,id,part]=fileRoute;
          if (req.method==='DELETE' && !part) {if(fileMesh.fileInUse(id))throw new Error('文件正在传输或等待重试，请先取消相关任务');return json(res,200,await transfers.remove(paired.id,id));}
          if (req.method==='GET' && part==='prefix') return json(res,200,{sha256:await transfers.prefix(id,Number(url.searchParams.get('length')))});
          if (req.method==='GET' && part==='chunk') return json(res,200,await transfers.download(id,Number(url.searchParams.get('offset'))));
          if (req.method==='POST' && part==='chunk') return json(res,200,await transfers.chunk(paired.id,id,await body(req,800000)));
          if (req.method==='POST' && part==='finish') return json(res,200,await transfers.finish(paired.id,id,await body(req)));
        }
        if (url.pathname === '/api/name' && req.method === 'POST') return json(res,200,await rename((await body(req)).name));
        if (url.pathname === '/api/discover' && req.method === 'GET') return json(res, 200, { computers: discovery?.list() || [], error: discoveryError });
        if (url.pathname === '/api/history' && req.method === 'GET') return json(res, 200, history.list({ appId: url.searchParams.get('appId'), status: url.searchParams.get('status'), limit: url.searchParams.get('limit') }));
        if (url.pathname === '/api/history' && req.method === 'DELETE') { await history.clear(); return json(res, 200, { ok: true }); }
        if (url.pathname === '/api/running-apps' && req.method === 'GET') return json(res, 200, await runningApps.list());
        if (url.pathname === '/api/running-apps/action' && req.method === 'POST') {
          const input = await body(req);
          return json(res, 200, await runningApps.act(input.appId, input.action));
        }
        if (url.pathname === '/api/app-state' && req.method === 'GET') {
          const app = (await catalog()).find(a => a.id === url.searchParams.get('appId'));
          if (!app) return json(res, 404, { error: '应用已从电脑移除' });
          const running = platform.isAppRunning ? await platform.isAppRunning(app).catch(() => null) : null;
          return json(res, 200, { running });
        }
        if (url.pathname === '/api/apps' && req.method === 'GET') return json(res, 200, { apps: (await catalog(url.searchParams.has('refresh'))).map(publicApp) });
        if (url.pathname === '/api/apps' && req.method === 'POST') {
          const input = await body(req); const app = ['website','folder'].includes(input.kind) ? await platform.validateShortcut(input.name,input.path,input.kind) : await platform.validateCustomApp(input.name, input.path);
          config.apps = [...config.apps.filter(a => a.id !== app.id), app]; await save();
          return json(res, 200, publicApp(app));
        }
        if (url.pathname === '/api/launch' && req.method === 'POST') {
          const input = await body(req); const app = (await catalog()).find(a => a.id === input.appId);
          if (!app) return json(res, 404, { error: '应用配置不存在，请刷新应用列表' });
          let result;
          try { result = await platform.launchApp(app); }
          catch (error) {
            const message = operationError(error, 'launch');
            await history.add({ appId: app.id, name: app.name, status: 'failure', mode: 'failed', message, client: paired.name }).catch(() => {});
            return json(res, 400, { error: message });
          }
          const recorded = await history.add({ appId: app.id, name: app.name, status: 'success', mode: result?.mode || 'launched', message: result?.warning || '', client: paired.name }).then(() => true, () => false);
          return json(res, 200, { ok: true, name: app.name, recorded, ...(result && typeof result === 'object' ? result : {}) });
        }
        if (url.pathname === '/api/action' && req.method === 'POST') {
          const input = await body(req);
          if (input.action === 'shutdown' && input.value !== true) throw new Error('请先确认关闭这台电脑');
          await platform.performAction(input.action, input.value);
          return json(res, 200, { ok: true });
        }
        if (url.pathname === '/api/devices' && req.method === 'GET') return json(res, 200, { devices: config.devices.map(({ tokenHash, ...d }) => d) });
        if (url.pathname.startsWith('/api/devices/') && req.method === 'DELETE') {
          const revoked = decodeURIComponent(url.pathname.slice('/api/devices/'.length));
          await fileMesh.revoke(revoked); config.devices = config.devices.filter(d => d.id !== revoked); await save();
          return json(res, 200, { ok: true });
        }
        return json(res, 404, { error: '接口不存在' });
      }
      if (req.method !== 'GET') return json(res, 405, { error: '不支持此方法' });
      const webRoot = path.resolve(here, '../web');
      const filename = path.resolve(webRoot, '.' + decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
      if (!filename.startsWith(webRoot + path.sep)) return json(res, 403, { error: '路径无效' });
      const data = await readFile(filename).catch(() => null);
      if (!data) return json(res, 404, { error: '文件不存在' });
      const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json' };
      res.writeHead(200, { 'Content-Type': types[path.extname(filename)] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' http: https:; object-src 'none'; frame-ancestors 'none'" }); res.end(data);
    } catch (error) { json(res, error.status || 400, { error: operationError(error) }); }
  });
  server.on('listening', refreshDiscovery);
  server.on('close', () => {discovery?.close();fileMesh.close();transfers.close();switcher.close();});
  return { server, info, rename, transfers, fileMesh, refreshDiscovery, get discoveryError() { return discoveryError; }, get pairCode() { return pairCode; }, get pairExpiry() { return pairExpiry; }, listDevices() { return config.devices.map(({ tokenHash, ...device }) => device); }, async revokeDevice(id) { await fileMesh.revoke(id); config.devices = config.devices.filter(d => d.id !== id); await save(); }, renewPairing() { const previous = pairCode; do { pairCode = String(randomInt(100000, 1000000)); } while (pairCode === previous); pairExpiry = Date.now() + 10 * 60 * 1000; attempts.clear(); }, async revokeAll() { config.devices = []; await save(); }, dataDir };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT || 43120);
  const agent = await createAgent();
  agent.server.listen(port, process.env.LAUNCHPAD_HOST || '0.0.0.0', () => {
    console.log('\n启动台控制端 0.4.6-beta.1 · ' + agent.info().name);
    for (const entries of Object.values(os.networkInterfaces())) for (const entry of entries || []) if (entry.family === 'IPv4' && !entry.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.)/.test(entry.address)) console.log('平板连接地址：http://' + entry.address + ':' + port);
    console.log('本机界面：http://127.0.0.1:' + port);
    console.log('临时配对码：' + agent.pairCode + '（10 分钟有效）');
    console.log('保持窗口运行。p：新配对码；r：撤销所有平板授权；Ctrl+C：停止。\n');
    if (process.stdin.isTTY) { process.stdin.setRawMode(true); process.stdin.resume(); process.stdin.on('data', chunk => { if (chunk.includes(3)) process.exit(); const key = chunk.toString().trim().toLowerCase(); if (key === 'p') { agent.renewPairing(); console.log('配对码：' + agent.pairCode + '（10 分钟有效）'); } if (key === 'r') agent.revokeAll().then(() => console.log('已撤销所有平板授权；需要重新配对。')); }); }
  });
  agent.server.on('error', error => { console.error('启动失败：' + error.message); process.exitCode = 1; });
}
