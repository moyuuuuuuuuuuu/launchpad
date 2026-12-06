(function (scope) {
  'use strict';
  const ID = /^[\w-]{1,100}$/, APP_ID = /^[\w.-]{1,160}$/;
  const definitions = [
    { id: 'work', version: 1, name: '开始工作', icon: 'briefcase-business', description: '打开工作应用、浏览器和项目资料，可同时准备辅助电脑。',
      hosts: [{ key: 'primary', label: '主要电脑', required: true }, { key: 'secondary', label: '辅助电脑', required: false }],
      targets: [{ key: 'editor', host: 'primary', kind: 'app', label: '工作应用', required: true },
        { key: 'browser', host: 'primary', kind: 'app', label: '浏览器', required: false },
        { key: 'project', host: 'primary', kind: 'folder', label: '项目文件夹', required: false },
        { key: 'docs', host: 'primary', kind: 'website', label: '文档或看板网站', required: false },
        { key: 'secondaryApp', host: 'secondary', kind: 'app', label: '辅助电脑应用', required: false }],
      audio: [{ key: 'output', host: 'primary', type: 'output', label: '工作声音输出' }], options: ['volume'],
      steps: [{ type: 'output', slot: 'output' }, { type: 'volume', host: 'primary', option: 'volume' },
        { type: 'launch', slot: 'editor' }, { type: 'wait', host: 'primary', value: 1, when: 'browser' },
        { type: 'launch', slot: 'browser' }, { type: 'launch', slot: 'project' }, { type: 'launch', slot: 'docs' }, { type: 'launch', slot: 'secondaryApp' }] },
    { id: 'meeting', version: 1, name: '进入会议', icon: 'video', description: '准备会议应用、笔记和声音设备；麦克风默认保持当前状态。',
      hosts: [{ key: 'primary', label: '会议电脑', required: true }],
      targets: [{ key: 'meetingApp', host: 'primary', kind: 'app', label: '会议应用', required: true },
        { key: 'notes', host: 'primary', kind: 'app', label: '笔记应用', required: false },
        { key: 'materials', host: 'primary', kind: 'folder', label: '会议资料文件夹', required: false }],
      audio: [{ key: 'output', host: 'primary', type: 'output', label: '会议声音输出' },
        { key: 'input', host: 'primary', type: 'input', label: '会议麦克风输入' }], options: ['volume', 'micMute'],
      steps: [{ type: 'output', slot: 'output' }, { type: 'input', slot: 'input' }, { type: 'volume', host: 'primary', option: 'volume' },
        { type: 'micMute', host: 'primary', option: 'micMute' }, { type: 'launch', slot: 'meetingApp' }, { type: 'launch', slot: 'notes' }, { type: 'launch', slot: 'materials' }] },
    { id: 'game', version: 1, name: '开始游戏', icon: 'gamepad-2', description: '准备游戏或启动器、语音应用和耳机输出。',
      hosts: [{ key: 'primary', label: '游戏电脑', required: true }],
      targets: [{ key: 'gameApp', host: 'primary', kind: 'app', label: '游戏或启动器', required: true },
        { key: 'voice', host: 'primary', kind: 'app', label: '语音应用', required: false },
        { key: 'gameFolder', host: 'primary', kind: 'folder', label: '游戏文件夹', required: false }],
      audio: [{ key: 'output', host: 'primary', type: 'output', label: '游戏声音输出' }], options: ['volume', 'micMute'],
      steps: [{ type: 'output', slot: 'output' }, { type: 'volume', host: 'primary', option: 'volume' },
        { type: 'micMute', host: 'primary', option: 'micMute' }, { type: 'launch', slot: 'gameApp' }, { type: 'launch', slot: 'voice' }, { type: 'launch', slot: 'gameFolder' }] },
  ];
  const copy = value => JSON.parse(JSON.stringify(value));
  function definition(id) { const item = definitions.find(item => item.id === id); if (!item) throw new Error('模板不存在'); return item; }
  function map(value, allowed, label) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !allowed.includes(key))) throw new Error(label + '包含无效选项');
    return value;
  }
  function identifier(value, pattern, label) { if (typeof value !== 'string' || !pattern.test(value)) throw new Error(label + '无效'); return value; }
  function name(value, label, limit = 80) { if (typeof value !== 'string' || !value.trim() || value.length > limit) throw new Error(label + '无效'); return value.trim(); }
  // Native catalogs use path (Mac/custom apps) and aumid (Windows Start apps).
  // Keep the stored launch kind intact; normalize only the template slot type.
  function targetKind(app) {
    if (!app || typeof app !== 'object') return null;
    if (['folder', 'website'].includes(app.kind)) return app.kind;
    return app.kind === undefined || app.kind === null || ['app', 'path', 'aumid'].includes(app.kind) ? 'app' : null;
  }
  function buildScene(templateId, mapping, { hosts, catalogs, audio = {}, name: sceneName, sceneId } = {}) {
    const template = definition(templateId);
    map(mapping, ['hosts', 'targets', 'audio', 'options'], '模板映射');
    const hostMap = map(mapping.hosts || {}, template.hosts.map(host => host.key), '电脑映射');
    const targetMap = map(mapping.targets || {}, template.targets.map(target => target.key), '应用映射');
    const audioMap = map(mapping.audio || {}, template.audio.map(slot => slot.key), '声音映射');
    const options = map(mapping.options || {}, template.options, '模板参数');
    if (!Array.isArray(hosts) || hosts.length > 64 || new Set(hosts.map(host => host.id)).size !== hosts.length) throw new Error('已配对电脑列表无效');
    const known = new Map(hosts.map(host => [identifier(host.id, ID, '电脑编号'), host]));
    for (const slot of template.hosts) {
      const id = hostMap[slot.key];
      if (!id) { if (slot.required) throw new Error('请选择' + slot.label); continue; }
      identifier(id, ID, '电脑编号'); if (!known.has(id)) throw new Error(slot.label + '尚未配对');
    }
    if (!catalogs || typeof catalogs !== 'object') throw new Error('请先读取电脑应用');
    function hostFor(key) {
      const host = known.get(hostMap[key]);
      if (!host) throw new Error('请为此操作选择电脑');
      if (host.online !== true) throw new Error((host.name || '目标电脑') + '离线或尚未确认在线');
      return host;
    }
    const selected = new Map(), skipped = [];
    for (const slot of template.targets) {
      const id = targetMap[slot.key];
      if (!id) { if (slot.required) throw new Error('请选择' + slot.label); skipped.push(slot.label); continue; }
      identifier(id, APP_ID, '应用编号'); const host = hostFor(slot.host), apps = catalogs[host.id];
      if (!Array.isArray(apps) || apps.length > 20000) throw new Error('请重新读取' + host.name + '的应用列表');
      const app = apps.find(app => app?.id === id && targetKind(app) === slot.kind);
      if (!app) throw new Error(slot.label + '已移除、类型不符或不属于所选电脑，请重新映射');
      selected.set(slot.key, { host, app });
    }
    const selectedAudio = new Map();
    for (const slot of template.audio) {
      const id = audioMap[slot.key];
      if (id === null || id === undefined || id === '') { skipped.push(slot.label); continue; }
      if (typeof id !== 'string' || !id.length || id.length > 1024) throw new Error('声音设备编号无效');
      const host = hostFor(slot.host), devices = audio[host.id]?.[slot.type === 'output' ? 'outputs' : 'inputs'];
      const entry = Array.isArray(devices) && devices.find(device => device.id === id);
      if (!entry) throw new Error(slot.label + '已不可用，请重新映射或保持当前设置');
      selectedAudio.set(slot.key, { host, entry });
    }
    if (options.volume !== null && options.volume !== undefined && (!Number.isInteger(options.volume) || options.volume < 0 || options.volume > 100)) throw new Error('音量需要是 0–100 的整数');
    if (options.micMute !== null && options.micMute !== undefined && typeof options.micMute !== 'boolean') throw new Error('麦克风选项无效');
    const steps = [];
    for (const operation of template.steps) {
      if (operation.when && !selected.has(operation.when)) continue;
      if (operation.type === 'launch') {
        const item = selected.get(operation.slot); if (!item) continue;
        steps.push({ hostId: item.host.id, type: 'launch', value: item.app.id,
          label: String(item.app.name || template.targets.find(slot => slot.key === operation.slot).label).slice(0, 160) });
      } else if (['output', 'input'].includes(operation.type)) {
        const item = selectedAudio.get(operation.slot); if (!item) continue;
        steps.push({ hostId: item.host.id, type: operation.type, value: item.entry.id,
          label: (operation.type === 'output' ? '声音输出：' : '麦克风输入：') + String(item.entry.name || '声音设备').slice(0, 140) });
      } else if (['volume', 'micMute'].includes(operation.type)) {
        const value = options[operation.option]; if (value === null || value === undefined) continue;
        const host = hostFor(operation.host);
        if (operation.type === 'volume' && host.volumeAvailable !== true) throw new Error('目标电脑当前无法设置系统音量，请保持原设置');
        if (operation.type === 'micMute' && audio[host.id]?.microphone?.available !== true) throw new Error('目标电脑当前无法控制麦克风，请保持原状态');
        steps.push({ hostId: host.id, type: operation.type, value,
          label: operation.type === 'volume' ? '音量 ' + value + '%' : value ? '麦克风静音' : '取消麦克风静音' });
      } else if (operation.type === 'wait') {
        steps.push({ hostId: hostFor(operation.host).id, type: 'wait', value: operation.value, label: `等待 ${operation.value} 秒` });
      } else throw new Error('模板包含不支持的操作');
    }
    if (!steps.length || steps.length > 30) throw new Error('模板步骤需要在 1–30 步之间');
    const id = sceneId || [...scope.crypto.getRandomValues(new Uint8Array(16))].map(value => value.toString(16).padStart(2, '0')).join('');
    return { scene: { id: identifier(id, ID, '场景编号'), name: name(sceneName || template.name, '场景名称'),
      icon: template.icon, policy: 'pause', steps }, skipped };
  }
  const api = { list: () => definitions.map(({ steps, ...template }) => copy(template)), get: id => copy(definition(id)), targetKind, buildScene };
  if (typeof module !== 'undefined') module.exports = api;
  scope.LaunchpadTemplateCore = api;
})(typeof window === 'undefined' ? globalThis : window);
