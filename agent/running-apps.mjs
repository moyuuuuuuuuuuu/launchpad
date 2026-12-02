import { createHash } from 'node:crypto';

// Resolve opaque IDs against a fresh OS snapshot for every action. Client-supplied
// process IDs, executable paths and commands are never used to select a target.
export function createRunningApps(platform) {
  const supported = platform.runningAppsSupported !== false && typeof platform.listRunningApps === 'function' && typeof platform.controlRunningApp === 'function';
  const idFor = app => createHash('sha256').update(JSON.stringify([app.pid, app.startedAt, app.target])).digest('hex').slice(0, 32);
  const inFlight = new Set();
  async function snapshot() {
    if (!supported) throw Object.assign(new Error('请更新电脑控制端后使用运行中应用'), { status: 501 });
    return (await platform.listRunningApps()).filter(app => Number.isSafeInteger(app.pid) && app.pid > 0 && typeof app.startedAt === 'string' && app.startedAt && typeof app.target === 'string' && app.target);
  }
  return {
    supported,
    async list() {
      return { apps: (await snapshot()).map(app => ({
        id: idFor(app), name: app.name || '未命名应用', active: !!app.active, minimized: !!app.minimized,
        canMinimize: app.canMinimize === true,
        ...(typeof app.minimizeReason === 'string' ? { minimizeReason: app.minimizeReason.slice(0, 160) } : {}),
        canQuit: app.canQuit === true && ![process.pid, process.ppid].includes(app.pid),
        ...(typeof app.iconData === 'string' && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(app.iconData) && app.iconData.length < 100000 ? { iconData: app.iconData } : {}),
      })) };
    },
    async act(id, action) {
      if (!['activate', 'minimize', 'quit'].includes(action) || typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id)) throw new Error('应用操作无效，请刷新列表');
      if (inFlight.has(id)) throw Object.assign(new Error('此应用正在处理上一项操作，请稍后重试'), { status: 409 });
      inFlight.add(id);
      try {
        const app = (await snapshot()).find(item => idFor(item) === id);
        if (!app) throw Object.assign(new Error('应用已退出或重新启动，请刷新列表'), { status: 409 });
        if (action === 'quit' && (app.canQuit !== true || [process.pid, process.ppid].includes(app.pid))) throw new Error('此应用需要在电脑上退出');
        if (action === 'minimize' && app.canMinimize !== true) throw new Error(app.minimizeReason || '此应用当前没有可最小化的窗口');
        return await platform.controlRunningApp(app, action);
      } finally { inFlight.delete(id); }
    },
  };
}
