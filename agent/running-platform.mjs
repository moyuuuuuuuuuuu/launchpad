import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const exec = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
export const runningAppsSupported = ['darwin', 'win32'].includes(process.platform);

export function createRunningPlatform({ osName = process.platform, macHelper = path.join(here, 'native/mac-control'), execute = exec } = {}) {
  async function command(operation, app) {
    let file, args;
    if (osName === 'darwin') {
      file = macHelper;
      args = operation === 'list' ? ['task-list'] : ['task-' + operation, String(app.pid), app.startedAt, app.target];
    } else if (osName === 'win32') {
      file = 'powershell.exe';
      args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(here, 'tasks-windows.ps1'), '-Operation', operation,
        ...(app ? ['-TaskPid', String(app.pid), '-StartedAt', app.startedAt, '-Target', app.target] : [])];
    } else throw new Error('运行中应用目前支持 macOS 和 Windows');
    let output;
    try { output = await execute(file, args, { timeout: 15000, maxBuffer: 8 * 1024 * 1024, windowsHide: true }); }
    catch (error) {
      if (error.code === 'ENOENT') throw new Error('缺少应用控制组件，请更新电脑控制端');
      if (/未知操作|unknown operation/i.test(String(error.stderr || ''))) throw new Error('应用控制组件版本较旧，请更新电脑控制端');
      if (error.killed) throw new Error('应用响应超时，请在电脑上检查后刷新');
      throw new Error('电脑未能读取或控制此应用，请在电脑上检查权限');
    }
    let result;
    try { result = JSON.parse(output.stdout.trim()); }
    catch { throw new Error('应用控制组件返回无效数据，请更新电脑控制端'); }
    if (result.error) throw new Error(result.error);
    return result;
  }
  return {
    async listRunningApps() {
      const result = await command('list');
      if (result.protocol !== 1) throw new Error('应用控制组件版本较旧，请更新电脑控制端');
      if (!Array.isArray(result.apps)) throw new Error('应用列表无效，请更新电脑控制端');
      return result.apps;
    },
    async controlRunningApp(app, action) {
      if (!['activate', 'minimize', 'quit'].includes(action)) throw new Error('应用操作无效');
      if (!app || !Number.isSafeInteger(app.pid) || app.pid <= 0 || typeof app.startedAt !== 'string' || !app.startedAt || typeof app.target !== 'string' || !app.target) throw new Error('应用标识无效，请刷新列表');
      return command(action, app);
    },
  };
}
const platform = createRunningPlatform();
export const listRunningApps = platform.listRunningApps;
export const controlRunningApp = platform.controlRunningApp;
