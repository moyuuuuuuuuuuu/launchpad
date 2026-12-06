(function (scope) {
  'use strict';
  const MAX_WORKSPACES = 20, MAX_BACKUP = 2 * 1024 * 1024;
  const ID = /^[\w-]{1,100}$/, APP_ID = /^[\w.-]{1,160}$/;
  const WORKSPACE_ID = /^(?:default|[a-f0-9]{32})$/;
  const appearanceRules = {
    theme: ['dark', 'light', 'system', 'auto'], background: ['meteor', 'aurora', 'prism', 'orbit'],
    backgroundMask: ['soft', 'gradient', 'none'], surface: ['liquid', 'frosted', 'solid'],
    accent: ['purple', 'blue', 'green', 'orange'], saverStyle: ['breath', 'clock', 'black', 'custom'],
  };
  const appearanceDefaults = { theme: 'dark', lightStart: '07:00', darkStart: '19:00', background: 'meteor',
    backgroundMask: 'soft', surface: 'liquid', accent: 'purple', saverStyle: 'breath', backgroundShade: 45,
    intensity: 55, particles: true, motion: true, compact: false, saverClock: true, saverCaption: '' };
  const copy = value => JSON.parse(JSON.stringify(value));
  function byteLength(value) {
    let size = 0;
    for (let i = 0; i < value.length; i++) {
      const c = value.charCodeAt(i);
      if (c < 128) size++;
      else if (c < 2048) size += 2;
      else if (c >= 0xd800 && c <= 0xdbff && value.charCodeAt(i + 1) >= 0xdc00 && value.charCodeAt(i + 1) <= 0xdfff) { size += 4; i++; }
      else size += 3;
    }
    return size;
  }
  function text(value, limit, label, empty = false) {
    if (typeof value !== 'string' || value.length > limit || (!empty && !value.trim())) throw new Error(label + '无效');
    return value.trim();
  }
  function checkId(value, expression, label) {
    if (typeof value !== 'string' || !expression.test(value)) throw new Error(label + '无效');
    return value;
  }
  function unique(values, key, label) {
    const seen = new Set();
    for (const value of values) { if (seen.has(value[key])) throw new Error(label + '重复'); seen.add(value[key]); }
    return values;
  }
  function appearance(value = {}) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('外观配置无效');
    const result = { ...appearanceDefaults };
    for (const [key, options] of Object.entries(appearanceRules)) {
      if (value[key] !== undefined) {
        if (!options.includes(value[key])) throw new Error('外观选项无效');
        result[key] = value[key];
      }
    }
    for (const key of ['particles', 'motion', 'compact', 'saverClock']) {
      if (value[key] !== undefined) { if (typeof value[key] !== 'boolean') throw new Error('外观开关无效'); result[key] = value[key]; }
    }
    for (const [key, min, max] of [['backgroundShade', 0, 85], ['intensity', 10, 100]]) {
      if (value[key] !== undefined) {
        if (!Number.isInteger(value[key]) || value[key] < min || value[key] > max) throw new Error('外观数值无效');
        result[key] = value[key];
      }
    }
    for (const key of ['lightStart', 'darkStart']) {
      if (value[key] !== undefined) {
        if (typeof value[key] !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value[key])) throw new Error('主题时间无效');
        result[key] = value[key];
      }
    }
    if (value.saverCaption !== undefined) result.saverCaption = text(value.saverCaption, 60, '屏保文字', true);
    return result;
  }
  function apps(value) {
    if (!Array.isArray(value) || value.length > 500) throw new Error('场景应用数量无效');
    return unique(value.map(app => {
      const result = { id: checkId(app?.id, APP_ID, '应用编号'), name: text(app?.name, 80, '应用名称') };
      if (typeof app.icon === 'string' && /^[a-z0-9-]{1,40}$/.test(app.icon)) result.icon = app.icon;
      if (['website', 'folder', 'app'].includes(app.kind)) result.kind = app.kind;
      return result;
    }), 'id', '应用编号');
  }
  function step(value) {
    if (!value || typeof value !== 'object') throw new Error('快捷流程步骤无效');
    const result = { hostId: checkId(value.hostId, ID, '目标电脑'), type: value.type };
    if (value.type === 'launch') result.value = checkId(value.value, APP_ID, '应用编号');
    else if (['lock', 'wake'].includes(value.type)) { /* No arguments. */ }
    else if (['output', 'input'].includes(value.type)) result.value = text(value.value, 1024, '声音设备');
    else if (['wait', 'volume'].includes(value.type)) {
      const min = value.type === 'wait' ? 1 : 0, max = value.type === 'wait' ? 60 : 100;
      if (!Number.isInteger(value.value) || value.value < min || value.value > max) throw new Error('快捷流程数值无效');
      result.value = value.value;
    } else if (value.type === 'micMute' && typeof value.value === 'boolean') result.value = value.value;
    else throw new Error('不支持的快捷流程操作');
    result.label = text(value.label ?? '', 160, '步骤标签', true);
    return result;
  }
  function scenes(value) {
    if (!Array.isArray(value) || value.length > 24) throw new Error('当前每个场景最多 24 个快捷流程');
    return unique(value.map(scene => {
      if (!Array.isArray(scene?.steps) || !scene.steps.length || scene.steps.length > 30) throw new Error('当前每个快捷流程需要 1–30 个步骤');
      return { id: checkId(scene.id, ID, '快捷流程编号'), name: text(scene.name, 80, '快捷流程名称'),
        icon: typeof scene.icon === 'string' && /^[a-z0-9-]{1,40}$/.test(scene.icon) ? scene.icon : 'zap',
        policy: scene.policy === 'skip' ? 'skip' : 'pause', steps: scene.steps.map(step) };
    }), 'id', '快捷流程编号');
  }
  function configuration(value) {
    if (!value || !Array.isArray(value.devices) || value.devices.length > 64) throw new Error('场景电脑配置无效');
    const order=value.systemActionOrder??[];
    if(!Array.isArray(order)||order.length>64||order.some(id=>typeof id!=='string'||!/^[a-z][a-z0-9-]{0,39}$/.test(id))||new Set(order).size!==order.length)throw new Error('系统操作排序配置无效');
    return {
      devices: unique(value.devices.map(device => ({ id: checkId(device?.id, ID, '电脑编号'),
        name: text(device.name || device.id, 80, '电脑名称'), apps: apps(device.apps) })), 'id', '电脑编号'),
      scenes: scenes(value.scenes), appearance: appearance(value.appearance),
      systemActionOrder: [...order],
      mediaEnabled: { background: value.mediaEnabled?.background !== false, screensaver: value.mediaEnabled?.screensaver !== false },
      selectedHostId: value.selectedHostId === null || value.selectedHostId === undefined ? null : checkId(value.selectedHostId, ID, '选中电脑'),
    };
  }
  function mediaKeys(id) {
    checkId(id, WORKSPACE_ID, '场景编号');
    return id === 'default' ? { background: 'background', screensaver: 'screensaver' } :
      { background: `workspace-${id}-background`, screensaver: `workspace-${id}-screensaver` };
  }
  function validateBackup(value) {
    if (typeof value === 'string') {
      if (byteLength(value) > MAX_BACKUP) throw new Error('场景配置文件超过 2 MB');
      try { value = JSON.parse(value); } catch { throw new Error('场景配置文件不是有效 JSON'); }
    }
    if (value?.type !== 'launchpad-workspace' || value.schema !== 1) throw new Error('不支持的场景配置文件');
    const config = configuration(value.configuration);
    // Media bytes are not included in a configuration backup. Never alias an
    // imported workspace to another workspace's local media slot.
    config.mediaEnabled = { background: false, screensaver: false };
    return { name: text(value.name, 60, '场景名称'), configuration: config };
  }

  function createStore(state, { now = () => new Date().toISOString(), id = () =>
    [...scope.crypto.getRandomValues(new Uint8Array(16))].map(value => value.toString(16).padStart(2, '0')).join(''), persist = () => {} } = {}) {
    function captureConfiguration(previous) {
      const devices = new Map((previous?.devices || []).map(device => [device.id, device]));
      for (const device of state.devices || []) devices.set(device.id, { id: device.id, name: device.name, apps: device.apps });
      return configuration({ devices: [...devices.values()], scenes: state.scenes || [], systemActionOrder: state.systemActionOrder, appearance: state, mediaEnabled: state.workspaceMedia,
        selectedHostId: state.devices?.[state.selected]?.id || null });
    }
    function active() { return state.workspaceState.items.find(item => item.id === state.workspaceState.activeId); }
    if (state.workspaceState === undefined) {
      const at = now();
      state.workspaceState = { schema: 1, activeId: 'default', items: [{ id: 'default', name: '默认场景',
        configuration: captureConfiguration(), createdAt: at, updatedAt: at }] };
    } else {
      const saved = state.workspaceState;
      if (saved?.schema !== 1 || !Array.isArray(saved.items) || !saved.items.length || saved.items.length > MAX_WORKSPACES ||
          !saved.items.some(item => item.id === 'default') || !saved.items.some(item => item.id === saved.activeId)) throw new Error('场景配置无法读取，原数据已保留');
      unique(saved.items, 'id', '场景编号');
      for (const item of saved.items) {
        checkId(item.id, WORKSPACE_ID, '场景编号'); text(item.name, 60, '场景名称'); configuration(item.configuration);
      }
    }
    function get(workspaceId) {
      const item = state.workspaceState.items.find(item => item.id === workspaceId);
      if (!item) throw new Error('场景不存在');
      return item;
    }
    function capture() {
      const current = active(), next = captureConfiguration(current.configuration);
      if (JSON.stringify(next) !== JSON.stringify(current.configuration)) { current.configuration = next; current.updatedAt = now(); }
    }
    function apply(item) {
      const config = configuration(item.configuration), byId = new Map(config.devices.map(device => [device.id, device]));
      for (const device of state.devices) device.apps = copy(byId.get(device.id)?.apps || []);
      state.scenes = copy(config.scenes);
      state.systemActionOrder = copy(config.systemActionOrder);
      state.workspaceMedia = copy(config.mediaEnabled);
      Object.assign(state, config.appearance);
      const selected = state.devices.findIndex(device => device.id === config.selectedHostId);
      state.selected = selected < 0 ? 0 : selected;
      state.workspaceState.activeId = item.id;
    }
    function transact(operation) {
      const before = copy(state);
      try { capture(); const result = operation(); persist(); return result; }
      catch (error) { for (const key of Object.keys(state)) delete state[key]; Object.assign(state, before); throw error; }
    }
    function validateName(name, exceptId) {
      name = text(name, 60, '场景名称');
      if (state.workspaceState.items.some(item => item.id !== exceptId && item.name.toLocaleLowerCase() === name.toLocaleLowerCase())) throw new Error('已有同名场景');
      return name;
    }
    function newId(value = id()) {
      if (!/^[a-f0-9]{32}$/.test(value) || state.workspaceState.items.some(item => item.id === value)) throw new Error('新场景编号无效或重复');
      return value;
    }
    return {
      capture,
      get activeId() { return state.workspaceState.activeId; },
      list: () => state.workspaceState.items.map(({ id, name, updatedAt }) => ({ id, name, updatedAt })),
      snapshot(workspaceId = state.workspaceState.activeId) { capture(); return copy(get(workspaceId)); },
      mediaKeys: (workspaceId = state.workspaceState.activeId) => mediaKeys(get(workspaceId).id),
      reserveId: () => newId(),
      appsForDevice(hostId) { return copy(configuration(active().configuration).devices.find(device => device.id === hostId)?.apps || []); },
      addScene(scene, workspaceId = state.workspaceState.activeId) {
        if (workspaceId !== state.workspaceState.activeId) throw new Error('当前场景已改变，请重新预览后保存');
        return transact(() => { state.scenes = scenes([...(state.scenes || []), scene]); capture(); return scene.id; });
      },
      switchTo(workspaceId) { return transact(() => { apply(get(workspaceId)); return workspaceId; }); },
      create(name, { fromId, workspaceId } = {}) {
        return transact(() => {
          if (state.workspaceState.items.length >= MAX_WORKSPACES) throw new Error('最多保存 20 个场景');
          const source = fromId ? get(fromId).configuration : { devices: [], scenes: [], appearance: appearanceDefaults, selectedHostId: null, mediaEnabled: { background: false, screensaver: false } };
          const at = now(), item = { id: newId(workspaceId), name: validateName(name), configuration: copy(source), createdAt: at, updatedAt: at };
          state.workspaceState.items.push(item);
          state.workspaceMediaCleanup = (state.workspaceMediaCleanup || []).filter(id => id !== item.id);
          return item.id;
        });
      },
      rename(workspaceId, name) { return transact(() => { get(workspaceId).name = validateName(name, workspaceId); get(workspaceId).updatedAt = now(); }); },
      remove(workspaceId) {
        if (workspaceId === 'default') throw new Error('默认场景需要保留，不能删除');
        return transact(() => {
          get(workspaceId);
          if (state.workspaceState.activeId === workspaceId) apply(get('default'));
          state.workspaceState.items = state.workspaceState.items.filter(item => item.id !== workspaceId);
          state.workspaceMediaCleanup = [...new Set([...(Array.isArray(state.workspaceMediaCleanup) ? state.workspaceMediaCleanup : []), workspaceId])];
        });
      },
      pendingMediaCleanup() { return (Array.isArray(state.workspaceMediaCleanup) ? state.workspaceMediaCleanup : []).filter(id => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id) && !state.workspaceState.items.some(item => item.id === id)); },
      queueMediaCleanup(workspaceId) {
        if (typeof workspaceId !== 'string' || !/^[a-f0-9]{32}$/.test(workspaceId) || state.workspaceState.items.some(item => item.id === workspaceId)) throw new Error('媒体暂存场景编号无效');
        return transact(() => { state.workspaceMediaCleanup = [...new Set([...(Array.isArray(state.workspaceMediaCleanup) ? state.workspaceMediaCleanup : []), workspaceId])]; });
      },
      finishMediaCleanup(workspaceId) { return transact(() => { state.workspaceMediaCleanup = (state.workspaceMediaCleanup || []).filter(id => id !== workspaceId); }); },
      export(workspaceId = state.workspaceState.activeId) {
        capture(); const item = get(workspaceId);
        const value = { type: 'launchpad-workspace', schema: 1, name: item.name, exportedAt: now(), configuration: configuration(item.configuration) };
        const serialized = JSON.stringify(value, null, 2);
        if (byteLength(serialized) > MAX_BACKUP) throw new Error('场景配置超过 2 MB，请减少应用或快捷流程后导出');
        return serialized;
      },
      import(value, name) {
        const backup = validateBackup(value);
        return transact(() => {
          if (state.workspaceState.items.length >= MAX_WORKSPACES) throw new Error('最多保存 20 个场景');
          const at = now(), item = { id: newId(), name: validateName(name ?? backup.name), configuration: backup.configuration, createdAt: at, updatedAt: at };
          state.workspaceState.items.push(item); return item.id;
        });
      },
      restoreDefault(value) {
        const backup = validateBackup(value);
        return transact(() => {
          const target = get('default');
          state.workspaceRecovery = { schema: 1, configuration: copy(target.configuration), restoredAt: now() };
          target.configuration = backup.configuration; target.updatedAt = now(); apply(target);
        });
      },
      undoDefaultRestore() {
        if (state.workspaceRecovery?.schema !== 1) throw new Error('没有可撤销的恢复操作');
        const prior = configuration(state.workspaceRecovery.configuration);
        return transact(() => {
          const target = get('default'); target.configuration = prior; target.updatedAt = now();
          apply(target); delete state.workspaceRecovery;
        });
      },
    };
  }
  const api = { createStore, validateBackup, validateScene: value => scenes([value])[0], mediaKeys, maxWorkspaces: MAX_WORKSPACES, maxBackupBytes: MAX_BACKUP };
  if (typeof module !== 'undefined') module.exports = api;
  scope.LaunchpadWorkspaceCore = api;
})(typeof window === 'undefined' ? globalThis : window);
