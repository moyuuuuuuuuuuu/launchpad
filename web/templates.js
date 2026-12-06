window.createLaunchpadTemplates = function (context) {
  'use strict';
  const { root, state, devices, device, api, isDemo, toast, showPreferences, openScenes, isBusy } = context;
  const Core = window.LaunchpadTemplateCore;
  const node = (tag, cls, text) => { const element = document.createElement(tag); if (cls) element.className = cls; if (text !== undefined) element.textContent = text; return element; };
  const button = (label, action) => { const element = node('button', 'lp-localbutton', label); element.type = 'button'; element.addEventListener('click', action); return element; };
  const field = (label, input) => { const element = node('label', 'lp-field', label); input.setAttribute('aria-label', label); element.append(input); return element; };
  const tab = button('模板', () => {
    for (const other of root.querySelectorAll('[data-pref]')) other.setAttribute('aria-pressed', String(other === tab));
    for (const other of root.querySelectorAll('[data-pref-pane]')) other.hidden = other !== pane;
  });
  tab.dataset.pref = 'templates'; tab.setAttribute('aria-pressed', 'false'); root.querySelector('[data-pref="about"]').before(tab);
  const pane = node('div', 'lp-templates-pane'); pane.dataset.prefPane = 'templates'; pane.hidden = true;
  root.querySelector('[data-pref-pane="about"]').before(pane);
  pane.append(node('h2', '', '工作流模板'), node('p', 'lp-note', '先映射你的电脑、应用与声音设备，再预览和保存。模板可免费预览，保存需要 Pro；已保存的普通快捷流程在订阅到期后仍会保留。'));
  pane.append(button('查看已保存快捷流程', () => openScenes()));
  const catalog = node('div', 'lp-template-catalog');
  for (const template of Core.list()) {
    const card = node('section', 'lp-template-card');
    card.append(node('h3', '', template.name), node('p', 'lp-note', template.description), button('配置' + template.name, () => void choose(template.id)));
    catalog.append(card);
  }
  pane.append(catalog);
  const wizard = node('section', 'lp-template-wizard'); wizard.hidden = true;
  const title = node('h3'), sceneName = node('input'); sceneName.maxLength = 80;
  const hostFields = node('div', 'lp-template-fields'), targetFields = node('div', 'lp-template-fields'), audioFields = node('div', 'lp-template-fields');
  const readButton = button('刷新电脑配置', () => void task(readTargets));
  const sourceNote = node('p', 'lp-note'); sourceNote.setAttribute('role', 'status'); sourceNote.setAttribute('aria-live', 'polite');
  const registration = node('details', 'lp-template-register');
  registration.append(node('summary', '', '列表中没有需要的应用、文件夹或网站？'));
  const registrationSlot = node('select'), shortcutName = node('input'), shortcutPath = node('input');
  shortcutName.maxLength = 80; shortcutPath.maxLength = 2048; shortcutPath.autocomplete = 'off';
  const registrationNote = node('p', 'lp-note');
  registration.append(field('要登记的模板位置', registrationSlot), field('入口名称', shortcutName), field('入口路径或网址', shortcutPath), registrationNote,
    button('登记入口并选中', () => void task(registerShortcut)), node('p', 'lp-note', '只在所选电脑登记快捷入口，不会打开应用、路径或执行快捷流程。'));
  const previewButton = button('预览步骤', () => void task(preview));
  const previewPanel = node('section', 'lp-template-preview'); previewPanel.hidden = true;
  const previewTitle = node('h3', '', '确认将要保存的步骤'), stepList = node('ol'), skipped = node('p', 'lp-note');
  const saveButton = button('保存到当前场景', () => void task(deploy));
  previewPanel.append(previewTitle, stepList, skipped, node('p', 'lp-note', '保存只添加快捷流程，不执行任何步骤。运行前仍可在快捷流程编辑器调整。'), saveButton);
  const success = node('p', 'lp-template-success'); success.setAttribute('role', 'status');
  const openButton = button('打开快捷流程管理', () => openScenes()); openButton.hidden = true;
  const error = node('p', 'lp-error'); error.setAttribute('role', 'alert');
  wizard.append(title, field('生成的快捷流程名称', sceneName), hostFields, readButton, sourceNote, targetFields, audioFields, registration,
    previewButton, previewPanel, success, openButton, error); pane.append(wizard);
  let selected = null, mapping = null, snapshot = null, draft = null, busy = false;
  const demoExtras = new Map();
  function invalidate() { draft = null; previewPanel.hidden = true; saveButton.disabled = true; success.textContent = ''; openButton.hidden = true; }
  function controls() {
    for (const control of pane.querySelectorAll('button,input,select')) control.disabled = busy || control.dataset.unavailable === 'true';
    saveButton.disabled = busy || !draft;
    readButton.disabled = busy || !selected || !mapping?.hosts.primary;
    previewButton.disabled = busy || !selected || !snapshot;
  }
  async function task(action) {
    if (busy) return;
    if (isBusy()) { error.textContent = '请先结束当前快捷流程、传输或编辑操作，再部署模板。'; return; }
    busy = true; error.textContent = ''; controls();
    try { await action(); }
    catch (failure) { error.textContent = failure.message || '模板操作失败，已有配置保持不变'; }
    finally { busy = false; controls(); }
  }
  function select(entries, value, onChange, unavailable = false) {
    const element = node('select');
    for (const [id, label] of entries) { const option = node('option', '', label); option.value = id; element.append(option); }
    if (value && !entries.some(([id]) => id === value)) {
      const old = node('option', '', '已失效，请重新选择'); old.value = value; old.disabled = true; element.append(old);
    }
    element.value = value ?? ''; element.dataset.unavailable = String(unavailable);
    element.addEventListener('change', () => { onChange(element.value); invalidate(); });
    return element;
  }
  function renderFields() {
    if (!selected) return;
    hostFields.replaceChildren(); targetFields.replaceChildren(); audioFields.replaceChildren();
    for (const slot of selected.hosts) {
      const choices = [['', slot.required ? '请选择电脑' : '不使用辅助电脑'], ...devices().map(host => [host.id, host.name])];
      hostFields.append(field(slot.label + (slot.required ? '（必选）' : '（可选）'), select(choices, mapping.hosts[slot.key], value => {
        mapping.hosts[slot.key] = value || null;
        for (const target of selected.targets.filter(target => target.host === slot.key)) delete mapping.targets[target.key];
        for (const audio of selected.audio.filter(audio => audio.host === slot.key)) delete mapping.audio[audio.key];
        if (slot.key === 'primary') mapping.options = {};
        snapshot = null; invalidate(); renderFields(); void task(readTargets);
      })));
    }
    for (const slot of selected.targets) {
      const hostId = mapping.hosts[slot.host], apps = snapshot?.catalogs[hostId] || [];
      const entries = apps.filter(app => app && typeof app.id === 'string' && /^[\w.-]{1,160}$/.test(app.id) &&
        Core.targetKind(app) === slot.kind).map(app => [app.id, String(app.name || slot.label)]);
      const targetField = field(slot.label + (slot.required ? '（必选）' : '（可跳过）'), select(
        [['', slot.required ? '请选择' : '跳过'], ...entries], mapping.targets[slot.key], value => { mapping.targets[slot.key] = value || null; }, !hostId || !snapshot?.hosts.find(host => host.id === hostId)?.online));
      if (!entries.length && Array.isArray(snapshot?.catalogs[hostId])) {
        const message = slot.kind === 'app' ? '此电脑未读到可用应用，请刷新电脑配置，或在下方登记应用路径。' :
          `此电脑尚未登记${slot.kind === 'folder' ? '文件夹' : '网站'}，可在下方“列表中没有需要的应用、文件夹或网站？”中登记，也可跳过。`;
        targetField.append(node('span', 'lp-note', message));
      }
      targetFields.append(targetField);
    }
    for (const slot of selected.audio) {
      const hostId = mapping.hosts[slot.host], list = snapshot?.audio[hostId]?.[slot.type === 'output' ? 'outputs' : 'inputs'] || [];
      audioFields.append(field(slot.label, select([['', '保持当前设置'], ...list.map(item => [item.id, item.name])], mapping.audio[slot.key], value => { mapping.audio[slot.key] = value || null; }, !list.length)));
    }
    if (selected.options.includes('volume')) {
      const enabled = node('input'); enabled.type = 'checkbox'; enabled.checked = mapping.options.volume !== undefined && mapping.options.volume !== null;
      enabled.dataset.unavailable = String(snapshot?.hosts.find(host => host.id === mapping.hosts.primary)?.volumeAvailable !== true);
      const label = field('设置系统音量（默认保持当前）', enabled), volume = node('input'); volume.type = 'number'; volume.min = '0'; volume.max = '100'; volume.value = mapping.options.volume ?? 35;
      volume.setAttribute('aria-label', '模板音量'); volume.dataset.unavailable = String(!enabled.checked || enabled.dataset.unavailable === 'true');
      enabled.addEventListener('change', () => { mapping.options.volume = enabled.checked ? volume.value === '' ? NaN : Number(volume.value) : null; volume.dataset.unavailable = String(!enabled.checked); invalidate(); controls(); });
      volume.addEventListener('input', () => { mapping.options.volume = volume.value === '' ? NaN : Number(volume.value); invalidate(); });
      audioFields.append(label, field('模板音量', volume));
    }
    if (selected.options.includes('micMute')) {
      const available = snapshot?.audio[mapping.hosts.primary]?.microphone?.available === true;
      audioFields.append(field('麦克风状态', select([['', '保持当前状态'], ['mute', '静音'], ['unmute', '取消静音']], mapping.options.micMute === true ? 'mute' : mapping.options.micMute === false ? 'unmute' : '', value => { mapping.options.micMute = value === '' ? null : value === 'mute'; }, !available)));
    }
    registrationSlot.replaceChildren();
    for (const slot of selected.targets) { const option = node('option', '', slot.label); option.value = slot.key; registrationSlot.append(option); }
    updateRegistration(); controls();
  }
  function updateRegistration() {
    const slot = selected?.targets.find(slot => slot.key === registrationSlot.value);
    const host = devices().find(host => host.id === mapping?.hosts[slot?.host]);
    registrationNote.textContent = host ? `入口将登记到“${host.name}”，用于“${slot.label}”。` : '请先为该位置选择已配对电脑。';
    shortcutPath.placeholder = slot?.kind === 'website' ? 'https://example.com' : host?.os === 'windows' ? '该电脑上的完整 Windows 路径' : '该电脑上的完整路径';
  }
  registrationSlot.addEventListener('change', updateRegistration);
  sceneName.addEventListener('input', invalidate);
  function demoCatalog(host) {
    return [...new Map([...(host.apps || []), { id: 'demo-editor', name: '工作应用（演示）' }, { id: 'demo-browser', name: '浏览器（演示）' },
      { id: 'demo-meeting', name: '会议应用（演示）' }, { id: 'demo-notes', name: '笔记应用（演示）' }, { id: 'demo-game', name: '游戏启动器（演示）' },
      { id: 'demo-voice', name: '语音应用（演示）' }, { id: 'demo-folder', name: '资料文件夹（演示）', kind: 'folder' },
      { id: 'demo-site', name: '文档网站（演示）', kind: 'website' }, ...(demoExtras.get(host.id) || [])].map(app => [app.id, app])).values()];
  }
  async function fetchSnapshot() {
    const paired = devices().slice(), ids = [...new Set(Object.values(mapping.hosts).filter(Boolean))];
    const data = { hosts: paired.map(host => ({ id: host.id, name: host.name, online: false, volumeAvailable: false })), catalogs: {}, audio: {}, problems: [] };
    await Promise.all(ids.map(async id => {
      const host = paired.find(host => host.id === id); if (!host) { data.problems.push('映射电脑已经移除，请重新选择'); return; }
      const status = data.hosts.find(item => item.id === id);
      try {
        if (isDemo()) {
          Object.assign(status, { online: true, volumeAvailable: true }); data.catalogs[id] = demoCatalog(host);
          data.audio[id] = { outputs: [{ id: 'demo-headphones', name: '耳机（演示）' }], inputs: [{ id: 'demo-mic', name: '麦克风（演示）' }], microphone: { available: true } }; return;
        }
        const info = await api('status', 'GET', undefined, host);
        if (info.id !== host.id) throw new Error('电脑身份不匹配');
        Object.assign(status, { online: true, volumeAvailable: info.audio?.available === true });
        const results = await Promise.allSettled([api('apps?refresh=1', 'GET', undefined, host), api('audio-devices', 'GET', undefined, host)]);
        if (results[0].status === 'fulfilled' && Array.isArray(results[0].value.apps)) data.catalogs[id] = results[0].value.apps;
        else data.problems.push(`${host.name}的应用列表读取失败，请刷新`);
        if (results[1].status === 'fulfilled') data.audio[id] = results[1].value;
        else data.problems.push(`${host.name}的声音设备暂不可读，可以保持当前设置`);
      } catch { data.problems.push(`${host.name}离线、连接失败或身份不匹配`); }
    }));
    return data;
  }
  async function readTargets() {
    invalidate(); sourceNote.textContent = '正在读取电脑配置…'; snapshot = await fetchSnapshot();
    sourceNote.textContent = (isDemo() ? '演示模式 · 使用示例电脑配置。' : '') + (snapshot.problems.length ? snapshot.problems.join('；') : '电脑配置已读取。请选择具体应用，可选操作可以跳过。');
    renderFields();
  }
  async function choose(id) {
    if (busy) return;
    selected = Core.get(id); mapping = { hosts: { primary: device()?.id || devices()[0]?.id || null }, targets: {}, audio: {}, options: {} };
    for (const host of selected.hosts) if (!(host.key in mapping.hosts)) mapping.hosts[host.key] = null;
    let name = selected.name, suffix = 2; while (state.scenes.some(scene => scene.name === name)) name = `${selected.name} (${suffix++})`;
    title.textContent = '配置：' + selected.name; sceneName.value = name; wizard.hidden = false; snapshot = null; invalidate(); renderFields();
    wizard.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
    await task(readTargets);
  }
  function showPreview(result, workspaceId) {
    const workspace = context.workspaceModel()?.list().find(item => item.id === workspaceId);
    draft = { ...result, templateId: selected.id, mapping: JSON.parse(JSON.stringify(mapping)), workspaceId };
    previewTitle.textContent = `将保存到“${workspace?.name || '当前场景'}”：${result.scene.name}`;
    stepList.replaceChildren();
    for (const step of result.scene.steps) stepList.append(node('li', '', `${snapshot.hosts.find(host => host.id === step.hostId)?.name || '目标电脑'} · ${step.label}`));
    skipped.textContent = result.skipped.length ? '已跳过：' + result.skipped.join('、') : '所有已配置操作均列在上方。';
    previewPanel.hidden = false; controls();
    previewPanel.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
  }
  async function preview() {
    invalidate();
    const model = context.workspaceModel(); if (!model) throw new Error('场景配置暂不可用，请先恢复配置');
    const workspaceId = model.activeId; snapshot = await fetchSnapshot();
    const result = Core.buildScene(selected.id, mapping, { ...snapshot, name: sceneName.value });
    if (model.activeId !== workspaceId) throw new Error('当前场景已改变，请重新预览');
    showPreview(result, workspaceId);
  }
  async function deploy() {
    const reviewed = draft; if (!reviewed) throw new Error('请先预览步骤');
    const model = context.workspaceModel(); if (!model || model.activeId !== reviewed.workspaceId) { invalidate(); throw new Error('当前场景已改变，请重新预览后保存'); }
    const demo = isDemo(), connection = () => {const host=device();return JSON.stringify(host&&[host.id,host.address,host.token,host.deviceId,host.publicKey]);}, stamp = connection();
    const guard = () => {if (draft!==reviewed||context.workspaceModel()!==model||model.activeId!==reviewed.workspaceId||isDemo()!==demo||context.isSuspended?.()||connection()!==stamp)throw new Error('当前场景、电脑或页面状态已改变，请重新预览后保存');};
    const requirePro = async () => {
      guard();if(demo)return;
      const host=device(),local=await context.localLicense?.();guard();
      const license=local??(host?await api('license','GET',undefined,host):null);guard();
      if(license?.canUsePro!==true||license.error||license.deviceStatus==='revoked')throw new Error('保存模板快捷流程需要有效 Pro。可以继续免费预览或手动创建普通快捷流程。');
    };
    await requirePro();
    if (isBusy()) throw new Error('请先结束当前操作，再保存模板快捷流程');
    if (state.scenes.length >= 24) throw new Error('当前场景最多保存 24 个快捷流程，请先整理快捷流程');
    if (state.scenes.some(scene => scene.name === reviewed.scene.name)) throw new Error('已有同名快捷流程，请修改名称后重新预览');
    snapshot = await fetchSnapshot();
    guard();
    const fresh = Core.buildScene(reviewed.templateId, reviewed.mapping, { ...snapshot, name: reviewed.scene.name, sceneId: reviewed.scene.id });
    if (model.activeId !== reviewed.workspaceId) { invalidate(); throw new Error('当前场景已改变，请重新预览后保存'); }
    if (isBusy()) throw new Error('当前操作尚未结束，请稍后再保存模板快捷流程');
    if (JSON.stringify(fresh.scene) !== JSON.stringify(reviewed.scene)) { showPreview(fresh, reviewed.workspaceId); throw new Error('电脑配置已改变，预览已更新，请确认后再次保存'); }
    await requirePro();guard();
    model.addScene(fresh.scene, reviewed.workspaceId); context.onDeployed?.(); draft = null;
    success.textContent = '快捷流程已保存，尚未执行。可打开快捷流程管理继续编辑或运行。'; openButton.hidden = false;
    toast(isDemo() ? '演示快捷流程已保存，未执行真实操作' : '模板快捷流程已保存，尚未执行', 'success');
  }
  async function registerShortcut() {
    const slot = selected.targets.find(slot => slot.key === registrationSlot.value), host = devices().find(host => host.id === mapping.hosts[slot.host]);
    if (!host) throw new Error('请先选择该位置的电脑');
    const name = shortcutName.value.trim(), path = shortcutPath.value.trim(); if (!name || !path) throw new Error('请填写入口名称和完整路径或网址');
    let app;
    if (isDemo()) {
      app = { id: 'demo-' + [...crypto.getRandomValues(new Uint8Array(8))].map(value => value.toString(16).padStart(2, '0')).join(''), name, kind: slot.kind };
      demoExtras.set(host.id, [...(demoExtras.get(host.id) || []), app]);
    } else {
      const status = await api('status', 'GET', undefined, host); if (status.id !== host.id) throw new Error('电脑身份不匹配，请重新连接');
      app = await api('apps', 'POST', { name, path, kind: slot.kind }, host);
    }
    if (!app || typeof app.id !== 'string' || !/^[\w.-]{1,160}$/.test(app.id)) throw new Error('入口登记结果未确认，请刷新电脑列表检查');
    mapping.targets[slot.key] = app.id; invalidate(); await readTargets();
    shortcutName.value = ''; shortcutPath.value = '';
    toast(isDemo() ? '演示入口已暂存，未发送到电脑' : '快捷入口已登记，尚未执行', 'success');
  }
  controls();
  return { open() { showPreferences(); tab.click(); }, get busy() { return busy; }, invalidate };
};
