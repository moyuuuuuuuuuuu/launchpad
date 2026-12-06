window.createLaunchpadWorkspaces = function (context) {
  'use strict';
  const { root, state, isDemo, toast, changed, isBusy, media } = context;
  let model = context.model;
  const Core = window.LaunchpadWorkspaceCore;
  const node = (tag, cls, text) => {
    const element = document.createElement(tag); if (cls) element.className = cls;
    if (text !== undefined) element.textContent = text; return element;
  };
  const button = (label, action, cls = 'lp-localbutton') => {
    const element = node('button', cls, label); element.type = 'button';
    element.addEventListener('click', action); return element;
  };
  const tab = button('场景管理', () => context.openScenes());
  tab.dataset.pref = 'workspaces';
  root.querySelector('[data-pref="about"]').before(tab);
  const pane = node('details', 'lp-workspaces-pane lp-scene-configuration'); pane.id = 'lp-scene-configuration';
  const summary = node('summary', 'lp-workspace-summary', '场景配置与备份');
  const rail = node('div', 'lp-workspace-rail');
  const railLabel = node('label', 'lp-workspace-selector-label', '场景');
  const selector = node('select', 'lp-workspace-selector'); selector.setAttribute('aria-label', '切换场景');
  railLabel.append(selector);
  const manage = button('管理场景', openConfiguration);
  rail.append(railLabel, manage); root.querySelector('.lp-homeview').prepend(rail);
  const note = node('p', 'lp-note', '按工作、游戏或剪辑保存应用入口、快捷流程和外观。快捷流程统一在本页列表中运行或编辑；切换配置不会执行电脑操作。');
  const status = node('p', 'lp-note'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
  const createForm = node('form', 'lp-workspace-create');
  const nameLabel = node('label', 'lp-field', '场景名称'); const nameInput = node('input');
  nameInput.maxLength = 60; nameInput.placeholder = '例如：工作、游戏'; nameInput.setAttribute('aria-label', '新场景名称'); nameLabel.append(nameInput);
  const createButton = button('新建空白场景', () => void create(false));
  const copyButton = button('复制当前场景', () => void create(true));
  createForm.append(nameLabel, createButton, copyButton); createForm.addEventListener('submit', event => { event.preventDefault(); void create(false); });
  const list = node('div', 'lp-workspace-list'); list.setAttribute('aria-label', '已保存的场景');
  const imports = node('section', 'lp-workspace-import');
  const fileLabel = node('label', 'lp-field', '导入场景配置'); const fileInput = node('input');
  fileInput.type = 'file'; fileInput.accept = '.json,application/json'; fileInput.setAttribute('aria-label', '选择场景配置文件'); fileLabel.append(fileInput);
  const preview = node('p', 'lp-note', '配置文件不包含配对凭据和图片 / 视频。导入后需要重新选择媒体文件，未配对电脑的目标需要重新映射。');
  const importButton = button('导入为新场景', () => void run(async () => {
    model.import(pendingBackup, importName.value.trim() || undefined); pendingBackup = null; fileInput.value = ''; toast('场景已导入，可在列表中切换', 'success');
  }));
  const restoreButton = button('恢复到默认场景', () => void run(async () => {
    if (!window.confirm('将此配置恢复到默认场景？现有默认配置会保留一份可撤销备份，电脑配对保持不变。')) return;
    model.restoreDefault(pendingBackup); pendingBackup = null; fileInput.value = ''; await changed(); toast('已恢复默认场景，可撤销本次恢复', 'success');
  }));
  const undoButton = button('撤销上次默认配置恢复', () => void run(async () => { model.undoDefaultRestore(); await changed(); toast('已恢复先前的默认配置', 'success'); }));
  const importNameLabel = node('label', 'lp-field', '导入后的名称'); const importName = node('input');
  importName.maxLength = 60; importName.setAttribute('aria-label', '导入场景名称'); importNameLabel.append(importName);
  imports.append(fileLabel, preview, importNameLabel, importButton, restoreButton, undoButton);
  const error = node('p', 'lp-error'); error.setAttribute('role', 'alert');
  pane.append(summary, note, status, createForm, list, imports, error);
  let busy = false, pendingBackup = null, importGeneration = 0, importLoading = false;
  const displayName = item => item.id === 'default' && item.name === '默认工作区' ? '默认场景' : item.name;
  function render() {
    selector.replaceChildren(); list.replaceChildren();
    if (!model) {
      status.textContent = '场景配置暂时无法读取，原数据已保留。现有控制功能可继续使用。';
      for (const control of pane.querySelectorAll('button,input')) control.disabled = true;
      selector.disabled = true; return;
    }
    for (const item of model.list()) {
      const option = node('option', '', displayName(item)); option.value = item.id;
      selector.append(option);
      const card = node('section', 'lp-workspace-card');
      const title = node('h3', '', displayName(item) + (item.id === model.activeId ? ' · 当前' : ''));
      const flows = model.snapshot(item.id).configuration.scenes;
      const renameInput = node('input'); renameInput.maxLength = 60; renameInput.value = displayName(item); renameInput.setAttribute('aria-label', `重命名 ${displayName(item)}`);
      const actions = node('div', 'lp-workspace-actions');
      const choose = button('切换到 ' + displayName(item), () => void switchTo(item.id));
      choose.disabled = busy || item.id === model.activeId;
      const rename = button('保存名称', () => void run(async () => model.rename(item.id, renameInput.value)));
      const download = button('导出配置', () => void run(async () => downloadBackup(item.id)));
      actions.append(choose, rename, download);
      if (item.id !== 'default') actions.append(button('删除场景', () => void run(async () => {
        if (!window.confirm(`删除“${item.name}”及其本机图片和视频？电脑配对不会移除。请先导出需要保留的配置。`)) return;
        model.remove(item.id); await changed(); await cleanMedia(); toast('场景已删除', 'success');
      })));
      card.append(title, renameInput, actions, node('p', 'lp-note', `已保存快捷流程：${flows.length} 个`));
      if (flows.length && item.id !== model.activeId) card.append(node('p', 'lp-note', '包含：' + flows.map(flow => flow.name).join('、') + '。切换后在本页运行或编辑。'));
      list.append(card);
    }
    selector.value = model.activeId; selector.disabled = busy;
    for (const select of root.querySelectorAll('.lp-scene-navigation select')) {
      select.replaceChildren(...Array.from(selector.options, option => option.cloneNode(true)));
      select.value = model.activeId; select.disabled = busy;
    }
    createButton.disabled = copyButton.disabled = busy;
    nameInput.disabled = busy; fileInput.disabled = busy;
    importButton.disabled = busy || importLoading || !pendingBackup;
    restoreButton.disabled = busy || importLoading || !pendingBackup;
    undoButton.hidden = !state.workspaceRecovery; undoButton.disabled = busy;
    importNameLabel.hidden = !pendingBackup;
    if (busy) for (const control of list.querySelectorAll('button,input')) control.disabled = true;
    rail.hidden = model.list().length < 2;
    status.textContent = busy ? '正在保存场景，请稍候…' : isDemo() ? '演示模式：改动不会保存到真实配置。' :
      '场景的新建、复制、切换和配置备份免费。配置保存在本机，不会自动同步到其他手机或平板；切换不会执行电脑操作。';
  }
  function openConfiguration() {
    context.openScenes(); pane.open = true; summary.focus(); pane.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
  }
  async function run(action) {
    if (busy || !model) return;
    if (isBusy()) { error.textContent = '请先结束当前快捷流程、传输或编辑操作，再修改场景。'; return; }
    busy = true; error.textContent = ''; render();
    try {
      await cleanMedia();
      if (isBusy()) throw new Error('当前操作尚未结束，请稍后再切换场景');
      await action();
    } catch (failure) { error.textContent = failure.message || '场景操作失败，原配置已保留'; }
    finally { busy = false; render(); }
  }
  async function switchTo(id) {
    await run(async () => { model.switchTo(id); await changed(); toast('已切换场景', 'success'); });
  }
  async function create(duplicate) {
    await run(async () => {
      const name = nameInput.value.trim(); if (!name) throw new Error('请填写场景名称');
      if (model.list().length >= Core.maxWorkspaces) throw new Error('最多保存 20 个场景');
      if (model.list().some(item => item.name.toLocaleLowerCase() === name.toLocaleLowerCase())) throw new Error('已有同名场景');
      const id = model.reserveId(), fromId = model.activeId;
      const source = duplicate ? model.snapshot(fromId) : null;
      const targetKeys = Core.mediaKeys(id), sourceKeys = model.mediaKeys(fromId);
      let staged = false;
      try {
        if (source) {
          for (const kind of ['background', 'screensaver']) if (await media.get(targetKeys[kind])) throw new Error('目标媒体编号冲突，请重试');
          model.queueMediaCleanup(id); staged = true;
        }
        if (source) for (const kind of ['background', 'screensaver']) {
          if (source.configuration.mediaEnabled[kind] === false) continue;
          const asset = await media.get(sourceKeys[kind]);
          if (asset) await media.put(targetKeys[kind], asset.blob, asset.name);
        }
        if (source && JSON.stringify(model.snapshot(fromId).configuration) !== JSON.stringify(source.configuration)) throw new Error('源场景在复制期间发生变化，请重试');
        model.create(name, { fromId: duplicate ? fromId : undefined, workspaceId: id });
      } catch (failure) {
        if (staged) await cleanMedia();
        throw failure;
      }
      nameInput.value = ''; toast('场景已创建，可在列表中切换', 'success');
    });
  }
  async function downloadBackup(id) {
    const value = model.export(id);
    if (context.exportConfiguration) {
      const result = await context.exportConfiguration(`launchpad-workspace-${id}.json`, value);
      toast(result?.cleanupPending ? '配置已导出，暂存副本稍后清理' : '已导出配置；不含配对凭据和媒体文件', result?.cleanupPending ? 'warning' : 'success'); return;
    }
    const blob = new Blob([value], { type: 'application/json' });
    const url = URL.createObjectURL(blob), link = node('a');
    link.href = url; link.download = `launchpad-workspace-${id}.json`; document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('已导出配置；不含配对凭据和媒体文件', 'success');
  }
  async function cleanMedia() {
    for (const id of model.pendingMediaCleanup()) {
      const keys = Core.mediaKeys(id);
      try { await media.remove(keys.background); await media.remove(keys.screensaver); model.finishMediaCleanup(id); }
      catch { toast('配置已删除，部分场景媒体稍后重试清理', 'warning'); }
    }
  }
  selector.addEventListener('change', () => void switchTo(selector.value));
  fileInput.addEventListener('change', async () => {
    const requestId = ++importGeneration;
    pendingBackup = null; const file = fileInput.files?.[0]; importLoading = !!file; render(); if (!file) return;
    try {
      if (file.size > Core.maxBackupBytes) throw new Error('场景配置文件超过 2 MB');
      const text = await file.text(), backup = Core.validateBackup(text);
      if (requestId !== importGeneration) return;
      pendingBackup = text; importName.value = backup.name;
      const missing = backup.configuration.devices.filter(host => !state.devices.some(device => device.id === host.id));
      preview.textContent = `准备导入“${backup.name}”：${backup.configuration.scenes.length} 个快捷流程。` +
        (missing.length ? ` 尚未配对的电脑：${missing.map(host => host.name).join('、')}。` : '') + ' 配置不含媒体，恢复后需要重新选择图片或视频。';
      error.textContent = '';
    } catch (failure) { if (requestId === importGeneration) error.textContent = failure.message; }
    finally { if (requestId === importGeneration) { importLoading = false; render(); } }
  });
  render();
  return {
    render,
    configurationPanel() { render(); return pane; },
    sceneNavigation() {
      const navigation = node('div', 'lp-workspace-rail lp-scene-navigation');
      const label = node('label', 'lp-workspace-selector-label', '使用场景');
      const select = node('select', 'lp-workspace-selector'); select.setAttribute('aria-label', '选择使用场景');
      if (model) for (const item of model.list()) { const option = node('option', '', displayName(item)); option.value = item.id; select.append(option); }
      select.value = model?.activeId || ''; select.disabled = !model || busy;
      select.addEventListener('change', () => void switchTo(select.value).then(() => root.querySelector('.sf-page:not([hidden]) .lp-scene-navigation select')?.focus())); label.append(select);
      navigation.append(label, button('管理场景', openConfiguration)); return navigation;
    },
    refresh: async () => { render(); return true; },
    get busy() { return busy; },
    resetForDemo(nextModel) { model = nextModel; render(); },
    update() {},
  };
};
