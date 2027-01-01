const { test } = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const fs = require('node:fs');
const path = require('node:path');
const web = path.resolve(__dirname, '../../web'), html = fs.readFileSync(path.join(web, 'index.html'), 'utf8');
const C = 'a'.repeat(24), T = 'b'.repeat(24);
const copy = value => JSON.parse(JSON.stringify(value));
async function flush() { for (let i = 0; i < 180; i++) await Promise.resolve(); }
function fixture() {
  return { devices: [{ id: C, name: 'Mac', token: 'mac-private-token', address: 'http://127.0.0.1:43120', publicKey: { kty: 'EC', crv: 'P-256', x: 'fixture', y: 'fixture' }, apps: [{ id: 'editor', name: '编辑器' }] },
    { id: T, name: 'Windows', token: 'win-private-token', address: 'http://127.0.0.2:43120', publicKey: { kty: 'EC', crv: 'P-256', x: 'fixture', y: 'fixture' }, apps: [] }],
    scenes: [{ id: 'work', name: '开始工作', steps: [{ type: 'launch', value: 'editor', hostId: C }, { type: 'micMute', value: false, hostId: T, label: '会议' }] }], selected: 0 };
}
function transport() {
  const jobs = new Map(), calls = [], grants = [], cancelled = new Set(), archives = new Map(), groups = [];
  let pro = true, dropStart = '', dropCancel = false, failHistory = false, hook;
  const api = async (endpoint, method, payload, host) => {
    calls.push({ endpoint, method, payload: payload === undefined ? undefined : copy(payload), host: host.id, probeToken: endpoint.startsWith('info?') ? host.token : undefined });
    if (hook) { const result = await hook(endpoint, method, payload, host); if (result !== undefined) return result; }
    if (endpoint.startsWith('info?')) return { id: host.id, capabilities: ['sceneJobs', 'sceneDelegation', 'sceneHistory'] };
    if (endpoint === 'license') return { canUsePro: pro };
    if (endpoint === 'scene-grants' && method === 'POST') {
      const credential = { payload: { id: String(grants.length + 1).padStart(32, '0'), ...copy(payload) }, signature: 'mock-target-signature' };
      grants.push({ credential, host: host.id }); return { credential };
    }
    if (endpoint === 'scene-grants' && method === 'GET') return { grants };
    if (endpoint === 'scene-grants/summary') return { groups: copy(groups), error: '' };
    if (endpoint.startsWith('scene-grants/') && method === 'DELETE') { const group = groups.find(value => value.id === endpoint.split('/')[1]); if (group) group.revoked = true; return { ok: true }; }
    if (endpoint === 'scene-grants/archive') {
      archives.set(payload.requestId, { kind: 'delegations', hostId: host.id, items: copy(groups.filter(value => payload.ids.includes(value.id))) });
      return { archived: payload.ids.length, archiveId: payload.requestId };
    }
    if (endpoint === 'scene-jobs/archive') {
      const items = payload.ids.map(id => jobs.get(id));
      archives.set(payload.requestId, { kind: 'tasks', hostId: host.id, items: copy(items) });
      for (const id of payload.ids) { jobs.delete(id); cancelled.add(id); }
      return { archived: items.length, archiveId: payload.requestId };
    }
    if (endpoint.startsWith('scene-history?')) {
      const kind = new URLSearchParams(endpoint.split('?')[1]).get('kind');
      return { archives: [...archives].filter(([, value]) => value.kind === kind && value.hostId === host.id).map(([id]) => ({ id, at: '2027-01-10T00:00:00.000Z', bytes: 300 })), next: null };
    }
    if (endpoint.startsWith('scene-history/')) { const item = archives.get(endpoint.split('/')[1].split('?')[0]); return { schema: 1, kind: item.kind, items: item.items }; }
    if (endpoint === 'scene-jobs' && method === 'GET') { if (failHistory) throw new Error('电脑离线'); return { jobs: [...jobs.values()], error: '' }; }
    if (endpoint === 'scene-jobs' && method === 'POST') {
      if (cancelled.has(payload.jobId)) throw new Error('此任务已经取消，迟到的提交不会执行');
      if (dropStart === 'before') { dropStart = ''; throw new Error('lost before acceptance'); }
      const job = jobs.get(payload.jobId) || { id: payload.jobId, scene: copy(payload.scene), status: 'queued', cursor: 0,
        steps: payload.scene.steps.map(() => ({ status: 'pending', attempts: 0, error: '' })), targets: [] };
      jobs.set(job.id, job);
      if (dropStart === 'after') { dropStart = ''; throw new Error('lost after acceptance'); }
      return { job: copy(job) };
    }
    if (endpoint === 'scene-jobs/cancel') {
      cancelled.add(payload.jobId); const job = jobs.get(payload.jobId); if (job) job.status = 'stopped';
      if (dropCancel) { dropCancel = false; throw new Error('cancel reply lost'); }
      return { cancelled: true, jobId: payload.jobId, ...(job ? { job: copy(job) } : {}) };
    }
    if (endpoint.startsWith('scene-jobs/')) {
      const job = jobs.get(endpoint.slice('scene-jobs/'.length));
      if (!job) throw new Error('任务不存在或不属于此设备');
      if (method === 'POST') {
        if (payload.action === 'stop') job.status = 'stopped';
        if (payload.action === 'pause') job.status = 'paused';
        if (payload.action === 'resume' || payload.action === 'retry') job.status = 'queued';
        if (payload.action === 'reconcile') { job.steps[job.cursor].status = 'succeeded'; job.cursor++; job.status = job.cursor === job.steps.length ? 'succeeded' : 'interrupted'; }
      }
      return { job: copy(job) };
    }
    throw new Error('Unexpected API ' + endpoint);
  };
  return { api, jobs, calls, grants, cancelled, archives, groups, pro: value => { pro = value; }, drop: value => { dropStart = value; }, dropCancel: () => { dropCancel = true; },
    failHistory: value => { failHistory = value; }, hook: value => { hook = value; } };
}
async function setup(options = {}) {
  const dom = new JSDOM(html, { url: 'http://localhost', runScripts: 'outside-only', pretendToBeVisual: true }), w = dom.window, root = w.document.querySelector('#lp-dark');
  for (const file of ['workspace-core.js', 'scene-jobs.js']) w.eval(fs.readFileSync(path.join(web, file), 'utf8'));
  const state = options.state || fixture(), wire = options.wire || transport(), saves = [], notices = [], polling = [];
  let workspace = 'default', suspended = false, busy = false, identity = true, demo = !!options.demo, confirm = true, persistFailure = false;
  w.confirm = () => confirm;
  if (options.realIdentity) {
    Object.defineProperty(w, 'crypto', { value: require('node:crypto').webcrypto }); w.TextEncoder = TextEncoder;
    w.eval(fs.readFileSync(path.join(web, 'connection.js'), 'utf8'));
  } else w.LaunchpadConnection = { verifyIdentity: async (_key, id, _challenge, response) => identity && id === response.id };
  const ui = w.createLaunchpadSceneJobs({ root, state, api: wire.api, devices: () => state.devices, device: () => state.devices[state.selected], isDemo: () => demo,
    workspaceId: () => workspace, showPreferences: () => { root.querySelector('.lp-preferencesview').hidden = false; }, toast: (...args) => notices.push(args), exportArchive: options.exportArchive,
    persistConfirmed: async () => { if (persistFailure) throw new Error('存储失败'); saves.push(copy(state)); await options.persist?.(copy(state)); },
    isBusy: () => busy, isSuspended: () => suspended,
    power: { schedule: (interval, callback) => { const item = { interval, callback, resumes: 0, pauses: 0 }; polling.push(item); return { resume() { item.resumes++; }, pause() { item.pauses++; } }; } } });
  function click(label) { const target = [...root.querySelectorAll('.lp-jobs-pane button')].find(value => value.textContent === label); assert(target, label); target.click(); return target; }
  function acknowledge() { const input = root.querySelector('[aria-label="我确认以上操作和电脑范围"]'); input.checked = true; input.dispatchEvent(new w.Event('change')); }
  async function preview() { click('查看执行范围'); await flush(); }
  async function start() { acknowledge(); click('确认授权并启动'); await flush(); }
  const error = () => root.querySelector('.lp-jobs-pane [role="alert"]').textContent;
  return { dom, w, root, state, ui, wire, saves, notices, polling, click, preview, start, acknowledge, error,
    workspace: value => { workspace = value; }, suspended: value => { suspended = value; }, identity: value => { identity = value; },
    busy: value => { busy = value; }, confirm: value => { confirm = value; }, persistFailure: value => { persistFailure = value; }, demo: value => { demo = value; } };
}

test('free preview is read-only, exposes actual unmute even with a custom label, and requires explicit confirmation/Pro to start', async () => {
  const x = await setup();
  try {
    x.wire.pro(false); await x.preview();
    assert.match(x.root.querySelector('.lp-job-preview').textContent, /取消麦克风静音/);
    assert.equal(x.click('确认授权并启动').disabled, true);
    assert.equal(x.saves.length, 0); assert.equal(x.wire.grants.length, 0);
    await x.start(); assert.match(x.error(), /Pro/);
    assert.equal(x.saves.length, 0); assert.equal(x.wire.jobs.size, 0);
  } finally { x.dom.window.close(); }
});

test('confirmed start durably saves intent before scope/start, delegates only target steps and excludes pair tokens from payloads', async () => {
  const x = await setup();
  try {
    x.wire.hook(async (endpoint, method) => {
      if (endpoint === 'scene-grants' && method === 'POST') assert.equal(x.saves.at(-1).sceneJobOutbox.phase, 'prepared');
      if (endpoint === 'scene-jobs' && method === 'POST') assert.equal(x.saves.at(-1).sceneJobOutbox.phase, 'submitting');
    });
    await x.preview(); await x.start();
    assert.equal(x.error(), ''); assert.equal(x.wire.jobs.size, 1); assert.equal(x.state.sceneJobOutbox, null);
    assert.equal(x.wire.grants.length, 1);
    assert.equal(x.wire.grants[0].credential.payload.scope[0].index, 1);
    assert.equal(x.wire.grants[0].credential.payload.scope[0].attempt, 1);
    assert.equal(x.wire.grants[0].host, T);
    assert(x.wire.calls.filter(value => value.endpoint.startsWith('info?')).every(value => value.probeToken === ''), 'identity probes do not disclose the pairing token');
    const bodies = JSON.stringify(x.wire.calls.map(value => value.payload));
    assert(!bodies.includes('private-token'));
    const outboxes = JSON.stringify(x.saves.map(value => value.sceneJobOutbox));
    assert(!outboxes.includes('private-token') && !outboxes.includes('signature') && !outboxes.includes('address'));
  } finally { x.dom.window.close(); }
});

test('local save failure blocks all grants and start requests and preserves original outbox state', async () => {
  const x = await setup();
  try {
    await x.preview(); x.persistFailure(true); await x.start();
    assert.match(x.error(), /存储失败/); assert.equal(x.wire.grants.length, 0); assert.equal(x.wire.jobs.size, 0);
    assert.equal(x.state.sceneJobOutbox, undefined);
  } finally { x.dom.window.close(); }
});

test('lost acceptance response survives UI reload and resolves the original job without Pro or a second start', async () => {
  const wire = transport(), first = await setup({ wire }); let second;
  try {
    wire.drop('after'); await first.preview(); await first.start();
    assert.equal(first.state.sceneJobOutbox.phase, 'uncertain'); const jobId = first.state.sceneJobOutbox.jobId;
    second = await setup({ wire, state: copy(first.state) }); wire.pro(false);
    second.click('查询原任务'); await flush();
    assert.equal(second.state.sceneJobOutbox, null);
    assert.equal(wire.calls.filter(value => value.endpoint === 'scene-jobs' && value.method === 'POST').length, 1);
    assert(second.root.querySelector(`[data-job-id="${jobId}"]`));
  } finally { first.dom.window.close(); second?.dom.window.close(); }
});

test('retry after a missing acceptance uses the same durable job and start IDs', async () => {
  const x = await setup();
  try {
    x.wire.drop('before'); await x.preview(); await x.start();
    const original = copy(x.state.sceneJobOutbox);
    x.click('重试同一任务'); await flush();
    assert.equal(x.error(), ''); assert.equal(x.wire.jobs.size, 1);
    const starts = x.wire.calls.filter(value => value.endpoint === 'scene-jobs' && value.method === 'POST');
    assert.equal(starts.length, 2);
    assert(starts.every(value => value.payload.jobId === original.jobId && value.payload.requestId === original.requestId));
  } finally { x.dom.window.close(); }
});

test('uncertain cancellation remains cancellation across retries and blocks a late original submission', async () => {
  const x = await setup();
  try {
    x.wire.drop('before'); await x.preview(); await x.start(); const original = copy(x.state.sceneJobOutbox);
    x.wire.dropCancel(); x.click('停止此待提交任务'); await flush();
    assert.equal(x.state.sceneJobOutbox.phase, 'cancelling');
    x.click('重试停止原任务'); await flush();
    assert.equal(x.state.sceneJobOutbox, null);
    const cancelled = x.wire.calls.filter(value => value.endpoint === 'scene-jobs/cancel');
    assert.equal(cancelled.length, 2); assert(cancelled.every(value => value.payload.requestId === original.cancelId));
    await assert.rejects(x.wire.api('scene-jobs', 'POST', { ...original }, x.state.devices[0]), /已经取消/);
    assert.equal(x.wire.jobs.size, 0);
  } finally { x.dom.window.close(); }
});

test('identity mismatch or changed workspace prevents a reviewed task from starting', async () => {
  const x = await setup();
  try {
    x.identity(false); await x.preview(); assert.match(x.error(), /身份/);
    x.identity(true); await x.preview(); x.workspace('other'); await x.start(); assert.match(x.error(), /已改变/);
    assert.equal(x.wire.grants.length, 0); assert.equal(x.wire.jobs.size, 0);
  } finally { x.dom.window.close(); }
});

test('suspension during entitlement checks prevents later automatic grant/start writes', async () => {
  const x = await setup();
  try {
    await x.preview(); let release;
    x.wire.hook((endpoint) => endpoint === 'license' ? new Promise(done => { release = done; }) : undefined);
    x.acknowledge(); x.click('确认授权并启动'); await flush(); x.suspended(true); release({ canUsePro: true }); await flush();
    assert.match(x.error(), /前台/); assert.equal(x.wire.grants.length, 0); assert.equal(x.wire.jobs.size, 0);
  } finally { x.dom.window.close(); }
});

test('expired rights still allow history and stop; continuation requires Pro', async () => {
  const x = await setup();
  try {
    await x.preview(); await x.start(); const job = [...x.wire.jobs.values()][0]; job.status = 'paused';
    x.wire.pro(false); await x.ui.refresh(); x.click('继续'); await flush(); assert.match(x.error(), /Pro/);
    x.click('停止任务'); await flush(); assert.equal(job.status, 'stopped');
  } finally { x.dom.window.close(); }
});

test('retry of an unknown remote step requires explicit confirmation and scopes its next attempt with progress preconditions', async () => {
  const x = await setup();
  try {
    await x.preview(); await x.start(); const job = [...x.wire.jobs.values()][0]; job.status = 'interrupted'; job.cursor = 1;
    job.steps[0] = { status: 'succeeded', attempts: 1, error: '' }; job.steps[1] = { status: 'unknown', attempts: 1, error: '连接中断' };
    await x.ui.refresh(); x.confirm(false); x.click('确认后重试'); await flush();
    assert.equal(x.wire.grants.length, 1);
    x.confirm(true); x.click('确认后重试'); await flush();
    assert.equal(x.wire.grants.at(-1).credential.payload.scope[0].attempt, 2);
    const command = x.wire.calls.findLast(value => value.endpoint === 'scene-jobs/' + job.id && value.method === 'POST');
    assert.equal(command.payload.confirmRepeat, true); assert.equal(command.payload.expectedCursor, 1); assert.equal(command.payload.expectedAttempt, 1);
  } finally { x.dom.window.close(); }
});

test('failed refresh keeps stale history visibly labelled and malformed jobs do not crash the pane', async () => {
  const x = await setup();
  try {
    await x.preview(); await x.start(); x.wire.failHistory(true); await x.ui.refresh();
    assert.match(x.root.querySelector('.lp-job-history').textContent, /上次状态/);
    x.wire.failHistory(false); x.wire.jobs.set('bad', { id: 'bad' }); await x.ui.refresh();
    assert.match(x.root.querySelector('.lp-job-history').textContent, /上次状态/);
  } finally { x.dom.window.close(); }
});

test('polling starts only for visible active tasks, does not retrigger continuously, and pauses while hidden', async () => {
  const x = await setup();
  try {
    x.ui.open(); await flush(); assert.equal(x.polling.length, 0);
    await x.preview(); await x.start(); assert.equal(x.polling.length, 1);
    const poll = x.polling[0], resumes = poll.resumes;
    await x.ui.refresh(); await x.ui.refresh(); assert.equal(poll.resumes, resumes);
    x.root.querySelector('.lp-preferencesview').hidden = true; x.ui.update(); assert(poll.pauses > 0);
    const before = x.wire.calls.length; await poll.callback(); assert.equal(x.wire.calls.length, before);
    assert.equal([...x.wire.jobs.values()][0].status, 'queued');
  } finally { x.dom.window.close(); }
});

test('demo runs only in memory and preserves real pending metadata without API or persistence writes', async () => {
  const state = fixture(); state.sceneJobOutbox = { original: 'preserve-real-record' };
  const x = await setup({ state, demo: true });
  try {
    await x.preview(); await x.start();
    assert.equal(x.error(), ''); assert.match(x.root.querySelector('.lp-job-history').textContent, /演示/);
    assert.equal(x.wire.calls.length, 0); assert.equal(x.saves.length, 0);
    assert.equal(x.state.sceneJobOutbox.original, 'preserve-real-record');
  } finally { x.dom.window.close(); }
});

test('invalid pending metadata is preserved and prevents an unrelated new submission', async () => {
  const state = fixture(); state.sceneJobOutbox = { invalid: 'keep' };
  const x = await setup({ state });
  try {
    assert.match(x.root.querySelector('.lp-job-pending').textContent, /原数据已保留/);
    assert.equal(x.click('查看执行范围').disabled, true);
    assert.equal(x.wire.calls.length, 0); assert.equal(x.state.sceneJobOutbox.invalid, 'keep');
  } finally { x.dom.window.close(); }
});

test('iOS confirmed saving changes the bridge cache only after native success and rejects write failures', async () => {
  const dom = new JSDOM('<div></div>', { runScripts: 'outside-only' }), w = dom.window, messages = [];
  try {
    w.__launchpadInitialState = '{"original":true}'; w.webkit = { messageHandlers: { launchpad: { postMessage: value => messages.push(value) } } };
    w.eval(fs.readFileSync(path.join(web, '../ios/IOSBridge.js'), 'utf8'));
    const saving = w.LaunchpadNative.saveStateConfirmed('{"next":true}');
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(w.LaunchpadNative.loadState(), '{"original":true}');
    const message = messages.at(-1); assert.equal(message.op, 'saveConfirmed');
    w.IOSLocal.resolve(message.id, { ok: true }); assert.equal(await saving, true);
    assert.equal(w.LaunchpadNative.loadState(), '{"next":true}');
    const failing = w.LaunchpadNative.saveStateConfirmed('{"bad":true}');
    await new Promise(resolve=>setImmediate(resolve));
    w.IOSLocal.resolve(messages.at(-1).id, null, 'storage failed'); await assert.rejects(failing, /storage failed/);
    assert.throws(()=>w.LaunchpadNative.loadState(), /原数据已保留/);
    assert.equal(JSON.parse(w.LaunchpadNative.stateStatus()).ready,false);
  } finally { dom.window.close(); }
});

test('finished task archives remain exportable after expiry and never include an active task', async () => {
  const exported = [], x = await setup({ exportArchive: async (name, text) => exported.push({ name, text }) });
  try {
    await x.preview(); await x.start(); const job = [...x.wire.jobs.values()][0];
    x.click('归档已结束任务'); await flush(); assert.equal(x.wire.archives.size, 0);
    job.status = 'succeeded'; job.cursor = job.steps.length; job.steps.forEach(step => { step.status = 'succeeded'; step.attempts = 1; });
    await x.ui.refresh(); x.wire.pro(false); x.click('归档已结束任务'); await flush();
    assert.equal(x.error(), ''); assert.equal(x.wire.archives.size, 1); assert.equal(x.wire.jobs.size, 0);
    x.click('导出归档'); await flush(); assert.equal(exported.length, 1);
    assert.match(exported[0].name, /^launchpad-tasks-history-/); assert.equal(JSON.parse(exported[0].text).items[0].scene.name, '开始工作');
    assert(!exported[0].text.includes('private-token'));
  } finally { x.dom.window.close(); }
});

test('expired scope maintenance excludes running and other-owner groups and revokes before archiving', async () => {
  const x = await setup();
  try {
    x.wire.groups.push({ id: '1'.repeat(32), owned: true, expired: true, running: false, revoked: false },
      { id: '2'.repeat(32), owned: true, expired: true, running: true, revoked: false }, { id: '3'.repeat(32), owned: false, expired: true, running: false, revoked: false });
    x.click('整理已过期范围'); await flush(); assert.equal(x.error(), '');
    const mutations = x.wire.calls.filter(value => value.method === 'DELETE' || value.endpoint === 'scene-grants/archive');
    assert.equal(mutations.length, 2); assert.equal(mutations[0].endpoint, 'scene-grants/' + '1'.repeat(32));
    assert.deepEqual(mutations[1].payload.ids, ['1'.repeat(32)]);
    assert.equal(x.wire.groups[1].revoked, false); assert.equal(x.wire.groups[2].revoked, false);
  } finally { x.dom.window.close(); }
});

test('real UI, WebCrypto identities, signed Pro and two HTTP agents complete a mixed scene with one explicit start', async () => {
  const { createAgent } = await import('../../agent/server.mjs'), { signLicense } = await import('../../agent/test/fixtures/test-issuer.mjs');
  const { generateKeyPairSync } = require('node:crypto'), os = require('node:os');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'launchpad-job-ui-integration-')), agents = [], calls = [], network = [];
  const licenseKeys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }); let x;
  async function wait(check) { for (let i = 0; i < 500; i++) { if (await check()) return; await new Promise(done => setTimeout(done, 5)); } throw new Error('real UI did not settle'); }
  async function start(label) {
    const dir = path.join(dataDir, label);
    const agent = await createAgent({ dataDir: dir, receiveDir: path.join(dir, 'received'), discovery: false, pairCode: '123456',
      licensePublicKeys: { test: licenseKeys.publicKey }, licenseVersion: '1.0.0', sceneTimings: { pollInterval: 5 },
      platform: { system: { os: 'test', name: label }, actions: ['lock'], getAudio: async () => ({ available: false }),
        listInstalledApps: async () => [{ id: 'editor', name: '编辑器', target: '/fixture/editor' }],
        launchApp: async app => { calls.push(label + ':' + app.id); return { mode: 'launched' }; },
        performAction: async type => { calls.push(label + ':' + type); } } });
    agents.push(agent); await new Promise(done => agent.server.listen(0, '127.0.0.1', done));
    const address = `http://127.0.0.1:${agent.server.address().port}`;
    const pair = await (await fetch(address + '/api/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: '123456' }) })).json();
    return { ...pair, address, apps: [{ id: 'editor', name: '编辑器' }] };
  }
  try {
    const source = await start('source'), target = await start('target');
    const claims = { schema: 1, product: 'launchpad-pro', licenseId: 'fixture-license', subjectId: 'fixture-subject', deviceId: 'fixture-controller',
      issuedAt: new Date(Date.now() - 1000).toISOString(), subscriptionUntil: new Date(Date.now() + 86400000).toISOString(), trialUntil: null, fallbackFeatureVersion: null };
    const activated = await fetch(source.address + '/api/license', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + source.token },
      body: JSON.stringify({ controllerId: claims.deviceId, credential: signLicense({ claims, privateKey: licenseKeys.privateKey, keyId: 'test' }) }) });
    assert.equal(activated.status, 200);
    const state = { devices: [source, target], selected: 0, scenes: [{ id: 'work', name: '真实接口模拟平台联调', steps: [
      { type: 'launch', value: 'editor', hostId: source.id }, { type: 'launch', value: 'editor', hostId: target.id }, { type: 'lock', hostId: source.id }] }] };
    const wire = { api: async (endpoint, method = 'GET', payload, host) => {
      network.push({ endpoint, method, payload });
      const response = await fetch(host.address + '/api/' + endpoint, { method, headers: { 'Content-Type': 'application/json', ...(host.token ? { Authorization: 'Bearer ' + host.token } : {}) },
        body: payload === undefined ? undefined : JSON.stringify(payload) });
      const result = await response.json(); if (!response.ok) throw new Error(result.error); return result;
    } };
    x = await setup({ state, wire, realIdentity: true });
    x.click('查看执行范围'); await wait(() => !x.ui.busy); assert.equal(x.error(), '');
    assert.equal(calls.length, 0, 'preview never executes');
    x.acknowledge(); x.click('确认授权并启动'); await wait(() => !x.ui.busy); assert.equal(x.error(), '');
    await wait(async () => {
      await x.ui.refresh();
      return x.root.querySelector('.lp-job-status')?.textContent.includes('已完成');
    });
    assert.deepEqual(calls, ['source:editor', 'target:editor', 'source:lock']);
    assert.equal(network.filter(value => value.endpoint === 'scene-jobs' && value.method === 'POST').length, 1);
    assert.equal(x.state.sceneJobOutbox, null);
    assert(x.saves.some(value => value.sceneJobOutbox?.phase === 'submitting'));
    await wait(async () => {
      const response = await fetch(source.address + '/api/scene-jobs', { headers: { Authorization: 'Bearer ' + source.token } });
      const data = await response.json(); return data.jobs[0].revocation?.revoked.includes(target.id);
    });
    x.click('归档已结束任务'); await wait(() => !x.ui.busy); assert.equal(x.error(), '');
    assert.match(x.root.querySelector('.lp-job-archives').textContent, /导出归档/);
    const original = network.find(value => value.endpoint === 'scene-jobs' && value.method === 'POST').payload;
    const replay = await fetch(source.address + '/api/scene-jobs', { method: 'POST', headers: { Authorization: 'Bearer ' + source.token, 'Content-Type': 'application/json' }, body: JSON.stringify(original) });
    assert.equal(replay.status, 409); assert.deepEqual(calls, ['source:editor', 'target:editor', 'source:lock']);
  } finally {
    x?.dom.window.close();
    for (const agent of agents) {
      await Promise.all([agent.sceneJobs.close(), agent.scenePeer.close()]);
      if (agent.server.listening) await new Promise(done => agent.server.close(done));
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
