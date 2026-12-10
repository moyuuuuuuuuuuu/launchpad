const { app, BrowserWindow, Tray, Menu, nativeImage, ipcMain, shell, clipboard, dialog, systemPreferences, powerSaveBlocker, powerMonitor } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
let window, tray, agent, quitting = false, serverError = '', launchError = '', lockAvailable = null;
const { createServicePower } = require('./service-power.cjs');
const servicePower = createServicePower(powerSaveBlocker);
let port = Number(process.env.LAUNCHPAD_PORT || 43120);
const resources = app.isPackaged ? process.resourcesPath : path.resolve(__dirname, '..');
if (process.env.LAUNCHPAD_DESKTOP_DATA) app.setPath('userData', process.env.LAUNCHPAD_DESKTOP_DATA);
const settingsPath = () => path.join(app.getPath('userData'), 'desktop-settings.json');
let desktopSettings = { autoStart: false, keepAvailable: true };
const windowsBackground = require('./windows-service.cjs');
let windowsConnection, windowsLease, quitCleanup = false;
async function attachWindowsService() {
  if (process.platform !== 'win32') return;
  windowsConnection = await windowsBackground.readConnection(resources);
  if (!windowsConnection?.enabled) return;
  if (process.env.LAUNCHPAD_PORT && Number(process.env.LAUNCHPAD_PORT) !== windowsConnection.port) throw new Error('当前端口与 Windows 后台服务配置不同，请恢复安装时的端口后重试');
  port = windowsConnection.port;
  if (agent && path.resolve(agent.dataDir).toLowerCase() !== path.resolve(windowsConnection.dataDir).toLowerCase()) throw new Error('后台服务属于另一份电脑配置，原配对数据已保留');
  if (!windowsLease) windowsLease = await windowsBackground.createLease({ connection: windowsConnection, resources,
    onBusy: async () => { await agent?.close(); serverError = '另一个 Windows 桌面会话正在使用控制端'; } });
  await windowsLease.acquire();
}
async function settings() { try { desktopSettings = { ...desktopSettings, ...JSON.parse(await fs.readFile(settingsPath(), 'utf8')) }; } catch {} }
function addresses() {
  if(!agent?.server.listening)return [];
  const result = [];
  for (const list of Object.values(os.networkInterfaces())) for (const entry of list || []) if (entry.family === 'IPv4' && !entry.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.)/.test(entry.address)) result.push((agent?.transport.scheme || 'http')+'://' + entry.address + ':' + port);
  return [...new Set(result)];
}
function trusted(event) { if (!window || event.sender !== window.webContents || !event.senderFrame?.url.startsWith('file://')) throw new Error('无效窗口请求'); }
function snapshot() {
  const login = loginSettings();
  const running = !!agent?.server.listening;
  const pairing = running ? agent.pairingSnapshot() : { code:'', expiresAt:0 };
  const info=running?agent.info():null, computerTrust=info?.transport.scheme==='https'?{type:'launchpad-computer-trust',schema:1,id:info.id,publicKey:info.publicKey}:null;
  return { windowsService: process.platform === 'win32' ? { enabled: windowsConnection?.enabled === true, ...windowsLease?.state() } : null, computerTrust, transport:info?.transport || null, keepAvailable:desktopSettings.keepAvailable !== false, keepingAwake:servicePower.active, version: app.getVersion(), running, error: serverError || launchError || info?.transport.renewalError || info?.transport.peerSecurityError || '', discoveryError: agent?.discoveryError || '', lockAvailable, addresses: addresses(), port, pairCode: pairing.code, pairExpiry: pairing.expiresAt, name:agent?.info().name || os.hostname(), os: process.platform, autoStart: login.openAtLogin, packaged: app.isPackaged, devices: agent?.listDevices() || [], fileTargets:agent?.fileMesh.targets()||[], fileJobs:agent?.fileMesh.list()||[], accessibility: process.platform === 'darwin' ? systemPreferences.isTrustedAccessibilityClient(false) : true };
}
async function startServer({repairClock=false}={}) {
  if (agent?.server.listening) return;
  try {
    await attachWindowsService();
    const { createAgent } = await import(pathToFileURL(path.join(resources, 'agent/server.mjs')).href);
    agent = await createAgent({version:app.getVersion(),dataDir:windowsConnection?.enabled?windowsConnection.dataDir:undefined,transport:process.env.LAUNCHPAD_TRANSPORT,tlsRepairClock:repairClock===true});
    await new Promise((resolve, reject) => { agent.server.once('error', reject); agent.server.listen(port, process.env.LAUNCHPAD_HOST || '0.0.0.0', resolve); });
    serverError = '';
    servicePower.update(process.platform === 'darwin' && desktopSettings.keepAvailable !== false);
    agent.server.once('close', () => servicePower.update(false));
    const { getLockSupport } = await import(pathToFileURL(path.join(resources, 'agent/platform.mjs')).href);
    lockAvailable = await getLockSupport().catch(() => false);
  } catch (error) { await agent?.close().catch(()=>{}); await windowsLease?.release(); windowsLease = null; serverError = error.code === 'EADDRINUSE' ? `端口 ${port} 已被占用。请退出旧版命令行控制端，再点击重试。` : error.message; }
}
function show() { if (!window) makeWindow(); window.show(); window.focus(); }
function makeWindow() {
  window = new BrowserWindow({ width: 1000, height: 900, minWidth: 620, minHeight: 680, show: false, title: '启动台控制端', backgroundColor: '#101013', autoHideMenuBar: true, webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true } });
  window.loadFile(path.join(__dirname, 'panel.html'));
  window.once('ready-to-show', () => { if (!process.argv.includes('--hidden') && !loginSettings().wasOpenedAtLogin) window.show(); });
  window.on('close', event => { if (!quitting) { event.preventDefault(); window.hide(); } });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
}
function loginSettings() { return app.getLoginItemSettings(process.platform === 'win32' ? { path: process.execPath, args: ['--hidden'] } : {}); }
function updateTray() {
  tray?.setContextMenu(Menu.buildFromTemplate([
    { label: '打开启动台控制端', click: show },
    { label: agent?.server.listening ? '控制服务正在运行' : '控制服务未启动', enabled: false },
    { label: '登录后自动启动', type: 'checkbox', checked: loginSettings().openAtLogin, click: async item => { try { await setAutoStart(item.checked); } catch (error) { dialog.showErrorBox('自启动设置失败', error.message); } } },
    { type: 'separator' }, { label: windowsConnection?.enabled ? '退出桌面端（保留后台在线）' : '退出控制端', click: () => { quitting = true; app.quit(); } }
  ]));
}
async function setAutoStart(enabled) {
  if (!enabled && windowsConnection?.enabled) throw new Error('请先停用登录前后台服务，再关闭登录后自动启动');
  if (!app.isPackaged && !process.env.LAUNCHPAD_ALLOW_DEV_AUTOSTART) throw new Error('请在打包后的软件中设置开机启动');
  app.setLoginItemSettings({ openAtLogin: !!enabled, path: process.execPath, args: ['--hidden'] });
  desktopSettings.autoStart = !!enabled;
  await fs.mkdir(path.dirname(settingsPath()), { recursive: true }); await fs.writeFile(settingsPath(), JSON.stringify(desktopSettings)); updateTray();
  return snapshot();
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', show); app.on('activate', show);
  app.whenReady().then(async () => {
    await settings(); await startServer(); makeWindow();
    for (const event of ['resume','unlock-screen']) powerMonitor.on(event, () => { void agent?.refreshTls().catch(()=>{}).finally(()=>agent?.refreshDiscovery()); setTimeout(() => agent?.refreshDiscovery(), 3000).unref(); });
    const filename = process.platform === 'darwin' ? 'trayTemplate.png' : 'tray.png';
    const image = nativeImage.createFromPath(path.join(__dirname, filename)); if (process.platform === 'darwin') image.setTemplateImage(true);
    tray = new Tray(image); tray.setToolTip('启动台控制端'); tray.on('click', show); updateTray();
  });
  app.on('window-all-closed', () => {});
  app.on('before-quit', event => {
    quitting = true; servicePower.update(false);
    if (!windowsLease || quitCleanup === true) { agent?.server.close(); return; }
    event.preventDefault();
    if (quitCleanup === 'pending') return;
    quitCleanup = 'pending';
    void (async () => { await agent?.close(); await windowsLease.release(); quitCleanup = true; app.quit(); })().catch(error => { quitCleanup = false; quitting = false; serverError = error.message; dialog.showErrorBox('退出未完成', error.message); });
  });
}
ipcMain.handle('desktop:state', async event => { trusted(event); await agent?.fileMesh.refreshTargets(); return snapshot(); });
ipcMain.handle('desktop:renew', event => { trusted(event); agent?.renewPairing(); return snapshot(); });
ipcMain.handle('desktop:retry', async event => { trusted(event); if(agent?.server.listening){if(windowsConnection?.enabled)await attachWindowsService();await agent.refreshTls({repairClock:true}).catch(()=>{});}else await startServer({repairClock:true}); updateTray(); return snapshot(); });
ipcMain.handle('desktop:revoke', async (event, id) => { trusted(event); await agent?.revokeDevice(String(id)); return snapshot(); });
ipcMain.handle('desktop:autoStart', async (event, value) => { trusted(event); return setAutoStart(!!value); });
ipcMain.handle('desktop:windowsService', async (event, enabled) => {
  trusted(event);
  if (process.platform !== 'win32' || !app.isPackaged) throw new Error('请在新版 Windows 安装版中设置后台服务');
  if (!agent?.server.listening) throw new Error('请先启动连接服务，再设置 Windows 后台服务');
  windowsConnection = await windowsBackground.configure({ enabled: !!enabled, resources, executable: process.execPath, dataDir: agent.dataDir, port });
  if (enabled) { await setAutoStart(true); await attachWindowsService(); }
  else { windowsLease?.dispose(); windowsLease = null; }
  updateTray(); return snapshot();
});
ipcMain.handle('desktop:copy', (event, text) => { trusted(event); if (typeof text !== 'string' || text.length > 1024) return; clipboard.writeText(text); });
ipcMain.handle('desktop:permissions', event => { trusted(event); if (process.platform === 'darwin') shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'); });
ipcMain.handle('desktop:test', async (event, action) => { trusted(event); if (!['desktop', 'screenshot', 'lock'].includes(action)) throw new Error('不支持的测试'); const { performAction } = await import(pathToFileURL(path.join(resources, 'agent/platform.mjs')).href); const { operationError } = await import(pathToFileURL(path.join(resources, 'agent/errors.mjs')).href); try { await performAction(action); } catch (error) { throw new Error(operationError(error)); } return { ok: true }; });

ipcMain.handle('desktop:keepAvailable', async (event, value) => { trusted(event); desktopSettings.keepAvailable = !!value; await fs.mkdir(path.dirname(settingsPath()), {recursive:true}); await fs.writeFile(settingsPath(), JSON.stringify(desktopSettings)); servicePower.update(process.platform === 'darwin' && !!value && !!agent?.server.listening); return snapshot(); });

ipcMain.handle('desktop:rename', async (event,name) => { trusted(event); if (!agent) throw new Error('请先启动控制服务'); await agent.rename(name); return snapshot(); });

ipcMain.handle('desktop:shareFiles', async(event,remaining=10) => {
  trusted(event); if(!agent)throw new Error('请先启动服务');
  const selected = await dialog.showOpenDialog(window, {title:'选择要发送的文件',properties:['openFile','multiSelections'],message:'单文件支持至 8 GB。下一步选择一个或多个已绑定设备，发送副本保留 24 小时。'});
  if(selected.canceled)return {cancelled:true};
  if(!Number.isInteger(remaining)||remaining<1||remaining>10||selected.filePaths.length>remaining)throw new Error('本次最多还能选择 '+Math.max(0,Number(remaining)||0)+' 个文件');
  return {files:await agent.transfers.share(selected.filePaths)};
});
ipcMain.handle('desktop:openReceived', async event => {
  trusted(event);if(!agent)throw new Error('请先启动服务');
  await fs.mkdir(agent.transfers.receiveDir,{recursive:true});const error=await shell.openPath(agent.transfers.receiveDir);if(error)throw new Error(error);
});

ipcMain.handle('desktop:sendFiles',async(event,fileIds,targetIds,requestId)=>{trusted(event);if(!agent)throw new Error('请先启动服务');return agent.fileMesh.send(fileIds,targetIds,undefined,requestId);});
ipcMain.handle('desktop:fileJob',async(event,id,action)=>{trusted(event);if(!agent||!['cancel','retry'].includes(action))throw new Error('操作无效');return agent.fileMesh.update(id,action);});

ipcMain.handle('desktop:shareDropped',async(event,paths)=>{trusted(event);if(!agent)throw new Error('请先启动服务');if(!Array.isArray(paths)||paths.length>10||paths.some(p=>typeof p!=='string'||!path.isAbsolute(p)))throw new Error('请拖入 1–10 个普通文件');return {files:await agent.transfers.share(paths)};});

ipcMain.handle('desktop:discardPrepared',async(event,id)=>{trusted(event);if(!agent||typeof id!=='string'||!/^[a-f0-9]{24}$/.test(id))throw new Error('文件编号无效');if(agent.fileMesh.fileInUse(id))return {kept:true};return agent.transfers.remove('desktop',id);});
