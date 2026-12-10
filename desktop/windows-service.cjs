const path = require('node:path');
const fs = require('node:fs/promises');
const { promisify } = require('node:util');
const { execFile } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const exec = promisify(execFile);
const quote = value => "'" + String(value).replaceAll("'", "''") + "'";

function connectionFile() { return path.join(process.env.ProgramData || 'C:\\ProgramData', 'LaunchpadService', 'connection.json'); }
async function modules(resources) {
  const base = pathToFileURL(path.join(resources, 'agent/')).href;
  const [rpc, service, powershell] = await Promise.all([import(base + 'service-rpc.mjs'), import(base + 'windows-service.mjs'), import(base + 'windows-shell.mjs')]);
  return { ...rpc, ...service, ...powershell };
}
async function readConnection(resources) {
  let value;
  try { value = JSON.parse(await fs.readFile(connectionFile(), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw new Error('无法读取 Windows 后台服务设置；它可能属于另一个用户，原配对数据已保留'); }
  return (await modules(resources)).validateServiceConnection(value);
}
async function configure({ enabled, resources, executable, dataDir, port }) {
  if (!path.resolve(executable).toLowerCase().startsWith(path.resolve(process.env.ProgramFiles || 'C:\\Program Files').toLowerCase() + path.sep)) throw new Error('请先使用新版 Windows 全用户安装包，安装到 Program Files 后再启用后台服务');
  const { powershellArguments } = await modules(resources);
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const { stdout } = await exec(powershell, powershellArguments('[Security.Principal.WindowsIdentity]::GetCurrent().User.Value'), { timeout: 10000, windowsHide: true });
  const sid = stdout.trim(); if (!/^S-1-5-21-(\d+-){3}\d+$/.test(sid)) throw new Error('当前 Windows 账户类型暂不支持登录前后台服务');
  const command = '& ' + quote(path.join(resources, 'windows-service/setup.ps1')) + ' -Action ' + (enabled ? 'Install' : 'Remove') +
    ' -AppExecutable ' + quote(executable) + ' -OwnerSid ' + quote(sid) + ' -DataDirectory ' + quote(dataDir) + ' -Port ' + Number(port);
  const encoded = Buffer.from(command, 'utf16le').toString('base64');
  const launch = '$p=Start-Process -FilePath ' + quote(powershell) + " -Verb RunAs -Wait -PassThru -ArgumentList @('-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand'," + quote(encoded) + '); exit $p.ExitCode';
  try { await exec(powershell, powershellArguments(launch), { timeout: 120000, windowsHide: true }); }
  catch { throw new Error('Windows 后台服务设置未完成，请允许管理员确认，并检查安装位置与 Windows 服务日志'); }
  return readConnection(resources);
}
async function createLease({ connection, resources, onBusy = async () => {} }) {
  const { callServiceRpc } = await modules(resources), leaseId = randomBytes(16).toString('hex');
  let timer, busy = false, disposed = false, state = { running: false, mode: 'waiting', error: '' };
  const call = request => callServiceRpc({ endpoint: connection.endpoint, secret: connection.secret, request });
  async function acquire() {
    const result = await call({ op: 'claim', leaseId, pid: process.pid });
    state = { ...result, running: true, error: '' };
    if (!timer && !disposed) timer = setInterval(async () => {
      if (busy || disposed) return; busy = true;
      try { await acquire(); }
      catch (error) { state = { ...state, running: false, error: error.message }; if (error.code === 'SESSION_BUSY') await onBusy(); }
      finally { busy = false; }
    }, 2000).unref();
    return result;
  }
  return { acquire, state: () => state,
    async release() { disposed = true; clearInterval(timer); await call({ op: 'release', leaseId }).catch(() => {}); },
    dispose() { disposed = true; clearInterval(timer); },
  };
}
module.exports = { readConnection, configure, createLease };
