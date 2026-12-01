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
let clockTick;
const realInterval = w.setInterval.bind(w);
w.setInterval = (fn, ms) => { if (ms === 1000) clockTick = fn; return realInterval(fn, ms); };
w.CSS = { escape: (s) => s };
const themeMedia = { matches: false, addEventListener(_, listener) { this.changed = listener; } };
const phoneMedia = { matches: false, listeners: [], addEventListener(_, listener) { this.listeners.push(listener); }, changed() { this.listeners.forEach(listener => listener()); } };
w.matchMedia = (query) => query.includes('prefers-color-scheme') ? themeMedia : query.includes('max-width: 700px') ? phoneMedia : ({ matches: false, addEventListener() {} });
w.structuredClone = structuredClone;
w.scrollTo = () => {};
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
      audio: { available: true, volume: 30 },
      metrics: {},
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
const nativePolicies = [];
if (process.argv.includes('--native')) w.LaunchpadNative = {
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
for (const file of [
  "preferences.js",
  "connection.js",
  "volume-sync.js",
  "scene-runner.js",
  "features.js",
  "av-transport.js",
  "av-sharing.js",
  "app.js",
])
  w.eval(fs.readFileSync(base + file, "utf8"));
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
  assert.ok($(".sf-home"));
  assert.equal($('#lp-dark').dataset.background, 'meteor', 'legacy backgrounds migrate to the Figma presets');
  assert.equal($('#lp-dark').dataset.surface, 'frosted', 'legacy materials migrate without dropping other preferences');
  // Audio/video controls save routing preferences without pretending to capture media.
  let captures = 0;
  Object.defineProperty(w.navigator, 'mediaDevices', {configurable:true, value:{getUserMedia:()=>{captures++; throw new Error('unexpected capture');}}});
  const savedAV = () => JSON.parse(w.localStorage.getItem('launchpad-state')).avSharing;
  const macBadges = () => $('.lp-device-with-av[data-av-host="host-mac"] .lp-av-badges');
  const setAV = (scope, field, checked) => {
    const input = $(scope + ' [data-av-field="' + field + '"]');
    input.checked = checked; input.dispatchEvent(new w.Event('change', {bubbles:true}));
  };
  assert.equal(all('.lp-av-badges').length, 2);
  assert.equal(all('.lp-av-badge-icon').length, 6, 'microphone, speaker and camera remain visible for every computer');
  assert.equal(all('.lp-av-badge-icon[data-requested="true"]').length, 0, 'capture is disabled by default');
  assert.equal($('.lp-av-preferences [data-av-field="autoFollow"]').checked, true);
  assert.equal($('.lp-devices .lp-share-entry'), null, 'no additional audio/video entry on the right');
  macBadges().click();
  assert.equal($('.lp-av-popover').hidden, false);
  assert.equal($('.lp-device[data-device="host-mac"]').getAttribute('aria-pressed'), 'true', 'opening the icon menu does not switch computers');
  setAV('.lp-av-popover', 'microphoneEnabled', true);
  assert.equal(savedAV().microphoneEnabled, true);
  assert.equal(savedAV().cameraEnabled, false, 'microphone and camera are independent');
  assert.equal(savedAV().speakerEnabled, false, 'speaker sharing is off independently');
  assert.equal(all('.lp-av-badge-icon[data-requested="true"]').length, 1);
  setAV('.lp-av-popover', 'speakerEnabled', true);
  assert.equal(savedAV().speakerEnabled, true);
  assert.equal(savedAV().cameraEnabled, false);
  assert.equal(all('.lp-av-badge-icon[data-requested="true"]').length, 2);
  assert.match($('.lp-av-popover').textContent, /等待音视频连接/);
  $('.lp-device[data-device="host-win"]').click();
  assert.equal($('.lp-av-popover').hidden, true, 'switching the selected host closes its old menu');
  assert.equal(savedAV().microphoneHostId, 'host-win', 'automatic following updates the selected target');
  assert.equal(savedAV().speakerHostId, 'host-win', 'speaker target follows the selected computer');
  $('.lp-device[data-device="host-mac"]').click();
  macBadges().click();
  $('[data-pref="display"]').click();
  $('.lp-av-settings-link').click();
  assert.equal($('#lp-dark').dataset.view, 'preferences');
  assert.equal($('[data-pref="general"]').getAttribute('aria-pressed'), 'true', 'shared settings always opens the existing General tab');
  assert.equal($('.lp-av-popover').hidden, true);
  setAV('.lp-av-preferences', 'autoFollow', false);
  $('[data-view="home"]').click();
  macBadges().click();
  const micTarget = $('.lp-av-popover select[data-av-field="microphoneHostId"]');
  micTarget.value = 'host-win'; micTarget.dispatchEvent(new w.Event('change', {bubbles:true}));
  assert.equal(savedAV().microphoneHostId, 'host-win');
  const speakerTarget = $('.lp-av-popover select[data-av-field="speakerHostId"]');
  speakerTarget.value = 'host-mac'; speakerTarget.dispatchEvent(new w.Event('change', {bubbles:true}));
  assert.equal(savedAV().speakerHostId, 'host-mac', 'speaker target can differ from the microphone');
  $('.lp-device[data-device="host-win"]').click();
  $('.lp-device[data-device="host-mac"]').click();
  assert.equal(savedAV().microphoneHostId, 'host-win', 'manual routing survives device selection');
  assert.equal(savedAV().speakerHostId, 'host-mac', 'manual speaker routing survives device selection');
  macBadges().click();
  w.document.dispatchEvent(new w.KeyboardEvent('keydown', {key:'Escape', bubbles:true}));
  assert.equal($('.lp-av-popover').hidden, true);
  assert.equal(w.document.activeElement, macBadges(), 'Escape restores focus to the icon button');
  macBadges().click(); $('.lp-av-settings-link').click();
  setAV('.lp-av-preferences', 'autoFollow', true);
  assert.equal(savedAV().microphoneHostId, 'host-mac');
  setAV('.lp-av-preferences', 'microphoneEnabled', false);
  setAV('.lp-av-preferences', 'speakerEnabled', false);
  assert.equal(all('.lp-av-badge-icon').length, 6);
  assert.equal(all('.lp-av-badge-icon[data-requested="true"]').length, 0);
  assert.equal(captures, 0, 'UI settings never request camera or microphone access');
  $('[data-view="home"]').click();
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
  pointer(source, 'pointerdown', 20, 20);
  pointer(source, 'pointermove', 180, 20);
  pointer(source, 'pointerup', 180, 20);
  $('.lp-app-shell .lp-pad').dispatchEvent(new w.MouseEvent('click', {bubbles: true, cancelable: true, detail: 1}));
  assert.deepEqual(appOrder(), ['a','c','d','b'], 'dragging immediately reorders apps');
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
  pointer(source, 'pointerdown', 20, 20);
  pointer(source, 'pointermove', 180, 20);
  source.dispatchEvent(new w.KeyboardEvent('keydown', {key: 'Escape', bubbles: true}));
  pointer(source, 'pointerup', 180, 20);
  assert.deepEqual(appOrder(), orderBeforeSwipe, 'Escape cancels a drag without changing order');
  pointer(source, 'pointerdown', 20, 20, true);
  await new Promise(r => setTimeout(r, 480));
  pointer(source, 'pointermove', 180, 20, true);
  pointer(source, 'pointercancel', 180, 20, true);
  assert.deepEqual(appOrder(), orderBeforeSwipe, 'cancelled held drags preserve app order');
  pointer(source, 'pointerdown', 20, 20, true);
  await new Promise(r => setTimeout(r, 480));
  const touchMove = new w.Event('touchmove', {bubbles: true, cancelable: true});
  source.dispatchEvent(touchMove);
  assert.equal(touchMove.defaultPrevented, true, 'held drags suppress page scrolling');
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
  const launchesBeforeOffline = launchCount();
  source.click(); await wait();
  assert.equal(launchCount(), launchesBeforeOffline, 'offline apps cannot launch');
  w.document.elementFromPoint = () => $('.lp-app-shell[data-app-id="b"]');
  pointer(source, 'pointerdown', 20, 20);
  pointer(source, 'pointermove', 180, 20);
  pointer(source, 'pointerup', 180, 20);
  assert.deepEqual(appOrder(), ['d','a','b','c'], 'offline devices can still reorder local shortcuts');
  assert.deepEqual(JSON.parse(w.localStorage.getItem('launchpad-state')).devices[1].apps, []);
  w.fetch = onlineFetch;
  $('.lp-device[data-device="host-win"]').click(); await wait();
  $('.lp-device[data-device="host-mac"]').click(); await wait();
  $('.sf-scene-manage').click();
  clickText(".sf-page button", "新建场景");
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
  clickText(".sf-page button", "保存场景");
  assert.equal(all(".sf-home .sf-scene-shortcut").length, 1);
  assert.equal(all(".sf-home .sf-scene").length, 0);
  assert.equal($(".sf-home .sf-scene-shortcut").getAttribute('aria-label'), '运行场景：Cross device');
  assert.equal($('.sf-scene-toggle').getAttribute('aria-expanded'), 'false');
  $('.sf-scene-toggle').click();
  assert.equal($('.sf-scene-toggle').getAttribute('aria-expanded'), 'true');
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
  clickText(".sf-page .sf-run", "运行");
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
  if (w.LaunchpadNative) assert.equal(nativePolicies.at(-1).dim, .01);
  themeMedia.matches = true;
  themeMedia.changed();
  assert.equal($('#lp-dark').dataset.theme, 'dark', 'sleep preserves entry theme');
  assert.equal($('.lp-sleep').hidden, false);
  $('.lp-sleep').click();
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
  $('.lp-devices .lp-iconbtn').click();
  assert.equal(w.document.activeElement.id, 'lp-dialogtitle', 'modal focus is ready immediately');
  w.document.activeElement.dispatchEvent(new w.KeyboardEvent('keydown', {key:'Escape',bubbles:true}));
  assert.equal($('.lp-overlay').hidden, true, 'Escape closes a newly opened modal without a focus timer race');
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
