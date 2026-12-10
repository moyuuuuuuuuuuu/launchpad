import { openShortcut } from './extended-platform.mjs';
export { getAudioDevices, setAudioDevice, setMicrophoneMuted, readClipboard, writeClipboard, wakeDisplay, createWakeDisplay, validateShortcut } from './extended-platform.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readdir, stat, readFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { powershellArguments, launchResult } from './windows-shell.mjs';

const exec = promisify(execFile);
const platform = process.platform;
const helpers = path.dirname(fileURLToPath(import.meta.url));
const hash = value => createHash('sha256').update(value).digest('hex').slice(0, 24);
async function run(file, args) {
  const result = await exec(file, args, { timeout: 12000, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
  return result.stdout.trim();
}
function ps(script) {
  return run('powershell.exe', powershellArguments(script));
}

export const system = { os: platform === 'darwin' ? 'mac' : platform === 'win32' ? 'windows' : 'linux', name: os.hostname() };
export { listRunningApps, controlRunningApp, runningAppsSupported } from './running-platform.mjs';
let cpuSample, cpuValue = null, sampledAt = 0;
export async function getMetrics() {
  const now = Date.now();
  if (now - sampledAt > 1500) {
    const next = os.cpus().reduce((acc, cpu) => { acc.idle += cpu.times.idle; acc.total += Object.values(cpu.times).reduce((a,b) => a+b,0); return acc; }, { idle: 0, total: 0 });
    if (cpuSample && next.total > cpuSample.total) cpuValue = Math.round(100 * (1 - (next.idle - cpuSample.idle) / (next.total - cpuSample.total)));
    cpuSample = next; sampledAt = now;
  }
  return { cpu: cpuValue, memoryUsed: os.totalmem() - os.freemem(), memoryTotal: os.totalmem(), system: os.release() };
}
export async function isAppRunning(app) {
  if (platform === 'darwin') { const data = JSON.parse(await run(path.join(helpers, 'native/mac-control'), ['state', app.target])); return !!data.running; }
  if (platform === 'win32') {
    const helper = await readFile(path.join(helpers, 'focus-windows.ps1'), 'utf8');
    const quote = value => "'" + value.replaceAll("'", "''") + "'";
    return (await ps(helper + '\n[bool](Find-LaunchpadWindow ' + quote(app.target) + ' ' + quote(app.name) + ')')) === 'True';
  }
  return null;
}
export async function getLockSupport() {
  if (platform !== 'darwin') return platform === 'win32';
  return !!JSON.parse(await run(path.join(helpers, 'native/mac-control'), ['check-lock'])).available;
}

export async function listInstalledApps() {
  if (platform === 'darwin') {
    const roots = ['/Applications', '/System/Applications', path.join(os.homedir(), 'Applications')];
    const items = [];
    async function scan(dir, depth = 0) {
      let entries;
      try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.name.endsWith('.app')) items.push({ id: hash(full), name: entry.name.slice(0, -4), target: full, kind: 'path' });
        else if (entry.isDirectory() && depth < 2 && !entry.name.startsWith('.')) await scan(full, depth + 1);
      }
    }
    for (const root of roots) await scan(root);
    return items.sort((a, b) => a.name.localeCompare(b.name, 'zh'));
  }
  if (platform === 'win32') {
    const output = await ps("[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new(); @(Get-StartApps | Sort-Object Name | Select-Object Name,AppID) | ConvertTo-Json -Compress");
    const parsed = JSON.parse(output || '[]');
    return (Array.isArray(parsed) ? parsed : [parsed]).map(item => ({ id: hash(item.AppID), name: item.Name, target: item.AppID, kind: 'aumid' }));
  }
  return [];
}

export async function validateCustomApp(name, target) {
  if (typeof name !== 'string' || !name.trim() || name.length > 80) throw new Error('请填写应用名称，最多 80 字');
  if (typeof target !== 'string' || target.length > 1024 || !path.isAbsolute(target)) throw new Error('请填写这台电脑上的绝对路径');
  const allowed = platform === 'darwin' ? ['.app'] : platform === 'win32' ? ['.exe', '.lnk'] : [];
  if (!allowed.includes(path.extname(target).toLowerCase())) throw new Error('Mac 请选择 .app；Windows 请选择 .exe 或 .lnk');
  const entry = await stat(target).catch(() => null);
  if (!entry) throw new Error('这台电脑上找不到这个路径');
  return { id: hash(target), name: name.trim(), target, kind: 'path' };
}

export async function launchApp(app) {
  if (['website','folder'].includes(app.kind)) return openShortcut(app);
  if (platform === 'darwin') {
    if (!(await stat(app.target).catch(() => null))) throw new Error('应用路径已失效，请重新选择电脑上安装的应用');
    const result = await run('/usr/bin/osascript', ['-l', 'JavaScript', path.join(helpers, 'focus-mac.js'), app.target]);
    const activation = JSON.parse(result);
    // Reopen through Launch Services also restores the application's normal window.
    await run('/usr/bin/open', ['-a', app.target]);
    return activation;
  }
  if (platform === 'win32') {
    const helper = await readFile(path.join(helpers, 'focus-windows.ps1'), 'utf8');
    const quote = value => "'" + value.replaceAll("'", "''") + "'";
    const script = helper + `\n$target=${quote(app.target)};$name=${quote(app.name)}; $window=Find-LaunchpadWindow $target $name; $mode='activated'; if(!$window) { $mode='launched'; ` + (app.kind === 'aumid' ? "Start-Process explorer.exe -ArgumentList ('shell:AppsFolder\\'+$target)" : 'Start-Process -FilePath $target') + `; for($i=0;$i -lt 12 -and !$window;$i++){Start-Sleep -Milliseconds 150;$window=Find-LaunchpadWindow $target $name} }; $focused=$false; if($window){$focused=[LaunchpadWindow]::Activate($window.MainWindowHandle)}; @{mode=$mode;focused=$focused} | ConvertTo-Json -Compress`;
    return launchResult(JSON.parse(await ps(script)));
  }
  throw new Error('当前控制端只提供 Windows / macOS 应用启动');
}

const audioPS = `
Add-Type @'
using System;
using System.Runtime.InteropServices;
[ComImport,Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioEndpointVolume {
 [PreserveSig] int RegisterControlChangeNotify(IntPtr p); [PreserveSig] int UnregisterControlChangeNotify(IntPtr p); [PreserveSig] int GetChannelCount(out uint n);
 [PreserveSig] int SetMasterVolumeLevel(float v,ref Guid g); [PreserveSig] int SetMasterVolumeLevelScalar(float v,ref Guid g);
 [PreserveSig] int GetMasterVolumeLevel(out float v); [PreserveSig] int GetMasterVolumeLevelScalar(out float v);
 [PreserveSig] int SetChannelVolumeLevel(uint n,float v,ref Guid g); [PreserveSig] int SetChannelVolumeLevelScalar(uint n,float v,ref Guid g);
 [PreserveSig] int GetChannelVolumeLevel(uint n,out float v); [PreserveSig] int GetChannelVolumeLevelScalar(uint n,out float v);
 [PreserveSig] int SetMute([MarshalAs(UnmanagedType.Bool)] bool m,ref Guid g); [PreserveSig] int GetMute([MarshalAs(UnmanagedType.Bool)] out bool m);
}
[ComImport,Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator { [PreserveSig] int NotImpl(); [PreserveSig] int GetDefaultAudioEndpoint(int f,int r,out IMMDevice d); }
[ComImport,Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice { [PreserveSig] int Activate(ref Guid id,int ctx,IntPtr p,[MarshalAs(UnmanagedType.IUnknown)] out object o); }
[ComImport,Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumerator {}
public class LaunchpadAudio {
 static IAudioEndpointVolume Get() { IMMDevice d; Marshal.ThrowExceptionForHR(((IMMDeviceEnumerator)new MMDeviceEnumerator()).GetDefaultAudioEndpoint(0,1,out d)); object o; Guid id=typeof(IAudioEndpointVolume).GUID; Marshal.ThrowExceptionForHR(d.Activate(ref id,23,IntPtr.Zero,out o)); return (IAudioEndpointVolume)o; }
 public static float Volume() { float v; Marshal.ThrowExceptionForHR(Get().GetMasterVolumeLevelScalar(out v)); return v; }
 public static bool Muted() { bool m; Marshal.ThrowExceptionForHR(Get().GetMute(out m)); return m; }
 public static void Set(float v) { Guid g=Guid.Empty; Marshal.ThrowExceptionForHR(Get().SetMasterVolumeLevelScalar(v,ref g)); }
 public static void Mute(bool m) { Guid g=Guid.Empty; Marshal.ThrowExceptionForHR(Get().SetMute(m,ref g)); }
}
'@
`;

export async function getAudio() {
  if (platform === 'darwin') {
    const raw = await run('/usr/bin/osascript', ['-e', 'set v to get volume settings', '-e', 'return (output volume of v as text) & "," & (output muted of v as text)']);
    const [volume, muted] = raw.split(',');
    return { volume: Number(volume), muted: muted === 'true', available: true };
  }
  if (platform === 'win32') {
    const raw = await ps(audioPS + '\n@{ volume=[math]::Round([LaunchpadAudio]::Volume()*100); muted=[LaunchpadAudio]::Muted(); available=$true } | ConvertTo-Json -Compress');
    return JSON.parse(raw);
  }
  return { volume: 0, muted: false, available: false };
}

export const actions = ['lock', 'shutdown', 'screenshot', 'desktop', 'mute', 'volume', 'playPause', 'next', 'previous'];
export function shutdownSystemCommand(osName, confirmed) {
  if (confirmed !== true) throw new Error('请先确认关闭这台电脑');
  if (osName === 'darwin') return ['/usr/bin/osascript', ['-e', 'tell application "System Events" to shut down']];
  if (osName === 'win32') return ['shutdown.exe', ['/s', '/t', '0']];
  throw new Error('当前系统不支持关机');
}
export function macSystemCommand(action) {
  if (action === 'desktop') return ['/usr/bin/open', ['-a', '/System/Applications/Mission Control.app', '--args', '1']];
  if (action === 'screenshot') return ['/usr/bin/open', ['-a', '/System/Applications/Utilities/Screenshot.app']];
  return null;
}
export async function performAction(action, value) {
  if (!actions.includes(action)) throw new Error('不支持的操作');
  if (action === 'shutdown') return run(...shutdownSystemCommand(platform, value));
  if (action === 'volume' && (!Number.isInteger(value) || value < 0 || value > 100)) throw new Error('音量必须是 0–100 的整数');
  if (action === 'mute' && typeof value !== 'boolean') throw new Error('静音值必须为布尔值');
  if (platform === 'darwin') {
    if (action === 'volume') return run('/usr/bin/osascript', ['-e', 'set volume output volume ' + value]);
    if (action === 'mute') return run('/usr/bin/osascript', ['-e', 'set volume output muted ' + value]);
    if (action === 'lock') {
      try { return await run(path.join(helpers, 'native/mac-control'), ['lock']); }
      catch (error) { throw new Error(error.code === 'ENOENT' ? '缺少 Mac 锁屏组件，请安装新版电脑控制端' : 'Mac 锁屏失败，请确认控制端支持当前系统版本'); }
    }
    const systemCommand = macSystemCommand(action);
    if (systemCommand) return run(...systemCommand);
    const key = { playPause: 16, next: 17, previous: 18 }[action];
    if (key) {
      const script = `ObjC.import('Cocoa'); ObjC.import('CoreGraphics'); const d=(${key}<<16)|(0xa<<8); const u=(${key}<<16)|(0xb<<8); [d,u].forEach(v=>{const e=$.NSEvent.otherEventWithTypeLocationModifierFlagsTimestampWindowNumberContextSubtypeData1Data2(14,$.NSMakePoint(0,0),0,0,0,null,8,v,-1); $.CGEventPost(0,e.CGEvent);});`;
      return run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script]);
    }
  }
  if (platform === 'win32') {
    if (action === 'volume') return ps(audioPS + '\n[LaunchpadAudio]::Set(' + (value / 100) + ')');
    if (action === 'mute') return ps(audioPS + '\n[LaunchpadAudio]::Mute($' + value + ')');
    if (action === 'lock') return run('rundll32.exe', ['user32.dll,LockWorkStation']);
    if (action === 'desktop') return ps('(New-Object -ComObject Shell.Application).ToggleDesktop()');
    if (action === 'screenshot') return run('explorer.exe', ['ms-screenclip:']);
    const key = { playPause: 0xB3, next: 0xB0, previous: 0xB1 }[action];
    if (key) return ps(`Add-Type 'using System;using System.Runtime.InteropServices;public class LaunchpadKeys{[DllImport("user32.dll")]public static extern void keybd_event(byte a,byte b,uint c,UIntPtr d);}'; [LaunchpadKeys]::keybd_event(${key},0,0,[UIntPtr]::Zero); [LaunchpadKeys]::keybd_event(${key},0,2,[UIntPtr]::Zero)`);
  }
  throw new Error('当前平台不支持该操作');
}
