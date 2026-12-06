window.createLaunchpadSceneJobs = function (context) {
  'use strict';
  const { root, state, api, devices, device, isDemo, showPreferences, toast } = context;
  const Core = window.LaunchpadWorkspaceCore, terminal = new Set(['succeeded', 'stopped']);
  const copy = value => JSON.parse(JSON.stringify(value));
  const node = (tag, cls, text) => { const value = document.createElement(tag); if (cls) value.className = cls; if (text !== undefined) value.textContent = text; return value; };
  const button = (text, fn) => { const value = node('button', 'lp-localbutton', text); value.type = 'button'; value.addEventListener('click', fn); return value; };
  const field = (text, value) => { const label = node('label', 'lp-field', text); value.setAttribute('aria-label', text); label.append(value); return label; };
  const randomId = () => [...crypto.getRandomValues(new Uint8Array(16))].map(value => value.toString(16).padStart(2, '0')).join('');
  const host = id => devices().find(value => value.id === id);
  const hostName = id => host(id)?.name || '电脑已移除';
  const keyText = key => JSON.stringify(key ? [key.kty, key.crv, key.x, key.y] : null);
  const connectionStamp = value => JSON.stringify([value?.id, value?.address, value?.token, keyText(value?.publicKey)]);
  const statusNames = { queued: '等待执行', running: '执行中', paused: '已暂停', failed: '步骤失败', interrupted: '等待确认', succeeded: '已完成', stopped: '已停止' };
  const stepNames = { pending: '未执行', running: '执行中', succeeded: '成功', failed: '失败', unknown: '未确认', skipped: '已跳过' };
  const tab = button('后台任务', () => {
    for (const value of root.querySelectorAll('[data-pref]')) value.setAttribute('aria-pressed', String(value === tab));
    for (const value of root.querySelectorAll('[data-pref-pane]')) value.hidden = value !== pane;
    updateChoices(); renderPending(); void run(() => refresh(), true);
  });
  tab.dataset.pref = 'scene-jobs'; tab.setAttribute('aria-pressed', 'false'); root.querySelector('[data-pref="about"]').before(tab);
  const pane = node('div', 'lp-jobs-pane'); pane.dataset.prefPane = 'scene-jobs'; pane.hidden = true;
  root.querySelector('[data-pref-pane="about"]').before(pane);
  pane.append(node('h2', '', '电脑后台任务'), node('p', 'lp-note', '把快捷流程交给在线电脑执行，平板切到后台后电脑仍会继续。电脑须保持运行，睡眠、关机或断网可能中断任务。原来的前台快捷流程仍可免费使用。'));
  const picker = node('div', 'lp-jobs-picker'), scenes = node('select'), coordinators = node('select');
  picker.append(field('选择后台快捷流程', scenes), field('接管电脑', coordinators));
  const previewButton = button('查看执行范围', () => void run(preview));
  const previewPanel = node('section', 'lp-job-preview'); previewPanel.hidden = true;
  const previewTitle = node('h3'), previewList = node('ol'), acknowledgement = node('input'); acknowledgement.type = 'checkbox';
  const startButton = button('确认授权并启动', () => void run(start));
  previewPanel.append(previewTitle, previewList, node('p', 'lp-note', '其他电脑仅授权本次任务列出的步骤，每次尝试单独限定，最长四小时；不会把平板的完整配对凭据交给接管电脑。停止不撤销已经完成的动作。'),
    field('我确认以上操作和电脑范围', acknowledgement), startButton);
  const pendingPanel = node('section', 'lp-job-pending'); pendingPanel.setAttribute('role', 'status');
  const historyHead = node('div', 'lp-job-history-head'); historyHead.append(node('h3', '', '电脑上的任务'), button('刷新任务', () => void run(() => refresh(), true)));
  const history = node('div', 'lp-job-history'), notice = node('p', 'lp-note'); notice.setAttribute('role', 'status'); notice.setAttribute('aria-live', 'polite');
  const error = node('p', 'lp-error'); error.setAttribute('role', 'alert');
  pane.append(picker, previewButton, previewPanel, pendingPanel, notice, error, historyHead, history);
  let busy = false, draft = null, choiceStamp = '', readGeneration = 0, lastRefresh = 0, demoMode = isDemo(), demoOutbox = null, outboxError = '', poller, pollingActive = false;
  const cache = new Map(), verified = new Map(), demoJobs = new Map(), archiveCache = new Map();
  const visible = () => !pane.hidden && !root.querySelector('.lp-preferencesview').hidden && !document.hidden && !context.isSuspended?.();
  function foreground() { if (document.hidden || context.isSuspended?.()) throw new Error('请返回前台后继续提交；已接受的电脑任务不受影响'); }
  function outbox() {
    const value = isDemo() ? demoOutbox : state.sceneJobOutbox;
    if (value === undefined || value === null) { outboxError = ''; return null; }
    try {
      if (!value || !['prepared', 'submitting', 'uncertain', 'cancelling'].includes(value.phase) ||
        !/^[a-f0-9]{32}$/.test(value.jobId) || !/^[a-f0-9]{32}$/.test(value.requestId) || !/^[a-f0-9]{32}$/.test(value.cancelId) ||
        typeof value.coordinatorId !== 'string' || !/^[\w-]{1,100}$/.test(value.coordinatorId) ||
        !Array.isArray(value.grants) || value.grants.length > 30 || value.grants.some(item => typeof item.hostId !== 'string' || !/^[\w-]{1,100}$/.test(item.hostId) || !/^[a-f0-9]{32}$/.test(item.requestId)) ||
        typeof value.expiresAt !== 'string' || !Number.isFinite(Date.parse(value.expiresAt))) throw 0;
      const result = { phase: value.phase, jobId: value.jobId, requestId: value.requestId, cancelId: value.cancelId,
        coordinatorId: value.coordinatorId, scene: Core.validateScene(value.scene), expiresAt: value.expiresAt,
        grants: value.grants.map(item => ({ hostId: item.hostId, requestId: item.requestId })) };
      outboxError = ''; return result;
    } catch { outboxError = '本机待提交记录无法读取，原数据已保留。请先在电脑确认任务状态，再联系支持处理；不会自动启动新任务。'; return null; }
  }
  async function persistOutbox(value) {
    if (isDemo()) { demoOutbox = value; return; }
    const previous = state.sceneJobOutbox;
    state.sceneJobOutbox = value;
    try { await context.persistConfirmed(); }
    catch (failure) { state.sceneJobOutbox = previous; throw failure; }
  }
  function describe(step) {
    if (step.type === 'launch') return '打开 ' + (host(step.hostId)?.apps?.find(app => app.id === step.value)?.name || step.label || step.value);
    return ({ lock: '锁定屏幕', wake: '唤醒屏幕', output: '切换声音输出：' + step.value, input: '切换麦克风：' + step.value,
      volume: '设置音量 ' + step.value + '%', micMute: step.value ? '麦克风静音' : '取消麦克风静音', wait: '等待 ' + step.value + ' 秒' })[step.type] || '未知操作';
  }
  function normaliseJob(value) {
    const scene = Core.validateScene(value?.scene);
    if (!/^[a-f0-9]{32}$/.test(value.id) || !Object.hasOwn(statusNames, value.status) || !Array.isArray(value.steps) || value.steps.length !== scene.steps.length ||
      !Number.isInteger(value.cursor) || value.cursor < 0 || value.cursor > value.steps.length ||
      value.steps.some(step => !step || !Object.hasOwn(stepNames, step.status) || !Number.isInteger(step.attempts) || step.attempts < 0 || step.attempts > 100 || typeof step.error !== 'string' || step.error.length > 240))
      throw new Error('电脑任务格式无法读取，请更新控制端后重试');
    const result = { id: value.id, scene, status: value.status, cursor: value.cursor, steps: value.steps.map(step => ({ status: step.status, attempts: step.attempts, error: step.error })),
      targets: Array.isArray(value.targets) ? value.targets.slice(0, 30).filter(item => item && typeof item.hostId === 'string').map(item => ({ hostId: item.hostId, expiresAt: item.expiresAt })) : [] };
    if (value.persisted === false) result.persisted = false;
    if (value.revocation) result.revocation = Object.fromEntries(['revoked', 'pending'].map(key => [key, Array.isArray(value.revocation[key]) ? value.revocation[key].slice(0, 30).filter(id => typeof id === 'string') : []]));
    return result;
  }
  function setControls() {
    const pending = outbox();
    for (const value of pane.querySelectorAll('button,input,select')) value.disabled = busy;
    previewButton.disabled = busy || !scenes.value || !coordinators.value || !!pending || !!outboxError;
    startButton.disabled = busy || !draft || !acknowledgement.checked || !!pending || !!outboxError;
    scenes.disabled = coordinators.disabled = busy || !!pending || !!outboxError;
  }
  function invalidate() { draft = null; acknowledgement.checked = false; previewPanel.hidden = true; setControls(); }
  function updateChoices() {
    if (demoMode !== isDemo()) { demoMode = isDemo(); cache.clear(); verified.clear(); demoJobs.clear(); archiveCache.clear(); demoOutbox = null; choiceStamp = ''; invalidate(); }
    const stamp = JSON.stringify([context.workspaceId?.(), state.scenes, devices().map(value => [value.id, value.name])]);
    if (stamp === choiceStamp) return;
    choiceStamp = stamp; const previousScene = scenes.value, previousHost = coordinators.value;
    scenes.replaceChildren(...(state.scenes || []).map(value => { const option = node('option', '', value.name); option.value = value.id; return option; }));
    coordinators.replaceChildren(...devices().map(value => { const option = node('option', '', value.name); option.value = value.id; return option; }));
    if ([...scenes.options].some(value => value.value === previousScene)) scenes.value = previousScene;
    if ([...coordinators.options].some(value => value.value === previousHost)) coordinators.value = previousHost;
    else if (device()) coordinators.value = device().id;
    invalidate();
  }
  async function run(action, safety = false) {
    if (busy) return;
    if (!safety && context.isBusy?.()) { error.textContent = '请先结束当前编辑、传输或前台快捷流程，再启动后台任务。'; return; }
    busy = true; readGeneration++; error.textContent = ''; setControls();
    try { await action(); }
    catch (failure) { error.textContent = failure.message || '任务操作未完成，请刷新电脑状态'; }
    finally { busy = false; renderPending(); renderHistory(); setControls(); updatePolling(); }
  }
  async function verifyHost(value, capability) {
    if (!value) throw new Error('快捷流程使用的电脑已移除，请重新配对或编辑快捷流程');
    if (isDemo()) return;
    if (!value.publicKey) throw new Error(value.name + '缺少配对身份，请更新控制端并重新配对');
    const stamp = connectionStamp(value), challenge = randomId() + randomId();
    const response = await api('info?challenge=' + challenge, 'GET', undefined, { ...value, token: '' });
    if (!await window.LaunchpadConnection.verifyIdentity(value.publicKey, value.id, challenge, response) || !response.capabilities?.includes(capability))
      throw new Error(value.name + '身份无法确认或控制端需要更新');
    if (connectionStamp(host(value.id)) !== stamp) throw new Error('电脑连接已改变，请重新确认范围');
    verified.set(value.id, stamp);
  }
  async function verifyScene(scene, coordinator) {
    await verifyHost(coordinator, 'sceneJobs');
    const targets = [...new Set(scene.steps.filter(step => step.type !== 'wait' && step.hostId !== coordinator.id).map(step => step.hostId))];
    await Promise.all(targets.map(id => verifyHost(host(id), 'sceneDelegation')));
  }
  function assertConnections(scene, coordinator) {
    if (isDemo()) return;
    for (const id of new Set([coordinator.id, ...scene.steps.filter(step => step.type !== 'wait').map(step => step.hostId)]))
      if (verified.get(id) !== connectionStamp(host(id))) throw new Error('电脑连接已改变，请重新确认范围');
  }
  function ensureDraft(reviewed) {
    if (!reviewed || reviewed.workspaceId !== context.workspaceId?.() || scenes.value !== reviewed.scene.id || coordinators.value !== reviewed.coordinatorId ||
      JSON.stringify(Core.validateScene(state.scenes.find(value => value.id === reviewed.scene.id))) !== JSON.stringify(reviewed.scene))
      throw new Error('快捷流程、场景或接管电脑已改变，请重新查看执行范围');
  }
  async function preview() {
    const scene = Core.validateScene(state.scenes.find(value => value.id === scenes.value)), coordinator = host(coordinators.value), workspaceId = context.workspaceId?.();
    await verifyScene(scene, coordinator); foreground();
    draft = { scene, coordinatorId: coordinator.id, workspaceId }; ensureDraft(draft);
    previewTitle.textContent = (isDemo() ? '演示预览 · ' : '') + scene.name + ' → ' + coordinator.name;
    previewList.replaceChildren(...scene.steps.map(step => node('li', '', (step.type === 'wait' ? coordinator.name : hostName(step.hostId)) + ' · ' + describe(step))));
    acknowledgement.checked = false; previewPanel.hidden = false; setControls(); previewPanel.scrollIntoView?.({ block: 'nearest' });
  }
  async function requirePro(coordinator) {
    if(!isDemo()) {const local=await context.localLicense?.();if(local && local.canUsePro!==true)throw new Error('本机当前版本的 Pro 授权不可用；已有配置、查询与停止仍可使用');}
    await verifyHost(coordinator, 'sceneJobs');
    if (!isDemo() && (await api('license', 'GET', undefined, coordinator)).canUsePro !== true) throw new Error('此接管电脑需要当前版本的 Pro 授权；查看任务和停止仍可使用');
  }
  async function collectDelegations(record, attempts) {
    if (isDemo()) return [];
    const coordinator = host(record.coordinatorId), results = [];
    for (const entry of record.grants) {
      foreground(); const target = host(entry.hostId); if (!target) throw new Error('目标电脑已移除');
      assertConnections(record.scene, coordinator);
      const scope = record.scene.steps.flatMap((step, index) => step.hostId === entry.hostId && step.type !== 'wait' ?
        [{ index, attempt: attempts?.[index] || 1, step }] : []);
      const result = await api('scene-grants', 'POST', { requestId: entry.requestId, jobId: record.jobId, coordinatorId: coordinator.id,
        coordinatorKey: coordinator.publicKey, expiresAt: record.expiresAt, scope }, target);
      results.push({ address: target.address, publicKey: target.publicKey, credential: result.credential,...(target.httpsRequired===true?{httpsRequired:true}:{}) });
    }
    return results;
  }
  function putJob(coordinatorId, job) {
    job = normaliseJob(job);
    const existing = cache.get(coordinatorId) || { jobs: [], error: '' };
    existing.jobs = [job, ...existing.jobs.filter(value => value.id !== job.id)]; existing.error = ''; cache.set(coordinatorId, existing);
  }
  async function submit(record) {
    const coordinator = host(record.coordinatorId); await requirePro(coordinator); await verifyScene(record.scene, coordinator); foreground();
    // A resumed preparation can renew finite grants without changing its durable job/start IDs.
    record = { ...record, phase: 'prepared', expiresAt: new Date(Date.now() + 2 * 3600000).toISOString(),
      grants: record.grants.map(value => ({ hostId: value.hostId, requestId: randomId() })) };
    await persistOutbox(record);
    const delegations = await collectDelegations(record);
    foreground(); await verifyScene(record.scene, coordinator); foreground();
    await persistOutbox({ ...record, phase: 'submitting' });
    foreground(); assertConnections(record.scene, coordinator);
    let result;
    if (isDemo()) {
      const job = { id: record.jobId, scene: record.scene, status: 'succeeded', cursor: record.scene.steps.length,
        steps: record.scene.steps.map(() => ({ status: 'succeeded', attempts: 1, error: '' })), targets: [], createdAt: new Date().toISOString() };
      demoJobs.set(coordinator.id, [job, ...(demoJobs.get(coordinator.id) || [])]); result = { job };
    } else {
      try { result = await api('scene-jobs', 'POST', { jobId: record.jobId, requestId: record.requestId, scene: record.scene, delegations }, coordinator); }
      catch {
        await persistOutbox({ ...record, phase: 'uncertain' });
        throw new Error('提交结果未确认。请查询或重试同一任务，也可停止此待提交任务；不会自动另起一个任务。');
      }
    }
    if (result.job?.id !== record.jobId) throw new Error('任务接收回执不匹配，请先查询原任务');
    putJob(coordinator.id, result.job); invalidate();
    try { await persistOutbox(null); }
    catch { throw new Error('电脑已接受任务，但本机提示尚未清除。可查询和停止已有任务，请勿重新创建。'); }
    notice.textContent = isDemo() ? '演示任务已完成，没有连接电脑、执行系统操作或改写真正配置。' : '电脑已接受任务。平板退出前台不会停止已接受的任务。';
    toast(isDemo() ? '演示完成，未执行真实操作' : '电脑已接管快捷流程', 'success');
  }
  async function start() {
    const reviewed = draft; ensureDraft(reviewed);
    if (!acknowledgement.checked || outbox() || outboxError) throw new Error('请先确认范围并处理待提交记录');
    await requirePro(host(reviewed.coordinatorId)); foreground(); ensureDraft(reviewed);
    const record = { phase: 'prepared', jobId: randomId(), requestId: randomId(), cancelId: randomId(), coordinatorId: reviewed.coordinatorId, scene: copy(reviewed.scene),
      expiresAt: new Date(Date.now() + 2 * 3600000).toISOString(),
      grants: [...new Set(reviewed.scene.steps.filter(step => step.type !== 'wait' && step.hostId !== reviewed.coordinatorId).map(step => step.hostId))].map(hostId => ({ hostId, requestId: randomId() })) };
    await persistOutbox(record); await submit(record);
  }
  async function resolvePending(retry) {
    const record = outbox(); if (!record) throw new Error(outboxError || '没有待提交任务');
    if (record.phase === 'cancelling') return cancelPending();
    const coordinator = host(record.coordinatorId); await verifyHost(coordinator, 'sceneJobs');
    try {
      const result = isDemo() ? { job: (demoJobs.get(coordinator.id) || []).find(value => value.id === record.jobId) } : await api('scene-jobs/' + record.jobId, 'GET', undefined, coordinator);
      if (!result.job) throw new Error('任务不存在或不属于此设备');
      putJob(coordinator.id, result.job); await persistOutbox(null); notice.textContent = '已找到原任务，未重复提交。'; return;
    } catch (failure) { if (!/^任务不存在或不属于此设备$/.test(failure.message)) throw failure; }
    if (!retry) { notice.textContent = '接管电脑尚未记录此任务。可重试同一任务，或停止它以阻止迟到提交。'; return; }
    if (!window.confirm(`继续提交“${record.scene.name}”到“${coordinator.name}”？将保持原任务编号与原步骤副本。`)) return;
    await submit(record);
  }
  async function cancelPending() {
    const record = outbox(); if (!record) return;
    const coordinator = host(record.coordinatorId); await verifyHost(coordinator, 'sceneJobs'); foreground();
    await persistOutbox({ ...record, phase: 'cancelling' });
    let pendingTargets = [];
    if (!isDemo()) {
      const result = await api('scene-jobs/cancel', 'POST', { jobId: record.jobId, requestId: record.cancelId }, coordinator);
      if (result.cancelled !== true) throw new Error('取消尚未确认，请重试停止原任务');
      if (result.job) putJob(coordinator.id, result.job);
      const cleanup = await Promise.allSettled(record.grants.map(async entry => {
        const target = host(entry.hostId); if (!target) throw new Error('目标电脑已移除');
        const result = await api('scene-grants', 'GET', undefined, target);
        for (const value of result.grants || []) if (value.credential?.payload.jobId === record.jobId && value.credential.payload.coordinatorId === coordinator.id)
          await api('scene-grants/' + value.credential.payload.id, 'DELETE', undefined, target);
      }));
      pendingTargets = record.grants.filter((_, index) => cleanup[index].status === 'rejected').map(entry => hostName(entry.hostId));
    }
    await persistOutbox(null); notice.textContent = '接管电脑已确认取消，迟到的原提交不会执行。已经完成的操作不会撤销。' +
      (pendingTargets.length ? ' 以下电脑尚未确认范围撤销：' + pendingTargets.join('、') + '；未撤销的范围仍受原有效期限制。' : '');
  }
  function renderPending() {
    const record = outbox(); pendingPanel.replaceChildren(); pendingPanel.hidden = !record && !outboxError;
    if (outboxError) { pendingPanel.append(node('p', 'lp-error', outboxError)); return; }
    if (!record) return;
    pendingPanel.append(node('h3', '', record.phase === 'cancelling' ? '正在确认取消' : '待确认的提交'), node('p', '', `${record.scene.name} → ${hostName(record.coordinatorId)}`),
      node('p', 'lp-note', '提交可能已经到达电脑。先找回原任务，不另起重复任务。'),
      button('查询原任务', () => void run(() => resolvePending(false), true)), button(record.phase === 'cancelling' ? '重试停止原任务' : '重试同一任务', () => void run(() => resolvePending(true), true)),
      button('停止此待提交任务', () => void run(cancelPending, true)));
  }
  async function act(coordinatorId, job, action) {
    const coordinator = host(coordinatorId); await verifyHost(coordinator, 'sceneJobs'); foreground();
    const step = job.steps[job.cursor], payload = { action, requestId: randomId(), expectedCursor: job.cursor, expectedAttempt: step?.attempts || 0 };
    if (action === 'retry') {
      if (!window.confirm(`“${describe(job.scene.steps[job.cursor])}”可能已经生效。确认允许重复执行此步骤？`)) return;
      payload.confirmRepeat = true;
    }
    if (action === 'skip' && !window.confirm('跳过这个失败或未确认的步骤，并继续后续操作？')) return;
    if (['resume', 'retry', 'skip'].includes(action)) {
      await requirePro(coordinator); await verifyScene(job.scene, coordinator); foreground();
      const remaining = job.scene.steps.filter((value, index) => index >= job.cursor + (action === 'skip' ? 1 : 0) && value.type !== 'wait' && value.hostId !== coordinatorId);
      if (remaining.length) {
        const attempts = Object.fromEntries(job.steps.map((value, index) => [index, index >= job.cursor ? value.attempts + 1 : Math.max(1, value.attempts)]));
        const record = { jobId: job.id, coordinatorId, scene: job.scene, expiresAt: new Date(Date.now() + 2 * 3600000).toISOString(),
          grants: [...new Set(remaining.map(value => value.hostId))].map(hostId => ({ hostId, requestId: randomId() })) };
        payload.delegations = await collectDelegations(record, attempts);
      }
    }
    foreground();
    let result;
    if (isDemo()) result = { job: { ...job, status: action === 'stop' ? 'stopped' : job.status } };
    else result = await api('scene-jobs/' + job.id, 'POST', payload, coordinator);
    putJob(coordinatorId, result.job); notice.textContent = action === 'stop' ? '停止请求已确认。当前已进入系统的操作可能仍会完成。' : '任务状态已更新。';
  }
  async function loadArchives(coordinatorId, moreKind) {
    const coordinator = host(coordinatorId); await verifyHost(coordinator, 'sceneHistory');
    const entry = archiveCache.get(coordinatorId) || {};
    for (const kind of moreKind ? [moreKind] : ['tasks', 'delegations']) {
      const previous = entry[kind], before = moreKind ? previous?.next : '';
      if (moreKind && !before) continue;
      const result = isDemo() ? { archives: [], next: null } : await api('scene-history?kind=' + kind + (before ? '&before=' + before : ''), 'GET', undefined, coordinator);
      if (!Array.isArray(result.archives) || result.archives.length > 20) throw new Error('历史列表无法读取');
      entry[kind] = { archives: [...(moreKind ? previous?.archives || [] : []), ...result.archives], next: result.next };
    }
    archiveCache.set(coordinatorId, entry);
  }
  async function exportArchive(coordinatorId, kind, id) {
    const coordinator = host(coordinatorId); await verifyHost(coordinator, 'sceneHistory'); foreground();
    const data = await api('scene-history/' + id + '?kind=' + kind, 'GET', undefined, coordinator), text = JSON.stringify(data, null, 2);
    const name = `launchpad-${kind}-history-${id.slice(0, 8)}.json`;
    if (context.exportArchive) await context.exportArchive(name, text);
    else {
      if (context.isNative) throw new Error('请更新平板端后使用历史导出');
      const url = URL.createObjectURL(new Blob([text], { type: 'application/json' })), link = node('a'); link.href = url; link.download = name; document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    notice.textContent = '已打开归档导出；电脑上的原始归档仍然保留。';
  }
  async function archiveTasks(coordinatorId) {
    const coordinator = host(coordinatorId); await verifyHost(coordinator, 'sceneHistory'); foreground();
    await refresh();
    if (cache.get(coordinatorId)?.error) throw new Error('电脑当前状态无法确认，请恢复连接后再归档');
    const ids = (cache.get(coordinatorId)?.jobs || []).filter(job => terminal.has(job.status) && job.steps.every(step => step.status !== 'running') &&
      (!job.targets.length || job.revocation && !job.revocation.pending.length || job.targets.every(value => Date.parse(value.expiresAt) <= Date.now()))).map(job => job.id);
    if (!ids.length) { notice.textContent = '此电脑没有可归档的已结束任务；执行中或尚未确认撤销范围的记录会保留。'; return; }
    if (!window.confirm(`把“${coordinator.name}”的 ${ids.length} 个已结束任务归档到电脑？完整记录会保留，旧编号不会重新执行。`)) return;
    if (isDemo()) { demoJobs.set(coordinatorId, (demoJobs.get(coordinatorId) || []).filter(job => !ids.includes(job.id))); }
    else for (let index = 0; index < ids.length; index += 10) {
      foreground(); await api('scene-jobs/archive', 'POST', { requestId: randomId(), ids: ids.slice(index, index + 10) }, coordinator);
    }
    await refresh(); await loadArchives(coordinatorId); notice.textContent = isDemo() ? '演示记录已从当前列表归档，未写入真实电脑。' : '已结束任务已归档到电脑，当前列表空间已释放。';
  }
  async function archiveScopes(coordinatorId, expired) {
    const coordinator = host(coordinatorId); await verifyHost(coordinator, 'sceneHistory'); foreground();
    if (isDemo()) { notice.textContent = '演示模式没有真实的执行委托需要整理。'; return; }
    const result = await api('scene-grants/summary', 'GET', undefined, coordinator);
    if (result.error) throw new Error(result.error);
    const groups = (result.groups || []).filter(value => value.owned && !value.running && (expired ? value.expired : value.revoked));
    if (!groups.length) { notice.textContent = '没有可整理的' + (expired ? '过期' : '已撤销') + '范围，执行中的步骤会保留。'; return; }
    if (!window.confirm(`将 ${groups.length} 个任务的范围及回执归档到“${coordinator.name}”？${expired ? '过期任务将撤销，之后需新建任务，不能再用旧编号继续。' : '完整记录保留在电脑，不会重新执行旧范围。'}`)) return;
    if (expired) for (const value of groups) { foreground(); await api('scene-grants/' + value.id, 'DELETE', undefined, coordinator); }
    for (let index = 0; index < groups.length; index += 10) { foreground(); await api('scene-grants/archive', 'POST', { requestId: randomId(), ids: groups.slice(index, index + 10).map(value => value.id) }, coordinator); }
    await loadArchives(coordinatorId); notice.textContent = '范围与执行回执已归档，旧任务不会重新获得执行权限。';
  }
  function renderHistory() {
    const focused = history.contains(document.activeElement) ? document.activeElement : null;
    const focusKey = focused?.dataset.jobAction;
    history.replaceChildren();
    for (const value of devices()) {
      const entry = cache.get(value.id), section = node('section', 'lp-job-host');
      section.append(node('h4', '', value.name));
      if (!entry) section.append(node('p', 'lp-note', '尚未读取任务。'));
      const maintenance = node('div', 'lp-job-actions');
      maintenance.append(button('归档已结束任务', () => void run(() => archiveTasks(value.id), true)), button('归档已撤销范围', () => void run(() => archiveScopes(value.id, false), true)),
        button('整理已过期范围', () => void run(() => archiveScopes(value.id, true), true)), button('查看电脑归档', () => void run(() => loadArchives(value.id), true))); section.append(maintenance);
      const saved = archiveCache.get(value.id);
      if (saved) for (const kind of ['tasks', 'delegations']) {
        const records = saved[kind]; if (!records) continue;
        const archives = node('section', 'lp-job-archives'); archives.append(node('h4', '', kind === 'tasks' ? '任务归档' : '范围与回执归档'));
        if (!records.archives.length) archives.append(node('p', 'lp-note', '还没有归档记录。'));
        for (const record of records.archives) {
          const row = node('div', 'lp-job-archive-row'); row.append(node('span', '', new Date(record.at).toLocaleString() + ' · ' + Math.max(1, Math.ceil(record.bytes / 1024)) + ' KB'), button('导出归档', () => void run(() => exportArchive(value.id, kind, record.id), true))); archives.append(row);
        }
        if (records.next) archives.append(button('更多归档', () => void run(() => loadArchives(value.id, kind), true)));
        section.append(archives);
      }
      if (entry?.error) section.append(node('p', 'lp-error', entry.error + ' · 下方为上次状态，不能据此判断电脑仍在执行。'));
      const jobs = (entry?.jobs || []).slice().sort((a, b) => Number(terminal.has(a.status)) - Number(terminal.has(b.status))).slice(0, 20);
      if (entry && !entry.error && !jobs.length) section.append(node('p', 'lp-note', '此电脑还没有后台任务。'));
      for (const job of jobs) {
        const card = node('article', 'lp-job-card'); card.dataset.jobId = job.id;
        card.append(node('h4', '', job.scene.name), node('p', 'lp-job-status', (isDemo() ? '演示 · ' : '') + (statusNames[job.status] || '未知状态') + ` · ${job.cursor}/${job.steps.length} 步`));
        const list = node('ol');
        job.scene.steps.forEach((step, index) => {
          const item = node('li', '', `${step.type === 'wait' ? value.name : hostName(step.hostId)} · ${describe(step)} · ${stepNames[job.steps[index]?.status] || '未知'}`);
          if (job.steps[index]?.error) item.append(node('p', 'lp-error', job.steps[index].error));
          list.append(item);
        }); card.append(list);
        const controls = node('div', 'lp-job-actions');
        const add = (label, action) => { const valueButton = button(label, () => void run(() => act(value.id, copy(job), action), true)); valueButton.dataset.jobAction = `${value.id}:${job.id}:${action}`; controls.append(valueButton); };
        if (['queued', 'running'].includes(job.status)) add('暂停', 'pause');
        if (['paused', 'interrupted'].includes(job.status) && !['running', 'failed', 'unknown'].includes(job.steps[job.cursor]?.status)) add('继续', 'resume');
        if (['failed', 'unknown'].includes(job.steps[job.cursor]?.status) && !terminal.has(job.status)) {
          if (job.steps[job.cursor].status === 'unknown' && job.scene.steps[job.cursor].hostId !== value.id && job.scene.steps[job.cursor].type !== 'wait') add('查询执行回执', 'reconcile');
          add('确认后重试', 'retry'); add('跳过并继续', 'skip');
        }
        if (!terminal.has(job.status)) add('停止任务', 'stop');
        if (job.revocation?.pending?.length) { card.append(node('p', 'lp-note', '部分电脑尚未确认授权撤销：' + job.revocation.pending.map(hostName).join('、') + '。范围到期后不可执行新步骤。')); add('重试撤销授权', 'stop'); }
        if (job.persisted === false) card.append(node('p', 'lp-error', '停止仅在当前进程生效，任务文件未能写入；请在电脑检查存储。'));
        card.append(controls); section.append(card);
      }
      if ((entry?.jobs.length || 0) > 20) section.append(node('p', 'lp-note', '这里只显示未结束任务及最近 20 个记录；完整历史保留在电脑。'));
      history.append(section);
    }
    if (!devices().length) history.append(node('p', 'lp-note', '先配对电脑，再查看和管理后台任务。'));
    if (focusKey) [...history.querySelectorAll('button')].find(value => value.dataset.jobAction === focusKey)?.focus({ preventScroll: true });
  }
  async function refresh() {
    const generation = ++readGeneration, targets = devices().slice(); lastRefresh = Date.now();
    await Promise.all(targets.map(async value => {
      const stamp = connectionStamp(value);
      try {
        if (!isDemo() && verified.get(value.id) !== stamp) await verifyHost(value, 'sceneJobs');
        const result = isDemo() ? { jobs: demoJobs.get(value.id) || [], error: '' } : await api('scene-jobs', 'GET', undefined, value);
        if (!Array.isArray(result.jobs) || result.jobs.length > 200) throw new Error('电脑任务格式无法读取');
        const jobs = result.jobs.map(normaliseJob);
        if (generation === readGeneration && connectionStamp(host(value.id)) === stamp) cache.set(value.id, { jobs, error: result.error || '' });
      } catch (failure) {
        if (generation === readGeneration && connectionStamp(host(value.id)) === stamp) cache.set(value.id, { jobs: cache.get(value.id)?.jobs || [], error: failure.message });
      }
    }));
    if (generation !== readGeneration) return;
    renderHistory(); updatePolling();
  }
  function updatePolling() {
    const active = !!outbox() || [...cache.values()].some(value => value.jobs.some(job => ['queued', 'running'].includes(job.status) || (terminal.has(job.status) && job.targets?.length && !job.revocation)));
    if (visible() && active) {
      if (!pollingActive) {
        if (!poller && context.power) poller = context.power.schedule(3000, () => { if (!visible()) { poller?.pause(); pollingActive = false; return; } return !busy ? refresh() : undefined; });
        else poller?.resume();
        pollingActive = true;
      }
    } else { poller?.pause(); pollingActive = false; }
  }
  scenes.addEventListener('change', invalidate); coordinators.addEventListener('change', invalidate); acknowledgement.addEventListener('change', setControls);
  document.addEventListener('visibilitychange', () => { if (document.hidden) { poller?.pause(); pollingActive = false; } else update(); });
  function update() {
    updateChoices(); renderPending(); setControls(); updatePolling();
    if (visible() && !busy && Date.now() - lastRefresh > 12000) void run(() => refresh(), true);
  }
  updateChoices(); renderPending(); renderHistory(); setControls();
  return { open() { showPreferences(); tab.click(); }, update, refresh, suspend() { poller?.pause(); pollingActive = false; }, get busy() { return busy; } };
};
