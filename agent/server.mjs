import http from 'node:http';
import https from 'node:https';
import { readFile, mkdir } from 'node:fs/promises';
import { randomBytes, timingSafeEqual, createHash, generateKeyPairSync, createPublicKey, sign } from 'node:crypto';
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
import { createLicenseStore } from './license-store.mjs';
import { createSceneJobs } from './scene-jobs.mjs';
import { createScenePeer } from './scene-peer.mjs';
import { lockDataDirectory } from './data-directory-lock.mjs';
import { createSceneRetirement } from './scene-retirement.mjs';
import { createLicenseActivationProof } from './device-proof.mjs';
import { createLicenseSessions, proRoute } from './license-session.mjs';
import { createPairingCode } from './pairing-code.mjs';
import { createWakeSender } from './wake-on-lan.mjs';
import { createTlsIdentity } from './tls-identity.mjs';
import { createTlsMaintenance } from './tls-maintenance.mjs';
import { createPeerTransport } from './peer-transport.mjs';
import { loadTransportPolicy, selectTransportPolicy } from './transport-policy.mjs';
import { openAgentConfig } from './config-store.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const buildVersion=JSON.parse(await readFile(new URL('./package.json',import.meta.url),'utf8')).version;
const hash = token => createHash('sha256').update(token).digest('hex');
const equal = (a, b) => { if (typeof a !== 'string' || typeof b !== 'string') return false; const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

export async function createAgent(options = {}) {
  const version=options.version??buildVersion;
  selectTransportPolicy({version,requested:options.transport});
  const wakeDisplay = options.platform ? null : realPlatform.createWakeDisplay();
  const platform = options.platform || { ...realPlatform, wakeDisplay: () => wakeDisplay.wake() };
  const runningApps = createRunningApps(platform);
  const defaultData = process.platform === 'darwin' ? path.join(os.homedir(), 'Library/Application Support/LaunchpadAgent') : process.platform === 'win32' ? path.join(process.env.APPDATA || os.homedir(), 'LaunchpadAgent') : path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'launchpad-agent');
  const dataDir = options.dataDir || process.env.LAUNCHPAD_DATA_DIR || defaultData;
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const directoryLock = await lockDataDirectory(dataDir), cleanup = [];
  try {
  cleanup.push(() => wakeDisplay?.close());
  const configuration=await openAgentConfig({dataDir,writeState:options.configWrite});
  const transportPolicy=await loadTransportPolicy({dataDir,version,requested:options.transport,writeState:options.transportPolicyWrite});
  const transport=transportPolicy.scheme;
  const licenses = await createLicenseStore({ dataDir,
    publicKeys: options.licensePublicKeys ?? JSON.parse(await readFile(new URL('./license-public-keys.json', import.meta.url), 'utf8')),
    version: options.licenseVersion || version, now: options.licenseNow });
  cleanup.push(() => licenses.flush());
  const config=configuration.config;
  await configuration.checkpoint(version);
  if (!config.identityKey) config.identityKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1', privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } }).privateKey;
  config.configurationSchema=1;
  const licenseProof = createLicenseActivationProof({ hostId: config.id, now: options.licenseProofNow });
  const licenseSessions = createLicenseSessions({ hostId: config.id, now: options.licenseProofNow });
  const publicKey = createPublicKey(config.identityKey).export({ format: 'jwk' });
  const history = await createHistory(dataDir);
  cleanup.push(() => history.flush());
  const save=()=>configuration.save();
  cleanup.push(() => configuration.flush().catch(() => {}));
  await save();
  let tlsMaintenance;
  let tlsIdentity=transport==='https'?await createTlsIdentity({dataDir,hostId:config.id,identityKey:config.identityKey,now:options.tlsNow,repairClock:options.tlsRepairClock===true}):null;
  const pairing = createPairingCode({ ...options.pairingClock, initialCode: options.pairCode, onChange: options.onPairingChanged });
  cleanup.push(() => pairing.close());
  const attempts = new Map();
  let installed = [], scanTime = 0;
  async function catalog(force = false) {
    if (force || !scanTime || Date.now() - scanTime > 60000) { installed = await platform.listInstalledApps(); scanTime = Date.now(); }
    return [...new Map([...installed, ...config.apps].map(app => [app.id, app])).values()];
  }
  const switcher=createSwitcher(options.switcher);
  cleanup.push(() => switcher.close());
  const commands = createCommands({platform,catalog,history});
  const retirement = await createSceneRetirement({ dataDir }); cleanup.push(() => retirement.close());
  const peerTransport=await createPeerTransport({dataDir,hostId:config.id,secure:transport==='https',writeState:options.peerSecurityWrite});
  cleanup.push(()=>peerTransport.close());
  const scenePeer = await createScenePeer({ dataDir, hostId: config.id, privateKey: config.identityKey,
    peerTransport,
    retirement,
    ownerExists: owner => config.devices.some(device => device.id === owner), execute: commands.execute,
    fetcher: options.sceneFetch, now: options.sceneNow, ...options.sceneTimings });
  cleanup.push(() => scenePeer.close());
  const sceneJobs = await createSceneJobs({ dataDir, hostId: config.id, execute: commands.execute,
    peer: scenePeer,
    retirement,
    ownerExists: owner => config.devices.some(device => device.id === owner),
    authorize: async owner => (await licenses.status(config.devices.find(device => device.id === owner)?.controllerId)).canUsePro === true });
  cleanup.push(() => sceneJobs.close());
  const transfers = await createTransfers(dataDir,options.receiveDir);
  cleanup.push(() => transfers.close());
  const wakeSender = createWakeSender(options.wakeOnLan);
  const info = () => { tlsMaintenance?.observe(); return { id: config.id, name: config.displayName || platform.system.name, os: platform.system.os, version: options.licenseVersion || version, capabilities: ['scenes','audioDevices','micMute','clipboard','transfers','fileMesh','wake','wakeOnLan','switcher','licensing','licenseDeviceProof','sceneJobs','sceneDelegation','sceneHistory',...(runningApps.supported ? ['runningApps'] : [])], actions: platform.actions, publicKey, transport: {...transportPolicy,peerSecurityError:peerTransport.error,...(tlsIdentity?{identityPin:tlsIdentity.public.identityPin,certificateFingerprint:tlsIdentity.public.certificateFingerprint,validUntil:tlsIdentity.public.validUntil,...tlsMaintenance?.status()}:{})} }; };
  let discovery, discoveryError = '';
  function refreshDiscovery() {
    discovery?.close(); discovery=undefined;
    const bound=server.listening?server.address():null;
    // A local-only service must not advertise an endpoint that LAN clients cannot reach.
    if (options.discovery !== false && bound && typeof bound==='object' && !/^(?:127\.|::1$|::ffff:127\.)/.test(bound.address)) discovery=(options.discoveryFactory||createDiscovery)(info(),bound.port,error=>discoveryError=error);
  }
  async function rename(name) {
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 80) throw new Error('请填写 1–80 字的主机显示名称');
    config.displayName=name.trim(); await save(); refreshDiscovery(); return info();
  }
  const fileMesh = await createFileMesh({dataDir,config,saveConfig:save,info,transfers,peerTransport,discover:()=>discovery?.list()||[],fetcher:options.fileFetch,now:options.fileNow});
  cleanup.push(() => fileMesh.close());
  let closing = false, stopped;
  function shutdown() {
    if (!stopped) {
      closing = true; pairing.close(); discovery?.close();
      stopped = Promise.allSettled([...cleanup].reverse().map(stop => { try { return stop(); } catch (error) { return Promise.reject(error); } }))
        .then(async results => { const failure = results.find(result => result.status === 'rejected'); if (failure) throw failure.reason; await directoryLock.release(); });
    }
    return stopped;
  }
  async function revokeSceneOwner(id) {
    licenseProof.revoke(id);
    licenseSessions.revoke(id);
    const peerRevoked = scenePeer.revoke(id), jobsRevoked = sceneJobs.revoke(id);
    await peerRevoked; await jobsRevoked;
  }
  const publicApp = app => ({ id: app.id, name: app.name, path: app.target, kind: app.kind });
  function json(res, status, data) { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(JSON.stringify(data)); }
  async function body(req, limit = 32768) {
    const chunks = []; let length = 0;
    for await (const chunk of req) { length += chunk.length; if (length > limit) throw Object.assign(new Error('请求过大'), { status: 413 }); chunks.push(chunk); }
    try { return JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch { throw Object.assign(new Error('请求内容格式错误'), { status: 400 }); }
  }
  const handleRequest = async (req, res) => {
    tlsMaintenance?.observe();
    if (tlsMaintenance && !tlsMaintenance.status().certificateValid) return json(res,503,{error:'电脑安全证书不可用，请校准时间或重试更新；本次操作未执行'});
    try {
      if (closing) return json(res,503,{error:'控制端正在关闭，请稍后重新连接'});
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
      if (url.pathname === '/api/scene-peer' && req.method === 'POST') return json(res,200,await scenePeer.handle(await body(req)));
      if (url.pathname === '/api/info' && req.method === 'GET') {
        const challenge = url.searchParams.get('challenge');
        if (challenge && !/^[a-f0-9]{64}$/.test(challenge)) return json(res, 400, { error: '身份校验请求无效' });
        return json(res, 200, { ...info(), ...(challenge ? { proof: sign('sha256', Buffer.from('launchpad:' + config.id + ':' + challenge), { key: config.identityKey, dsaEncoding: 'ieee-p1363' }).toString('base64') } : {}) });
      }
      if (url.pathname === '/api/pair' && req.method === 'POST') {
        pairing.snapshot();
        const address = req.socket.remoteAddress;
        const record = attempts.get(address) || { count: 0, until: 0 };
        if (record.until > Date.now()) return json(res, 429, { error: '配对尝试过多，请 1 分钟后再试' });
        const input = await body(req);
        const { code } = pairing.snapshot();
        if (!equal(String(input.code || ''), code)) {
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
        const pairingActive = () => { if (!config.devices.includes(paired)) throw Object.assign(new Error('配对已撤销，请重新连接'),{status:401}); };
        const licenseView = async (proved = false) => {
          pairingActive();
          const status = await licenses.status(paired.controllerId), needsSession = status.credentialSchema === 2 || /^d_[a-f0-9]{64}$/.test(paired.controllerId || '');
          return { ...status, canUsePro: status.canUsePro && (!needsSession || proved), controllerId: paired.controllerId || null, deviceProofSupported: true,
            sessionProofSupported: true, deviceSessionRequired: needsSession, deviceSessionVerified: needsSession && proved };
        };
        if (url.pathname === '/api/wake-on-lan/interfaces' && req.method === 'GET') { const interfaces = await wakeSender.interfaces(); pairingActive(); return json(res, 200, { interfaces }); }
        if (url.pathname === '/api/wake-on-lan' && req.method === 'POST') { const input = await body(req, 2048); pairingActive(); return json(res, 200, await wakeSender.send(input)); }
        if (url.pathname === '/api/license' && req.method === 'GET') return json(res, 200, await licenseView());
        if (url.pathname === '/api/license/challenge' && req.method === 'POST') return json(res, 200, licenseProof.create(paired.id, await body(req)));
        if (url.pathname === '/api/license/session/challenge' && req.method === 'POST') { const input=await body(req);pairingActive();return json(res, 200, licenseSessions.challenge(paired.id, paired.controllerId, input)); }
        if (url.pathname === '/api/license/session' && req.method === 'POST') { const input=await body(req);pairingActive();return json(res, 200, licenseSessions.connect(paired.id, paired.controllerId, input)); }
        if (url.pathname === '/api/license/pro-request' && req.method === 'POST') {
          const input = await body(req, 220000), request = input?.request;
          pairingActive();
          if (!request || typeof request.body !== 'string' || Buffer.byteLength(request.body) > 100000 || !['GET','POST'].includes(request.method)) throw new Error('Pro 请求内容无效');
          let parsed; try { parsed = request.body === '' ? undefined : JSON.parse(request.body); } catch { throw new Error('Pro 请求正文无效'); }
          if (!proRoute(request.method, request.route, parsed)) throw new Error('此接口不接受 Pro 设备请求');
          try { licenseSessions.authorize(paired.id, paired.controllerId, request, input.proof); }
          catch (error) { return json(res, 200, { ok: false, code: error.code || 'PRO_PROOF_INVALID', error: operationError(error) }); }
          let value;
          if (request.route === '/api/license') { if (request.body !== '') throw new Error('授权查询不得携带正文'); value = await licenseView(true); }
          else if (request.route === '/api/scene-grants') value = await scenePeer.issue(paired.id, parsed);
          else if (request.route === '/api/scene-jobs') value = await sceneJobs.start(paired.id, parsed, paired.name);
          else value = await sceneJobs.control(paired.id, request.route.slice('/api/scene-jobs/'.length), parsed);
          return json(res, 200, { ok: true, value });
        }
        if (url.pathname === '/api/license' && req.method === 'POST') {
          const input = await body(req);
          if (typeof input.controllerId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(input.controllerId)) return json(res, 400, { error: '控制设备标识无效' });
          const requiresProof = typeof input.credential === 'string' && input.credential.startsWith('lp2.') || /^d_[a-f0-9]{64}$/.test(input.controllerId);
          if (requiresProof) licenseProof.consume(paired.id, input);
          if (paired.controllerId && paired.controllerId !== input.controllerId && !(requiresProof && !/^d_[a-f0-9]{64}$/.test(paired.controllerId))) return json(res, 403, { error: '此配对已绑定其他控制设备，请重新配对后恢复授权' });
          if (input.priorAccountRevocation !== undefined) {
            if (!requiresProof) return json(res, 400, { error: '账户迁移需要设备身份验证' });
            await licenses.activate(input.controllerId, input.priorAccountRevocation);
            licenseSessions.revokeDevice(input.controllerId);
          }
          const status = await licenses.activate(input.controllerId, input.credential);
          licenseSessions.revokeDevice(input.controllerId);
          paired.controllerId = input.controllerId; await save();
          return json(res, 200, await licenseView(requiresProof));
        }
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
        if (url.pathname === '/api/scene-jobs' && req.method === 'GET') return json(res,200,sceneJobs.list(paired.id));
        if (url.pathname === '/api/scene-jobs/archive' && req.method === 'POST') return json(res,200,await sceneJobs.archive(paired.id,await body(req)));
        if (url.pathname === '/api/scene-grants/archive' && req.method === 'POST') return json(res,200,await scenePeer.archive(paired.id,await body(req)));
        const sceneHistoryRoute = /^\/api\/scene-history(?:\/([a-f0-9]{32}))?$/.exec(url.pathname);
        if (sceneHistoryRoute && req.method === 'GET') {
          const kind = url.searchParams.get('kind') || 'tasks';
          if (!['tasks','delegations'].includes(kind)) throw new Error('历史类型无效');
          const service = kind === 'tasks' ? sceneJobs : scenePeer;
          return json(res,200,sceneHistoryRoute[1] ? await service.getArchive(paired.id,sceneHistoryRoute[1]) : await service.listArchives(paired.id,url.searchParams.get('before') || ''));
        }
        if (url.pathname === '/api/scene-jobs/cancel' && req.method === 'POST') return json(res,200,await sceneJobs.cancel(paired.id,await body(req)));
        if (url.pathname === '/api/scene-grants' && req.method === 'GET') return json(res,200,scenePeer.list(paired.id));
        if (url.pathname === '/api/scene-grants/summary' && req.method === 'GET') return json(res,200,scenePeer.summary(paired.id));
        if (url.pathname === '/api/scene-grants' && req.method === 'POST') { const input = await body(req,100000); if ((await licenseView()).deviceSessionRequired) return json(res,403,{error:'请通过设备签名会话提交 Pro 操作'}); return json(res,200,await scenePeer.issue(paired.id,input)); }
        const sceneGrantRoute = /^\/api\/scene-grants\/([a-f0-9]{32})$/.exec(url.pathname);
        if (sceneGrantRoute && req.method === 'DELETE') return json(res,200,await scenePeer.revoke(paired.id,sceneGrantRoute[1]));
        if (url.pathname === '/api/scene-jobs' && req.method === 'POST') { const input = await body(req,100000); if ((await licenseView()).deviceSessionRequired) return json(res,403,{error:'请通过设备签名会话提交 Pro 操作'}); return json(res,200,await sceneJobs.start(paired.id,input,paired.name)); }
        const sceneJobRoute = /^\/api\/scene-jobs\/([a-f0-9]{32})$/.exec(url.pathname);
        if (sceneJobRoute && req.method === 'GET') return json(res,200,sceneJobs.get(paired.id,sceneJobRoute[1]));
        if (sceneJobRoute && req.method === 'POST') { const input = await body(req); if (proRoute('POST',url.pathname,input) && (await licenseView()).deviceSessionRequired) return json(res,403,{error:'请通过设备签名会话提交 Pro 操作'}); return json(res,200,await sceneJobs.control(paired.id,sceneJobRoute[1],input)); }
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
          await revokeSceneOwner(revoked); await fileMesh.revoke(revoked); config.devices = config.devices.filter(d => d.id !== revoked); await save();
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
  };
  const server=tlsIdentity?https.createServer(tlsIdentity.options,handleRequest):http.createServer(handleRequest);
  if (tlsIdentity) {
    tlsMaintenance=createTlsMaintenance({initial:tlsIdentity,hostId:config.id,now:options.tlsNow,schedule:options.tlsClock?.schedule,cancel:options.tlsClock?.cancel,elapsed:options.tlsClock?.elapsed,
      load:({repairClock})=>createTlsIdentity({dataDir,hostId:config.id,identityKey:config.identityKey,now:options.tlsNow,repairClock}),
      install:settings=>{server.setSecureContext(settings);server.setTicketKeys(randomBytes(48));},
      changed:next=>{tlsIdentity=next;if(!closing)refreshDiscovery();}});
    cleanup.push(()=>tlsMaintenance.close());
    server.on('listening',()=>tlsMaintenance.start());
    server.on('connection',socket=>{tlsMaintenance.observe();if(!tlsMaintenance.status().certificateValid)socket.destroy();});
  }
  server.on('listening', refreshDiscovery);
  server.on('close', () => { void shutdown().catch(() => {}); });
  server.on('error', () => { if (!server.listening) void shutdown().catch(() => {}); });
  const closeServer = server.close.bind(server), listenServer = server.listen.bind(server);
  server.close = callback => { void tlsMaintenance?.close(); return closeServer(error => { shutdown().then(() => callback?.(error), failure => callback?.(failure)); }); };
  server.listen = (...args) => { if (closing) throw new Error('控制端已关闭，请重新创建服务'); return listenServer(...args); };
  return { server, get transport() { tlsMaintenance?.observe(); return {...transportPolicy,peerSecurityError:peerTransport.error,...(tlsIdentity?.public||{}),...tlsMaintenance?.status()}; }, async refreshTls(options={}) { await tlsMaintenance?.check({repairClock:options.repairClock===true}); return {...transportPolicy,...(tlsIdentity?.public||{}),...tlsMaintenance?.status()}; }, async close() { if (server.listening) await new Promise((resolve,reject) => server.close(error=>error?reject(error):resolve())); else await shutdown(); }, info, rename, transfers, fileMesh, sceneJobs, scenePeer, refreshDiscovery, get discoveryError() { return discoveryError; }, pairingSnapshot: () => pairing.snapshot(), get pairCode() { return pairing.snapshot().code; }, get pairExpiry() { return pairing.snapshot().expiresAt; }, listDevices() { return config.devices.map(({ tokenHash, ...device }) => device); }, async revokeDevice(id) { if(closing)throw new Error('控制端已关闭');await revokeSceneOwner(id); await fileMesh.revoke(id); config.devices = config.devices.filter(d => d.id !== id); await save(); }, renewPairing() { if(closing)throw new Error('控制端已关闭');return pairing.renew(); }, async revokeAll() { if(closing)throw new Error('控制端已关闭');await Promise.all(config.devices.map(device => revokeSceneOwner(device.id))); config.devices = []; await save(); }, dataDir };
  } catch (error) {
    await Promise.allSettled([...cleanup].reverse().map(stop => { try { return stop(); } catch (failure) { return Promise.reject(failure); } }));
    await directoryLock.release(); throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT || 43120);
  const agent = await createAgent({ transport:process.env.LAUNCHPAD_TRANSPORT, tlsRepairClock:process.env.LAUNCHPAD_TLS_REPAIR_CLOCK==='1', onPairingChanged: ({ code }) => console.log('配对码：' + code + '（10 分钟后自动刷新）') });
  agent.server.listen(port, process.env.LAUNCHPAD_HOST || '0.0.0.0', () => {
    console.log('\n启动台控制端 '+agent.info().version+' · ' + agent.info().name);
    for (const entries of Object.values(os.networkInterfaces())) for (const entry of entries || []) if (entry.family === 'IPv4' && !entry.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.)/.test(entry.address)) console.log('平板连接地址：' + agent.transport.scheme + '://' + entry.address + ':' + port);
    if(agent.transport.scheme==='http')console.log('旧版本机界面（未加密）：http://127.0.0.1:' + port);
    else console.log('安全连接请使用支持身份绑定的 Android / iOS 安装版；不要绕过浏览器证书警告。');
    if(agent.transport.scheme==='https'){console.log('电脑身份指纹：'+agent.transport.identityPin);console.log('安全配对信息：'+JSON.stringify({type:'launchpad-computer-trust',schema:1,id:agent.info().id,publicKey:agent.info().publicKey}));}
    console.log('临时配对码：' + agent.pairCode + '（10 分钟后自动刷新）');
    console.log('保持窗口运行。p：新配对码；r：撤销所有平板授权；Ctrl+C：停止。\n');
    if (process.stdin.isTTY) { process.stdin.setRawMode(true); process.stdin.resume(); process.stdin.on('data', chunk => { if (chunk.includes(3)) process.exit(); const key = chunk.toString().trim().toLowerCase(); if (key === 'p') { agent.renewPairing(); } if (key === 'r') agent.revokeAll().then(() => console.log('已撤销所有平板授权；需要重新配对。')); }); }
  });
  agent.server.on('error', error => { console.error('启动失败：' + error.message); process.exitCode = 1; });
}
