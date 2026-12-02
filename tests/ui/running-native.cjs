// Explicit macOS smoke test: electron tests/ui/running-native.cjs
// Its OS controls are restricted to the temporary fixture process it starts.
const { app, BrowserWindow, nativeTheme } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os'), assert = require('node:assert/strict');
const root = path.resolve(__dirname, '../..'), delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let child, agent, directory, win, outcome = 0;
app.whenReady().then(async () => {
  const timeout=setTimeout(()=>{console.error('Native page smoke timeout');child?.kill();win?.destroy();agent?.server.close();app.exit(1);},35000);timeout.unref();
  const { createAgent } = await import(path.join(root, 'agent/server.mjs'));
  const { createRunningPlatform } = await import(path.join(root, 'agent/running-platform.mjs'));
  const control = createRunningPlatform({ macHelper: path.join(root, 'work/running-apps-checks/mac-control') });
  child = spawn(path.join(root, 'work/running-apps-checks/TaskFixture.app/Contents/MacOS/TaskFixture'), [], { stdio: 'ignore' });
  let fixture;
  for (let i = 0; i < 30; i++) { fixture = (await control.listRunningApps()).find(item => item.pid === child.pid); if (fixture) break; await delay(100); }
  assert.ok(fixture); console.log('native UI: fixture ready');
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'launchpad-native-ui-'));
  const controls = [];
  const platform = { system: { name: 'Native test Mac', os: 'mac' }, actions: [], listInstalledApps: async () => [], getAudio: async () => ({ available: false }), getMetrics: async () => ({}),
    listRunningApps: async () => (await control.listRunningApps()).filter(item => item.pid === child.pid),
    controlRunningApp: async (target, action) => { assert.equal(target.pid, child.pid); controls.push(action); return control.controlRunningApp(target, action); } };
  agent = await createAgent({ platform, dataDir: directory, receiveDir: path.join(directory, 'received'), discovery: false, pairCode: '123456' });
  await new Promise(resolve => agent.server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + agent.server.address().port;console.log('native UI: server ready');
  nativeTheme.themeSource = 'dark';
  win = new BrowserWindow({ show: false, width: 1024, height: 900, webPreferences: { sandbox: true, partition: 'running-apps-test-' + Date.now() } });
  await win.loadURL(base);
  const evaluate = code => win.webContents.executeJavaScript(code);
  await evaluate("window.uiErrors=[];window.addEventListener('error',e=>uiErrors.push(e.message));");
  async function until(code) { for (let i = 0; i < 100; i++) { if (await evaluate(code)) return; await delay(100); } throw new Error('UI condition timed out: ' + code); }
  await evaluate(`document.querySelector('.lp-empty [data-open=device]').click();document.querySelector('.lp-address').value=${JSON.stringify(base)};document.querySelector('.lp-code').value='123456';document.querySelector('.lp-pairbody').requestSubmit();`);
  await until('!!document.querySelector(".lp-running-entry") && !document.querySelector(".lp-running-entry").disabled');
  await evaluate('document.querySelector(".lp-running-entry").click()');
  await until('document.querySelectorAll(".lp-task-card").length === 1');console.log('native UI: application listed');
  assert.equal(await evaluate('document.querySelector("#lp-dark").dataset.view'), 'running');
  assert.equal(await evaluate('!!document.querySelector(".lp-task-art img")'), true);
  await evaluate('document.querySelector("[data-layout=grid]").click()');
  await delay(150);
  assert.equal(await evaluate('document.documentElement.scrollWidth > innerWidth'), false);
  await fs.writeFile(path.join(root, 'work/running-apps-checks/native-page.png'), (await win.webContents.capturePage()).toPNG());
  win.setContentSize(390, 900); await delay(150);
  assert.equal(await evaluate('document.documentElement.scrollWidth > innerWidth'), false);
  await fs.writeFile(path.join(root, 'work/running-apps-checks/native-page-phone.png'), (await win.webContents.capturePage()).toPNG());
  await evaluate('document.querySelector(".lp-task-open").click()');
  await until('document.querySelector(".lp-toast-message").textContent.includes("已切换")');
  await evaluate('document.querySelector(".lp-task-close").click()');
  await until('document.querySelectorAll(".lp-task-card").length === 0 && !document.querySelector(".lp-running-empty").hidden');
  assert.deepEqual(controls, ['activate', 'quit']);
  assert.deepEqual(await evaluate('uiErrors'), []);
  console.log('PASS production page -> paired HTTP API -> real Mac fixture: list/icon, grid, desktop/phone layout, activate, normal quit, empty state.');
}).catch(error => { console.error(error); outcome = 1; }).finally(async () => {
  if(win&&!win.isDestroyed()){await fs.writeFile(path.join(root,'work/running-apps-checks/native-last.png'),(await win.webContents.capturePage()).toPNG()).catch(()=>{});win.destroy();}
  if (child && child.exitCode === null && child.signalCode === null) child.kill();
  if (agent?.server.listening) await new Promise(resolve => agent.server.close(resolve));
  if (directory) await fs.rm(directory, { recursive: true, force: true });
  app.exit(outcome);
});
