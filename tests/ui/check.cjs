const { JSDOM, VirtualConsole } = require("jsdom");
const fs = require("fs"),
  assert = require("node:assert/strict");
const base = require("node:path").resolve(__dirname, "../../web") + "/";
const html = fs
  .readFileSync(base + "index.html", "utf8")
  .replace(/<script[^>]*>[\s\S]*?<\/script>/g, "")
  .replace(/<link[^>]*>/g, "");
const errors = [],
  calls = [];
const virtual = new VirtualConsole();
virtual.on("jsdomError", (e) => errors.push(e.message));
const dom = new JSDOM(html, {
  url: "http://localhost:43120",
  runScripts: "outside-only",
  pretendToBeVisual: true,
  virtualConsole: virtual,
});
const w = dom.window;
let desktopAvailable = !process.argv.includes('--prelogin');
let clockTick;
const realInterval = w.setInterval.bind(w);
w.setInterval = (fn, ms) => { if (ms === 1000) clockTick = fn; return realInterval(fn, ms); };
w.CSS = { escape: (s) => s };
const themeMedia = { matches: false, addEventListener(_, listener) { this.changed = listener; } };
const phoneMedia = { matches: false, listeners: [], addEventListener(_, listener) { this.listeners.push(listener); }, changed() { this.listeners.forEach(listener => listener()); } };
w.matchMedia = (query) => query.includes('prefers-color-scheme') ? themeMedia : query.includes('max-width: 700px') ? phoneMedia : ({ matches: false, addEventListener() {} });
w.structuredClone = structuredClone;
w.scrollTo = () => {};
w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
w.HTMLDialogElement.prototype.close=function(){this.open=false;};
w.createAtmosphere = () => ({ invalidate() {} });
w.HTMLMediaElement.prototype.pause = () => {};
w.HTMLMediaElement.prototype.play = () => Promise.resolve();
w.URL.createObjectURL = () => "";
w.URL.revokeObjectURL = () => {};
w.LaunchpadMedia = { get: async () => null };
const hosts = [
  {
    id: "host-mac",
    name: "Mac",
    os: "mac",
    address: "http://127.0.0.1:43120",
    token: "abc",
    apps: [
      { id: "a", name: "A" },
      { id: "b", name: "B" },
    ],
  },
  {
    id: "host-win",
    name: "Win",
    os: "windows",
    address: "http://127.0.0.2:43120",
    token: "def",
    apps: [],
  },
];
w.localStorage.setItem(
  "launchpad-state",
  JSON.stringify({ devices: hosts, selected: 0, idle: 0, autoDiscover: false, background: 'dust', surface: 'glass' }),
);
w.fetch = async (url, opts = {}) => {
  calls.push({ url, opts });
  const route = new URL(url).pathname;
  let data = { ok: true };
  if (route === "/api/status")
    data = {
      id: url.includes("127.0.0.2") ? "host-win" : "host-mac",
      name: "Mac",
      version: "0.4.0",
      actions: ['lock', 'shutdown'],
      audio: { available: true, volume: 30 },
      metrics: {},
      ...(desktopAvailable ? {} : { desktopSession: { available: false, reason: 'login-required' } }),
    };
  if (route === "/api/apps")
    data = {
      apps: [
        { id: "a", name: "A" },
        { id: "b", name: "B" },
        { id: "c", name: "C" },
        { id: "d", name: "D" },
      ],
    };
  if (route === "/api/audio-devices")
    data = {
      outputs: [{ id: "out", name: "Headphones", selected: true }],
      inputs: [{ id: "in", name: "Mic", selected: true }],
      microphone: { available: true, muted: false },
    };
  return { ok: true, json: async () => data };
};
const nativeMode = process.argv.includes('--native') || process.argv.includes('--ios');
const nativePolicies = [];
const saverPowerEvents = [];
let fileHub;
let fileHubRequestGate;
if (nativeMode) w.LaunchpadNative = {
  loadState: () => w.localStorage.getItem('launchpad-state'),
  saveState: value => w.localStorage.setItem('launchpad-state', value),
  setTheme() {},
  screenPolicy: (awake, direction, dim) => nativePolicies.push({awake, direction, dim}),
  request: async (id, method, url, token, body) => {
    try {
      const response = await w.fetch(url, {method, body});
      w.NativeTransport.resolve(id, await response.json());
    } catch (error) {
      w.NativeTransport.resolve(id, null, error.message);
    }
  },
};

if (process.argv.includes('--ios')) {
  const adapter = w.LaunchpadNative;
  w.__launchpadInitialState = adapter.loadState();
  w.__launchpadDeviceName = 'iPad 启动台';
  w.webkit = {messageHandlers:{launchpad:{postMessage: data => {
    if (data.op === 'request') return adapter.request(data.id,data.method,data.address,data.token,data.body);
    if (data.op === 'save') return adapter.saveState(data.value);
    if (data.op === 'saveConfirmed') { adapter.saveState(data.value); return queueMicrotask(()=>w.IOSLocal.resolve(data.id,{ok:true})); }
    if (data.op === 'screen') return adapter.screenPolicy(data.awake,data.direction,data.dim);
    if (data.op === 'shelf') return queueMicrotask(()=>w.NativeTransport.resolve(data.id, data.operation==='list'?{files:[]}:{ok:true}));
    if (data.op === 'verify') return queueMicrotask(()=>w.IOSLocal.resolve(data.id,{valid:false}));
    if (data.op === 'licenseAccount') return queueMicrotask(()=>w.IOSLocal.resolve(data.id,{schema:1,configured:false,serviceOrigin:null,version:'0.4.6-beta.1',publicKeys:{}}));
    if (data.op === 'discover') return queueMicrotask(()=>w.NativeTransport.resolve(data.id,{computers:[]}));
  }}}};
  w.eval(fs.readFileSync(base + '../ios/IOSBridge.js','utf8'));
  assert.equal(w.LaunchpadNative.platform,'ios');
  assert.equal(w.LaunchpadNative.deviceName,'iPad 启动台');
}
for (const file of [
  "preferences.js",
  "power-policy.js",
  "connection.js",
  "secure-connection.js",
  "volume-sync.js",
  "scene-runner.js",
  "transfer-core.js",
  "transfer-shelf.js",
  "file-hub.js",
  "file-ui.js",
  "features.js",
  "running-apps.js",
  "template-core.js",
  "templates.js",
  "workspace-core.js",
  "workspaces.js",
  "license-core.js",
  "license-transport.js",
  "licensing.js",
  "account-client.js",
  "native-export.js",
  "account-ui.js",
  "release-core.js",
  "release-client.js",
  "release-ui.js",
  "scene-jobs.js",
  "mobile-layout.js",
  "system-sort.js",
  "wake-on-lan.js",
  "wake-ui.js",
  "app.js",
]) {
  w.eval(fs.readFileSync(base + file, "utf8"));
  if (file === 'file-hub.js') {
    const createHub = w.createLaunchpadFileHub;
    w.createLaunchpadFileHub = context => (fileHub = createHub({ ...context, api: async (...args) => {
      if (fileHubRequestGate) await fileHubRequestGate;
      return context.api(...args);
    } }));
  }
  if (file === 'power-policy.js') {
    const createPower = w.createLaunchpadPowerPolicy;
    w.createLaunchpadPowerPolicy = (...args) => {
      const power = createPower(...args), setSaver = power.setScreensaver;
      power.setScreensaver = active => { saverPowerEvents.push(active); setSaver(active); };
      return power;
    };
  }
}
const $ = (s) => w.document.querySelector(s),
  all = (s) => [...w.document.querySelectorAll(s)],
  clickText = (s, t) => {
    const n = all(s).find((n) => n.textContent.includes(t));
    assert.ok(n, "missing " + t);
    n.click();
    return n;
  };
const wait = () => new Promise((r) => setImmediate(r));
(async () => {
  await wait();
  if (process.argv.includes('--prelogin')) {
    assert.match($('.lp-statusline').textContent,/已开机.*桌面就绪/);
    assert.equal($('.lp-apps .lp-pad').getAttribute('aria-disabled'),'true');
    $('.lp-apps .lp-pad').click(); await wait();
    assert.equal(calls.filter(call=>new URL(call.url).pathname==='/api/launch').length,0);
    desktopAvailable=true;w.launchpadSuspend();w.launchpadResume();await new Promise(resolve=>setTimeout(resolve,20));
    assert.match($('.lp-statusline').textContent,/已连接/);
    assert.equal($('.lp-apps .lp-pad').getAttribute('aria-disabled'),'false');
    dom.window.close();console.log('Pre-login UI passed: online presence, desktop actions gated, login restores normal controls.');return;
  }
  assert.ok($(".sf-home"));
  assert.equal($('#lp-dark').dataset.mobileLayout, 'true');
  const operationOrder=()=>all('.sf-tools>.lp-system-slot').map(slot=>slot.dataset.systemId);
  const beforeSystemOrder=operationOrder(),beforeSystemActions=calls.filter(c=>new URL(c.url).pathname==='/api/action').length;
  const lockButton=$('.lp-system-slot[data-system-id="lock"] button');
  lockButton.dispatchEvent(new w.KeyboardEvent('keydown',{altKey:true,key:'ArrowRight',bubbles:true}));
  assert.notDeepEqual(operationOrder(),beforeSystemOrder);
  await wait(); // iOS acknowledges native storage before exposing a saved snapshot.
  const savedSystemOrder=JSON.parse(w.localStorage.getItem('launchpad-state'));
  assert.deepEqual(savedSystemOrder.systemActionOrder,operationOrder());
  assert.deepEqual(savedSystemOrder.workspaceState.items.find(item=>item.id===savedSystemOrder.workspaceState.activeId).configuration.systemActionOrder,operationOrder());
  lockButton.dispatchEvent(new w.KeyboardEvent('keydown',{altKey:true,key:'ArrowLeft',bubbles:true}));
  assert.deepEqual(operationOrder(),beforeSystemOrder);
  assert.equal(calls.filter(c=>new URL(c.url).pathname==='/api/action').length,beforeSystemActions);

  const beforeNavigation=calls.filter(c=>new URL(c.url).pathname==='/api/action').length;
  $('.lp-mobile-nav button:nth-child(2)').click();
  assert.equal($('#lp-dark').dataset.view,'scenes');
  assert.equal($('.lp-scene-navigation select').options.length,1);
  $('.lp-mobile-nav button:nth-child(1)').click();
  assert.equal($('#lp-dark').dataset.view,'home');
  assert.equal(calls.filter(c=>new URL(c.url).pathname==='/api/action').length,beforeNavigation,'navigation does not perform remote actions');
  $('.lp-mobile-more').click();
  assert.equal($('.lp-mobile-more-dialog').open,true);
  w.launchpadBack();assert.equal($('.lp-mobile-more-dialog').open,false);
  $('.lp-mobile-app-manage').click();
  assert.equal($('.lp-managebody').hidden,false);
  assert.equal(all('.lp-managelist .lp-managerow').length,2);
  assert(all('.lp-managelist .lp-managerow').every(row=>row.textContent.includes('移除')));
  $('.lp-close').click();
  assert.equal($('#lp-dark').dataset.background, 'meteor', 'legacy backgrounds migrate to the Figma presets');
  assert.equal($('#lp-dark').dataset.surface, 'frosted', 'legacy materials migrate without dropping other preferences');
  const shutdownRequests = () => calls.filter(c => new URL(c.url).pathname === '/api/action' && JSON.parse(c.opts.body).action === 'shutdown');
  $('[aria-label="关机"]').click();
  assert.equal($('.sf-overlay').hidden, false);
  assert.match($('#sf-title').textContent, /Mac/);
  assert.equal(shutdownRequests().length, 0, 'opening shutdown confirmation cannot execute the operation');
  all('.sf-shutdown-actions button').find(b => b.textContent === '取消').click();
  assert.equal(shutdownRequests().length, 0, 'cancelling shutdown cannot execute the operation');
  $('[aria-label="关机"]').click();
  $('.sf-shutdown-confirm').click();
  assert.equal($('.sf-overlay').hidden, true, 'once confirmed, the prompt closes instead of offering a misleading cancellation of an already sent request');
  $('.sf-shutdown-confirm').click();
  await wait(); await wait();
  assert.equal(shutdownRequests().length, 1, 'repeated confirmation cannot send duplicate shutdown requests');
  assert.deepEqual(JSON.parse(shutdownRequests()[0].opts.body), {action:'shutdown',value:true});
  assert.equal(new URL(shutdownRequests()[0].url).hostname, '127.0.0.1');
  assert.equal($('.sf-overlay').hidden, true);
  assert.equal(all(".lp-app-shell").length, 2);
  $('[data-open="app"]').click();
  await wait();
  assert.notEqual(w.document.activeElement.tagName, "INPUT");
  const choices = all(".lp-appoption");
  assert.equal(choices.filter((c) => c.disabled).length, 2);
  choices[2].click();
  choices[3].click();
  assert.match($(".lp-appsubmit").textContent, /2/);
  $(".lp-appbody").dispatchEvent(new w.Event("submit", { cancelable: true }));
  await wait();
  assert.equal(all(".lp-app-shell").length, 4);
  assert.equal($(".lp-sort-apps"), null, 'sorting needs no separate mode');
  const tile = $(".lp-app-shell .lp-pad");
  tile.dispatchEvent(
    new w.KeyboardEvent("keydown", { key: "ArrowRight", altKey: true, bubbles: true }),
  );
  assert.equal($(".lp-app-shell").dataset.appId, "b");
  const launchCount = () => calls.filter(c => new URL(c.url).pathname === '/api/launch').length;
  for (const name of ['previous', 'playPause', 'next']) {
    const button = $(`[data-media-action="${name}"]`);
    assert.equal(button.disabled, false);
    button.click(); await wait();
    const request = calls.filter(c => new URL(c.url).pathname === '/api/action').at(-1);
    assert.equal(JSON.parse(request.opts.body).action, name, 'media keys send the matching system action');
    assert.equal(new URL(request.url).hostname, '127.0.0.1', 'media keys control the selected computer');
  }
  const appOrder = () => all('.lp-app-shell').map(n => n.dataset.appId);
  const pointer = (target, type, x, y, touch = false) => {
    const event = new w.MouseEvent(type, {bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0});
    Object.defineProperties(event, {pointerId: {value: 1}, pointerType: {value: touch ? 'touch' : 'mouse'}});
    target.dispatchEvent(event);
  };
  const originalFetch = w.fetch;
  const switchCommands = [];
  let releasePing;
  w.fetch = async (url,opts={}) => {
    if(new URL(url).pathname !== '/api/switcher') return originalFetch(url,opts);
    const request=JSON.parse(opts.body);switchCommands.push(request.command);
    if(request.command==='ping') await new Promise(resolve=>{releasePing=resolve;});
    return {ok:true,json:async()=>request.command==='begin'?{session:'network-test'}:{ok:true}};
  };
  const switchPad=$('.sf-switch-pad');
  switchPad.dispatchEvent(new w.KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));
  await wait();await wait();
  await new Promise(resolve=>setTimeout(resolve,1650));
  assert.equal(switchCommands.filter(command=>command==='ping').length,1,'only one heartbeat can be in flight on a slow network');
  switchPad.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  releasePing();
  await wait();await wait();await wait();
  assert.deepEqual(switchCommands,['begin','step','ping','cancel'],'cancellation is not held behind a backlog of stale heartbeats');
  w.fetch=originalFetch;
  const selectText=new w.Event('selectstart',{bubbles:true,cancelable:true});
  $('.lp-add-card strong').dispatchEvent(selectText);
  assert.equal(selectText.defaultPrevented,true,'the add tile cannot become a selection target while dragging another app');
  let source = $('.lp-app-shell .lp-pad');
  w.document.elementFromPoint = () => $('.lp-app-shell[data-app-id="d"]');
  const launchesBeforeDrag = launchCount();
  const orderBeforeMouseSwipe = appOrder();
  pointer(source, 'pointerdown', 180, 20);
  pointer(source, 'pointermove', 20, 20);
  await new Promise(r => setTimeout(r, 480));
  assert.notEqual($('#lp-dark').dataset.sorting, 'true', 'moving before the hold threshold cannot turn into a delayed drag');
  pointer(source, 'pointerup', 20, 20);
  source.dispatchEvent(new w.MouseEvent('click', {bubbles: true, cancelable: true, detail: 1}));
  assert.deepEqual(appOrder(), orderBeforeMouseSwipe, 'mouse swipes browse without sorting');
  assert.equal($('.lp-apps').scrollLeft, 160, 'mouse swipes scroll the app rail');
  assert.equal(launchCount(), launchesBeforeDrag, 'mouse swipe release cannot launch an app');
  pointer(source, 'pointerdown', 20, 20);
  await new Promise(r => setTimeout(r, 480));
  assert.ok($('.lp-app-drag-layer'), 'held cards lift above the clipped scroll viewport');
  pointer(source, 'pointermove', 180, 20);
  pointer(source, 'pointerup', 180, 20);
  $('.lp-app-shell .lp-pad').dispatchEvent(new w.MouseEvent('click', {bubbles: true, cancelable: true, detail: 1}));
  assert.deepEqual(appOrder(), ['a','c','d','b'], 'holding then dragging reorders apps');
  assert.equal($('.lp-app-drag-layer'), null, 'releasing removes the lifted card');
  assert.equal($('.lp-apps').scrollLeft, 160, 'sorting preserves the horizontal scroll position');
  await wait();
  assert.deepEqual(JSON.parse(w.localStorage.getItem('launchpad-state')).devices[0].apps.map(a => a.id), appOrder());
  assert.equal(launchCount(), launchesBeforeDrag, 'releasing a drag never launches an app');
  source = $('.lp-app-shell .lp-pad');
  const orderBeforeSwipe = appOrder();
  pointer(source, 'pointerdown', 20, 20, true);
  pointer(source, 'pointermove', 20, 55, true);
  pointer(source, 'pointerup', 20, 55, true);
  source.dispatchEvent(new w.MouseEvent('click', {bubbles: true, cancelable: true, detail: 1}));
  assert.deepEqual(appOrder(), orderBeforeSwipe, 'touch swipes scroll without reordering');
  assert.equal(launchCount(), launchesBeforeDrag, 'a swipe cannot launch an app');
  pointer(source, 'pointerdown', 180, 20, true);
  pointer(source, 'pointermove', 20, 20, true);
  await new Promise(r => setTimeout(r, 480));
  pointer(source, 'pointerup', 20, 20, true);
  source.dispatchEvent(new w.MouseEvent('click', {bubbles: true, cancelable: true, detail: 1}));
  assert.deepEqual(appOrder(), orderBeforeSwipe, 'horizontal touch swipes never become a long-press sort');
  assert.equal(launchCount(), launchesBeforeDrag, 'horizontal swipes cannot launch an app');
  pointer(source, 'pointerdown', 20, 20);
  await new Promise(r => setTimeout(r, 480));
  pointer(source, 'pointermove', 180, 20);
  source.dispatchEvent(new w.KeyboardEvent('keydown', {key: 'Escape', bubbles: true}));
  pointer(source, 'pointerup', 180, 20);
  assert.deepEqual(appOrder(), orderBeforeSwipe, 'Escape cancels a drag without changing order');
  pointer(source, 'pointerdown', 20, 20, true);
  await new Promise(r => setTimeout(r, 480));
  pointer(source, 'pointermove', 180, 20, true);
  pointer(source, 'pointercancel', 180, 20, true);
  assert.deepEqual(appOrder(), orderBeforeSwipe, 'cancelled held drags preserve app order');
  assert.equal($('.lp-app-drag-layer'), null, 'cancelled drags remove their preview');
  pointer(source, 'pointerdown', 20, 20, true);
  await new Promise(r => setTimeout(r, 480));
  const touchMove = new w.Event('touchmove', {bubbles: true, cancelable: true});
  source.dispatchEvent(touchMove);
  assert.equal(touchMove.defaultPrevented, true, 'held drags suppress page scrolling');
  const retargetedMove = new w.Event('touchmove', {bubbles: true, cancelable: true});
  $('.lp-apps').dispatchEvent(retargetedMove);
  assert.equal(retargetedMove.defaultPrevented, true, 'held drags also block scrolling when the browser retargets touch events to the rail');
  pointer(source, 'pointermove', 180, 20, true);
  pointer(source, 'pointerup', 180, 20, true);
  assert.deepEqual(appOrder(), ['c','d','a','b'], 'touch holds reorder apps');
  source = $('.lp-app-shell .lp-pad');
  pointer(source, 'pointerdown', 20, 20);
  pointer(source, 'pointerup', 20, 20);
  source.dispatchEvent(new w.MouseEvent('click', {bubbles: true, cancelable: true, detail: 1}));
  await wait();
  assert.equal(launchCount(), launchesBeforeDrag + 1, 'a fresh ordinary click still launches once');
  $('.lp-device[data-device="host-win"]').click();
  $('.lp-device[data-device="host-mac"]').click();
  assert.deepEqual(appOrder(), ['c','d','a','b'], 'switching computers preserves each app order');
  await wait();
  const mute = $('.lp-volumecontrol [data-action="静音"]');
  assert.ok(mute);
  assert.equal($('.lp-actions [data-action="静音"]'), null);
  mute.click(); await wait();
  assert.equal(mute.getAttribute('aria-pressed'), 'true');
  assert.equal(mute.getAttribute('aria-label'), '取消静音');
  mute.click(); await wait();
  assert.equal(mute.getAttribute('aria-pressed'), 'false');
  assert.equal(mute.getAttribute('aria-label'), '静音');
  const onlineFetch = w.fetch;
  $('.lp-device[data-device="host-win"]').click(); await wait();
  w.fetch = async () => { throw new TypeError('offline'); };
  $('.lp-device[data-device="host-mac"]').click(); await wait();
  source = $('.lp-app-shell .lp-pad');
  assert.equal(source.getAttribute('aria-disabled'), 'true');
  assert.ok(all('[data-media-action]').every(button => button.disabled), 'all media keys are disabled while offline');
  const launchesBeforeOffline = launchCount();
  source.click(); await wait();
  assert.equal(launchCount(), launchesBeforeOffline, 'offline apps cannot launch');
  w.document.elementFromPoint = () => $('.lp-app-shell[data-app-id="b"]');
  pointer(source, 'pointerdown', 20, 20);
  await new Promise(r => setTimeout(r, 480));
  pointer(source, 'pointermove', 180, 20);
  pointer(source, 'pointerup', 180, 20);
  assert.deepEqual(appOrder(), ['d','a','b','c'], 'offline devices can still reorder local shortcuts');
  await wait();
  assert.deepEqual(JSON.parse(w.localStorage.getItem('launchpad-state')).devices[1].apps, []);
  w.fetch = onlineFetch;
  $('.lp-device[data-device="host-win"]').click(); await wait();
  $('.lp-device[data-device="host-mac"]').click(); await wait();
  $('.sf-scene-manage').click();
  clickText(".sf-page button", "新建快捷流程");
  $(".sf-scene-name").value = "Cross device";
  clickText(".sf-page button", "添加操作");
  await wait();
  let selects = all(".sf-dialog select");
  selects[1].value = "lock";
  selects[1].dispatchEvent(new w.Event("change"));
  clickText(".sf-dialog button", "加入步骤");
  assert.equal(all(".sf-page .sf-step").length, 1);
  clickText(".sf-page button", "添加操作");
  await wait();
  selects = all(".sf-dialog select");
  selects[0].value = "host-win";
  selects[1].value = "wake";
  selects[1].dispatchEvent(new w.Event("change"));
  clickText(".sf-dialog button", "加入步骤");
  clickText(".sf-page button", "保存快捷流程");
  assert.equal(all(".sf-home .sf-scene-shortcut").length, 1);
  assert.equal(all(".sf-home .sf-scene").length, 0);
  assert.equal($(".sf-home .sf-scene-shortcut").getAttribute('aria-label'), '运行快捷流程：Cross device');
  const beforeFlowNavigation = calls.filter(call => new URL(call.url).pathname === '/api/execute').length;
  $('[data-open="settings"]').click(); $('[data-pref="workspaces"]').click();
  assert.equal($('#lp-dark').dataset.view,'scenes','Preferences opens the canonical scene page');
  assert.equal($('[data-pref-pane="workspaces"]'),null,'No duplicate settings page exists');
  assert.equal(all('#lp-scene-configuration').length,1);
  assert.match($('.sf-cards').textContent, /Cross device/, 'Scene page lists manually saved flows');
  $('[aria-label="编辑 Cross device"]').click();
  assert.equal($('.sf-scene-name').value, 'Cross device', 'Manager edit opens the saved flow');
  $('.lp-brand').click(); $('[data-open="settings"]').click(); $('[data-pref="workspaces"]').click();
  clickText('.sf-page button', '新建快捷流程');
  assert.equal($('.sf-scene-name').value, '我的新快捷流程', 'Manual creation remains available beside templates');
  $('.lp-brand').click(); $('[data-open="settings"]').click(); $('[data-pref="workspaces"]').click();
  clickText('.sf-page button', '从模板创建');
  assert.equal($('[data-pref-pane="templates"]').hidden, false);
  clickText('.lp-templates-pane button', '查看已保存快捷流程');
  assert.equal($('#lp-dark').dataset.view, 'scenes');
  assert.match($('.sf-cards').textContent, /Cross device/);
  assert.equal(calls.filter(call => new URL(call.url).pathname === '/api/execute').length, beforeFlowNavigation, 'Viewing, editing and opening templates never executes a flow');
  assert.equal($('.sf-scene-toggle').getAttribute('aria-expanded'), 'false');
  $('.sf-scene-toggle').click();
  assert.equal($('.sf-scene-toggle').getAttribute('aria-expanded'), 'true');
  await wait();
  assert.equal(JSON.parse(w.localStorage.getItem('launchpad-state')).mobileScenesExpanded, true);
  $('.sf-scene-toggle').click();
  assert.equal($('.sf-home').dataset.expanded, 'false');
  const sceneShortcut = $('.sf-home .sf-scene-shortcut');
  sceneShortcut.dispatchEvent(new w.MouseEvent('pointerdown', {bubbles:true, clientX:20, clientY:20}));
  sceneShortcut.dispatchEvent(new w.MouseEvent('pointermove', {bubbles:true, clientX:50, clientY:20}));
  assert.equal(sceneShortcut.dispatchEvent(new w.MouseEvent('click', {bubbles:true, cancelable:true, detail:1})), false, 'drag release cannot run a scene');
  sceneShortcut.dispatchEvent(new w.MouseEvent('pointerdown', {bubbles:true, clientX:20, clientY:20}));
  sceneShortcut.dispatchEvent(new w.MouseEvent('pointercancel', {bubbles:true}));
  assert.equal(sceneShortcut.dispatchEvent(new w.MouseEvent('click', {bubbles:true, cancelable:true, detail:1})), false, 'cancelled touch scrolling cannot run a scene');
  phoneMedia.matches = true; phoneMedia.changed();
  assert.equal($('.lp-tools').parentElement, $('.lp-top'), 'phone header keeps settings beside the brand');
  assert.equal($('.sf-tools').parentElement, $('.lp-system-actions'), 'phone tools share the system action row');
  assert.ok(all('.sf-tools button').every(b => b.getAttribute('aria-label') && b.title));
  phoneMedia.matches = false; phoneMedia.changed();
  assert.equal($('.lp-tools').parentElement, $('.lp-top'), 'desktop settings stay in the Figma header');
  assert.equal($('.sf-tools').parentElement, $('.lp-system-actions'), 'desktop tools share the system action row');
  $('[data-open="settings"]').click(); $('[data-pref="workspaces"]').click();
  clickText('.sf-page .sf-run', '运行');
  await wait();
  await wait();
  assert.equal($(".sf-run-state").textContent, "执行完成");
  const executions = calls.filter((c) => c.url.endsWith("/execute"));
  assert.equal(executions.length, 2);
  assert.match(executions[0].url, /127.0.0.1/);
  assert.match(executions[1].url, /127.0.0.2/);
  assert.equal(JSON.parse(executions[0].opts.body).step.type, "lock");
  assert.equal(JSON.parse(executions[1].opts.body).step.type, "wake");
  $('button[data-view="home"]').click();
  $('[data-switch-position="right"]').click();
  assert.equal($('#lp-dark').dataset.switcherPosition, 'right');
  assert.match($('.sf-switch-pad').getAttribute('aria-label'), /上下/);
  await wait();
  assert.equal(JSON.parse(w.localStorage.getItem('launchpad-state')).switcherPosition, 'right');
  assert.equal($('[data-switch-position="right"]').getAttribute('aria-pressed'), 'true');
  $('[data-switch-position="bottom"]').click();
  assert.match($('.sf-switch-pad').getAttribute('aria-label'), /左右/);
  $('.lp-appearance-trigger').click();
  assert.equal($('.lp-dialog').dataset.panel, 'appearance');
  assert.equal(w.document.documentElement.classList.contains('lp-main-modal'), true, 'appearance locks background scrolling');
  $('[data-background="orbit"]').click();
  $('.lp-material').value = 'solid'; $('.lp-material').dispatchEvent(new w.Event('change'));
  $('.lp-background-mask').value = 'gradient'; $('.lp-background-mask').dispatchEvent(new w.Event('change'));
  $('.lp-appearance-theme').value = 'light'; $('.lp-appearance-theme').dispatchEvent(new w.Event('change'));
  assert.equal($('#lp-dark').dataset.background, 'orbit');
  assert.equal($('#lp-dark').dataset.surface, 'solid');
  assert.equal($('#lp-dark').dataset.imageMask, 'gradient');
  assert.equal($('#lp-dark').dataset.theme, 'light');
  assert.equal($('.lp-theme').value, 'light', 'drawer theme and display settings stay synchronized');
  assert.equal($('[data-theme-choice="light"]').getAttribute('aria-pressed'), 'true');
  await wait();
  const appearanceState = JSON.parse(w.localStorage.getItem('launchpad-state'));
  assert.equal(appearanceState.background, 'orbit');
  assert.equal(appearanceState.backgroundMask, 'gradient');
  assert.equal(appearanceState.surface, 'solid');
  $('.lp-close').click();
  assert.equal(w.document.documentElement.classList.contains('lp-main-modal'), false);
  $('[data-theme-choice="dark"]').click();
  $('[data-saver-choice="clock"]').click();
  assert.equal($('.lp-saver-style').value, 'clock');
  assert.equal($('.lp-sleep').dataset.style, 'clock');
  $('[data-saver-choice="breath"]').click();
  $('.lp-theme').value = 'system';
  $('.lp-theme').dispatchEvent(new w.Event('change'));
  $('.lp-dim').value = '1';
  $('.lp-dim').dispatchEvent(new w.Event('input'));
  $('.lp-dim').dispatchEvent(new w.Event('change'));
  assert.equal($('.lp-dim-value').textContent, '1%');
  $('.lp-sleepbutton').click();
  assert.equal(saverPowerEvents.at(-1), true, 'entering the screensaver starts adaptive communication');
  if (w.LaunchpadNative) assert.equal(nativePolicies.at(-1).dim, .01);
  themeMedia.matches = true;
  themeMedia.changed();
  assert.equal($('#lp-dark').dataset.theme, 'dark', 'sleep preserves entry theme');
  assert.equal($('.lp-sleep').hidden, false);
  $('.lp-sleep').click();
  assert.equal(saverPowerEvents.at(-1), false, 'waking restores foreground communication');
  if (w.LaunchpadNative) assert.equal(nativePolicies.at(-1).dim, -1);
  assert.equal($('#lp-dark').dataset.theme, 'light', 'wake resolves current theme');
  $('.lp-sleepbutton').click();
  themeMedia.matches = false;
  themeMedia.changed();
  assert.equal($('#lp-dark').dataset.theme, 'light', 'light entry is also preserved');
  $('.lp-sleep').click();
  assert.equal($('#lp-dark').dataset.theme, 'dark');
  $('.lp-dim-number').value = '73';
  $('.lp-dim-number').dispatchEvent(new w.Event('input'));
  $('.lp-dim-number').dispatchEvent(new w.Event('change'));
  assert.equal($('.lp-dim').value, '73');
  assert.equal($('.lp-dim-value').textContent, '73%');
  await wait();
  assert.equal(JSON.parse(w.localStorage.getItem('launchpad-state')).dim, 73);
  $('.lp-sleepbutton').click();
  if (w.LaunchpadNative) {
    assert.equal(nativePolicies.at(-1).dim, .73);
  }
  $('.lp-sleep').click();
  $('.lp-dim-number').value = '140';
  $('.lp-dim-number').dispatchEvent(new w.Event('change'));
  assert.equal($('.lp-dim-number').value, '100');
  assert.equal($('.lp-dim').value, '100');
  $('.lp-sleepbutton').click();
  if (w.LaunchpadNative) assert.equal(nativePolicies.at(-1).dim, 1, 'custom maximum is not capped at previous screen brightness');
  $('.lp-sleep').click();
  $('.lp-dim-number').value = '';
  $('.lp-dim-number').dispatchEvent(new w.Event('input'));
  $('.lp-dim-number').dispatchEvent(new w.Event('change'));
  assert.equal($('.lp-dim-number').value, '100', 'clearing the field restores saved brightness');
  const RealDate = w.Date;
  w.Date = class extends RealDate { constructor(...args) { super(...(args.length ? args : [w.testTime])); } };
  w.testTime = new RealDate(2026, 11, 1, 18, 59);
  $('.lp-theme').value = 'auto';
  $('.lp-theme').dispatchEvent(new w.Event('change'));
  assert.equal($('#lp-dark').dataset.theme, 'light');
  $('.lp-sleepbutton').click();
  w.testTime = new RealDate(2026, 11, 1, 19, 0);
  clockTick();
  assert.equal($('#lp-dark').dataset.theme, 'light', 'scheduled boundary cannot change active saver');
  $('.lp-sleep').click();
  assert.equal($('#lp-dark').dataset.theme, 'dark');
  w.Date = RealDate;
  // Slow background presence checks must not prevent automatic screensaving.
  {
    const originalNow = w.Date.now;
    let releaseProbe;
    const pendingProbe = new Promise(resolve => { releaseProbe = resolve; });
    try {
      $('.lp-brand').click();
      $('.lp-idle').value = '300'; $('.lp-idle').dispatchEvent(new w.Event('change'));
      const lastActivity = originalNow() + 11000;
      w.Date.now = () => lastActivity;
      $('#lp-dark').dispatchEvent(new w.Event('pointerdown', {bubbles:true}));
      fileHubRequestGate = pendingProbe;
      fileHub.resume();
      for (let i = 0; i < 50 && !fileHub.busy; i++) await new Promise(resolve => setTimeout(resolve, 10));
      assert.equal(fileHub.busy, true, 'background file presence probe is outstanding');
      w.Date.now = () => lastActivity + 299000;
      clockTick();
      assert.equal($('.lp-sleep').hidden, true, 'screensaver waits for the configured five minutes');
      w.Date.now = () => lastActivity + 301000;
      clockTick();
      assert.equal($('.lp-sleep').hidden, false, 'slow background communication cannot block automatic screensaving');
      assert.equal(fileHub.busy, true, 'entering screensaver leaves the outstanding transfer check intact');
      $('.lp-sleep').click();
    } finally {
      w.Date.now = originalNow; fileHubRequestGate = null; releaseProbe();
      $('.lp-idle').value = '0'; $('.lp-idle').dispatchEvent(new w.Event('change'));
    }
    await wait();
  }
  $('.lp-devices .lp-iconbtn').click();
  assert.equal(w.document.activeElement.id, 'lp-dialogtitle', 'modal focus is ready immediately');
  w.document.activeElement.dispatchEvent(new w.KeyboardEvent('keydown', {key:'Escape',bubbles:true}));
  assert.equal($('.lp-overlay').hidden, true, 'Escape closes a newly opened modal without a focus timer race');
  $('.lp-brand').click();
  const beforeRemoval=all('.lp-apps>.lp-app-shell').length;
  assert(beforeRemoval>0);
  $('.lp-mobile-app-manage').click();
  const removeLast=all('.lp-managelist .lp-managerow').at(-1);
  [...removeLast.querySelectorAll('button')].find(b=>b.textContent==='移除').click();
  assert.equal(all('.lp-apps>.lp-app-shell').length,beforeRemoval-1);
  assert.equal(all('.lp-managelist .lp-managerow').length,beforeRemoval-1);
  assert(calls.every(c=>!new URL(c.url).pathname.includes('uninstall')),'removing a shortcut cannot uninstall the computer application');
  $('.lp-close').click();
  await wait(); // Finish preceding real edits before measuring demo isolation.
  const beforeDemo = w.localStorage.getItem('launchpad-state');
  $('.lp-enterdemo').click();
  $('.lp-theme').value = 'light'; $('.lp-theme').dispatchEvent(new w.Event('change'));
  assert.equal(w.localStorage.getItem('launchpad-state'), beforeDemo, 'demo edits never overwrite saved real configuration or pairing');
  assert.equal($('.lp-workspace-selector').options.length, 1, 'demo starts an isolated default workspace');
  $('.lp-workspace-rail button').click();
  $('[aria-label="新场景名称"]').value = '演示工作';
  all('.lp-workspace-create button').find(button => button.textContent === '新建空白场景').click();
  for (let i = 0; i < 40; i++) await Promise.resolve();
  assert.equal($('.lp-workspace-selector').options.length, 2, 'demo workspace can be created');
  $('.lp-brand').click();
  const workspaceSelector = $('.lp-workspace-selector');
  workspaceSelector.value = [...workspaceSelector.options].find(option => option.textContent === '演示工作').value;
  workspaceSelector.dispatchEvent(new w.Event('change'));
  for (let i = 0; i < 40; i++) await Promise.resolve();
  assert.equal($('#lp-dark').dataset.view, 'home', 'switching from the home selector stays on the home screen');
  assert.equal(workspaceSelector.selectedOptions[0].textContent, '演示工作');
  assert.equal(w.localStorage.getItem('launchpad-state'), beforeDemo, 'demo workspaces do not overwrite saved real state');
  assert.deepEqual(errors, []);
  console.log(
    "UI checks passed: boot, multi-select, sorting, scene editor, compact shortcuts, cross-device routing, dock preferences, saver brightness and theme locking.",
  );
  dom.window.close();
})().catch((e) => {
  console.error(e);
  dom.window.close();
  process.exitCode = 1;
});
