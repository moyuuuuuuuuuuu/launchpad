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
w.CSS = { escape: (s) => s };
w.matchMedia = () => ({ matches: false, addEventListener() {} });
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
  JSON.stringify({ devices: hosts, selected: 0, idle: 0, autoDiscover: false }),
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
for (const file of [
  "preferences.js",
  "connection.js",
  "volume-sync.js",
  "scene-runner.js",
  "features.js",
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
  $(".lp-sort-apps").click();
  const tile = $(".lp-app-shell .lp-pad");
  tile.dispatchEvent(
    new w.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
  );
  assert.equal($(".lp-app-shell").dataset.appId, "b");
  $(".lp-sort-apps").click();
  $('[data-view="scenes"]').click();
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
  assert.equal(all(".sf-home .sf-scene").length, 1);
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
  assert.deepEqual(errors, []);
  console.log(
    "UI checks passed: boot, multi-select, no input autofocus, sorting, scene editor, save, cross-device routing and progress.",
  );
  dom.window.close();
})().catch((e) => {
  console.error(e);
  dom.window.close();
  process.exitCode = 1;
});
