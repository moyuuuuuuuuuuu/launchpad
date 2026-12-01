const { app, BrowserWindow, Tray, Menu, nativeImage, ipcMain, shell, clipboard, dialog, systemPreferences, powerSaveBlocker, powerMonitor } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
let avBridge;
let window, tray, agent, quitting = false, serverError = '', launchError = '', lockAvailable = null;
const { createServicePower } = require('./service-power.cjs');
const servicePower = createServicePower(powerSaveBlocker);
const port = Number(process.env.LAUNCHPAD_PORT || 43120);
const resources = app.isPackaged ? process.resourcesPath : path.resolve(__dirname, '..');
async function macCameraReady() {
  if (process.platform !== 'darwin' || !app.isPackaged) return false;
  const { execFile } = require('node:child_process'); const { promisify } = require('node:util');
  const result = await promisify(execFile)('/usr/bin/codesign', ['-d', '--entitlements', ':-', path.resolve(process.resourcesPath, '../..')]);
  return /<key>com\.apple\.developer\.system-extension\.install<\/key>\s*<true\s*\/>/.test(result.stdout);
}
async function activateMacCamera() {
  if (!await macCameraReady()) throw new Error('当前构建不具备 Apple 系统扩展授权，需要 Developer ID 与相机扩展配置');
  return require(path.join(resources, 'agent/native/av/camera-activation.node')).activate();
}
const avInstaller = require('./av-install.cjs').createAVInstaller({ resources, openPath: filename => shell.openPath(filename), activateMacCamera, macCameraReady });
if (process.env.LAUNCHPAD_DESKTOP_DATA) app.setPath('userData', process.env.LAUNCHPAD_DESKTOP_DATA);
const settingsPath = () => path.join(app.getPath('userData'), 'desktop-settings.json');
let desktopSettings = { autoStart: false, keepAvailable: true };
async function settings() { try { desktopSettings = { ...desktopSettings, ...JSON.parse(await fs.readFile(settingsPath(), 'utf8')) }; } catch {} }
function addresses() {
  const result = [];
  for (const list of Object.values(os.networkInterfaces())) for (const entry of list || []) if (entry.family === 'IPv4' && !entry.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.)/.test(entry.address)) result.push('http://' + entry.address + ':' + port);
  return [...new Set(result)];
}
function trusted(event) { if (!window || event.sender !== window.webContents || !event.senderFrame?.url.startsWith('file://')) throw new Error('无效窗口请求'); }
function snapshot() {
  const login = loginSettings();
  const running = !!agent?.server.listening;
  return { keepAvailable:desktopSettings.keepAvailable !== false, keepingAwake:servicePower.active, version: app.getVersion(), running, error: serverError || launchError, discoveryError: agent?.discoveryError || '', lockAvailable, addresses: addresses(), port, pairCode: running ? agent.pairCode : '', pairExpiry: running ? agent.pairExpiry : 0, name:agent?.info().name || os.hostname(), os: process.platform, autoStart: login.openAtLogin, packaged: app.isPackaged, devices: agent?.listDevices() || [], accessibility: process.platform === 'darwin' ? systemPreferences.isTrustedAccessibilityClient(false) : true };
}
async function startServer() {
  if (agent?.server.listening) return;
  try {
    const { createAgent } = await import(pathToFileURL(path.join(resources, 'agent/server.mjs')).href);
    avBridge ||= require('./av-host.cjs').createDesktopAVBridge({BrowserWindow,ipcMain,resources,installer:avInstaller});
    agent = await createAgent({avBridge});
    await new Promise((resolve, reject) => { agent.server.once('error', reject); agent.server.listen(port, process.env.LAUNCHPAD_HOST || '0.0.0.0', resolve); });
    serverError = '';
    servicePower.update(process.platform === 'darwin' && desktopSettings.keepAvailable !== false);
    agent.server.once('close', () => servicePower.update(false));
    const { getLockSupport } = await import(pathToFileURL(path.join(resources, 'agent/platform.mjs')).href);
    lockAvailable = await getLockSupport().catch(() => false);
  } catch (error) { serverError = error.code === 'EADDRINUSE' ? `端口 ${port} 已被占用。请退出旧版命令行控制端，再点击重试。` : error.message; }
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
    { label: '开机启动', type: 'checkbox', checked: loginSettings().openAtLogin, click: async item => { try { await setAutoStart(item.checked); } catch (error) { dialog.showErrorBox('自启动设置失败', error.message); } } },
    { type: 'separator' }, { label: '退出控制端', click: () => { quitting = true; app.quit(); } }
  ]));
}
async function setAutoStart(enabled) {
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
    for (const event of ['resume','unlock-screen']) powerMonitor.on(event, () => { agent?.refreshDiscovery(); setTimeout(() => agent?.refreshDiscovery(), 3000).unref(); });
    const filename = process.platform === 'darwin' ? 'trayTemplate.png' : 'tray.png';
    const image = nativeImage.createFromPath(path.join(__dirname, filename)); if (process.platform === 'darwin') image.setTemplateImage(true);
    tray = new Tray(image); tray.setToolTip('启动台控制端'); tray.on('click', show); updateTray();
  });
  app.on('window-all-closed', () => {});
  app.on('before-quit', () => { void agent?.av.close(); void avBridge?.closeAll(); quitting = true; servicePower.update(false); agent?.server.close(); });
}
ipcMain.handle('desktop:state', event => { trusted(event); return snapshot(); });
ipcMain.handle('desktop:avState', async event => { trusted(event); return {capabilities:await agent?.av.capabilities(),sessions:agent?.av.list()||[]}; });
ipcMain.handle('desktop:disconnectAV', async(event,id)=>{trusted(event);if(typeof id!=='string'||!/^\w{24}$/.test(id))throw new Error('无效音视频会话');await agent?.av.disconnect(id);return {ok:true};});
ipcMain.handle('desktop:installAudioDriver', async event => {
  trusted(event); return avInstaller.install('microphone');
});
ipcMain.handle('desktop:activateCamera', async event => {
  trusted(event); return avInstaller.install('camera');
});
ipcMain.handle('desktop:renew', event => { trusted(event); agent?.renewPairing(); return snapshot(); });
ipcMain.handle('desktop:retry', async event => { trusted(event); await startServer(); updateTray(); return snapshot(); });
ipcMain.handle('desktop:revoke', async (event, id) => { trusted(event); await agent?.revokeDevice(String(id)); return snapshot(); });
ipcMain.handle('desktop:autoStart', async (event, value) => { trusted(event); return setAutoStart(!!value); });
ipcMain.handle('desktop:copy', (event, text) => { trusted(event); if (typeof text !== 'string' || text.length > 1024) return; clipboard.writeText(text); });
ipcMain.handle('desktop:permissions', event => { trusted(event); if (process.platform === 'darwin') shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'); });
ipcMain.handle('desktop:test', async (event, action) => { trusted(event); if (!['desktop', 'screenshot', 'lock'].includes(action)) throw new Error('不支持的测试'); const { performAction } = await import(pathToFileURL(path.join(resources, 'agent/platform.mjs')).href); const { operationError } = await import(pathToFileURL(path.join(resources, 'agent/errors.mjs')).href); try { await performAction(action); } catch (error) { throw new Error(operationError(error)); } return { ok: true }; });

ipcMain.handle('desktop:keepAvailable', async (event, value) => { trusted(event); desktopSettings.keepAvailable = !!value; await fs.mkdir(path.dirname(settingsPath()), {recursive:true}); await fs.writeFile(settingsPath(), JSON.stringify(desktopSettings)); servicePower.update(process.platform === 'darwin' && !!value && !!agent?.server.listening); return snapshot(); });

ipcMain.handle('desktop:rename', async (event,name) => { trusted(event); if (!agent) throw new Error('请先启动控制服务'); await agent.rename(name); return snapshot(); });

ipcMain.handle('desktop:shareFiles', async event => {
  trusted(event); if(!agent)throw new Error('请先启动服务');
  const selected = await dialog.showOpenDialog(window, {title:'发送文件给已配对平板',properties:['openFile','multiSelections'],message:'每个文件最多 20 MB，选择后已配对平板可在“文件传输”中下载。待发送副本保留 24 小时。'});
  if(selected.canceled)return {cancelled:true};
  return {files:await agent.transfers.share(selected.filePaths)};
});
ipcMain.handle('desktop:openReceived', async event => {
  trusted(event);if(!agent)throw new Error('请先启动服务');
  await fs.mkdir(agent.transfers.receiveDir,{recursive:true});const error=await shell.openPath(agent.transfers.receiveDir);if(error)throw new Error(error);
});
