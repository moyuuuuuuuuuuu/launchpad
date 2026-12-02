param([string]$Operation = 'list', [int]$TaskPid = 0, [string]$StartedAt = '', [string]$Target = '')
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()
trap { @{error=$_.Exception.Message} | ConvertTo-Json -Compress; exit 0 }
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System;
using System.Collections.Generic;
using System.Threading;
using System.Runtime.InteropServices;
public class LaunchpadTaskWindow {
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr h, int n);
 [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
 [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
 [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
 [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint id);
 [DllImport("user32.dll",EntryPoint="GetWindowThreadProcessId")] static extern uint WindowThread(IntPtr h,IntPtr id);
 [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
 [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a,uint b,bool attach);
 [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h,uint m,IntPtr w,IntPtr l);
 delegate bool WindowCallback(IntPtr h,IntPtr data);
 [DllImport("user32.dll")] static extern bool EnumWindows(WindowCallback callback,IntPtr data);
 public static IntPtr[] Windows(int pid) {
  var windows=new List<IntPtr>();
  EnumWindows((h,d)=>{uint owner;GetWindowThreadProcessId(h,out owner);if(owner==pid&&IsWindowVisible(h))windows.Add(h);return true;},IntPtr.Zero);
  return windows.ToArray();
 }
 public static bool Minimized(int pid) {var windows=Windows(pid);return windows.Length>0&&Array.TrueForAll(windows,h=>IsIconic(h));}
 public static bool Minimize(int pid) {
  var windows=Windows(pid);if(windows.Length==0)return false;
  foreach(var h in windows)ShowWindowAsync(h,6);
  for(int i=0;i<20;i++){if(Minimized(pid))return true;Thread.Sleep(50);}return false;
 }
 public static bool Close(int pid) {var windows=Windows(pid);bool sent=windows.Length>0;foreach(var h in windows)sent=PostMessage(h,0x0010,IntPtr.Zero,IntPtr.Zero)&&sent;return sent;}
 public static bool Activate(IntPtr h,int pid) {
  foreach(var w in Windows(pid))if(IsIconic(w))ShowWindowAsync(w,9);
  ShowWindowAsync(h,IsIconic(h)?9:5);
  uint current=GetCurrentThreadId(),front=WindowThread(GetForegroundWindow(),IntPtr.Zero),target=WindowThread(h,IntPtr.Zero);
  bool a=current!=front&&AttachThreadInput(current,front,true),b=current!=target&&target!=front&&AttachThreadInput(current,target,true);
  try {BringWindowToTop(h);SetForegroundWindow(h);} finally {if(b)AttachThreadInput(current,target,false);if(a)AttachThreadInput(current,front,false);}
  for(int i=0;i<10;i++){if(GetForegroundWindow()==h)return true;Thread.Sleep(50);}return false;
 }
}
'@
function Can-QuitTask($Process) {
 return $Process.ProcessName -notmatch '^(explorer|ApplicationFrameHost|ShellExperienceHost|StartMenuExperienceHost|SearchHost|SystemSettings|launchpad.*)$' -and $Process.MainWindowTitle -notlike '*启动台*'
}
function Task-Icon($File) {
 $icon = $null; $bitmap = $null; $stream = $null
 try {
  $icon = [Drawing.Icon]::ExtractAssociatedIcon($File)
  $bitmap = $icon.ToBitmap(); $stream = [IO.MemoryStream]::new()
  $bitmap.Save($stream, [Drawing.Imaging.ImageFormat]::Png)
  return 'data:image/png;base64,' + [Convert]::ToBase64String($stream.ToArray())
 } catch { return '' }
 finally { if($stream){$stream.Dispose()}; if($bitmap){$bitmap.Dispose()}; if($icon){$icon.Dispose()} }
}
if ($Operation -eq 'list') {
 $front = [LaunchpadTaskWindow]::GetForegroundWindow()
 $apps = @(foreach ($item in Get-Process) {
  try {
   if ($item.MainWindowHandle -eq [IntPtr]::Zero -or !$item.Path -or $item.ProcessName -eq 'ApplicationFrameHost') { continue }
   $windows=[LaunchpadTaskWindow]::Windows($item.Id)
   if($windows.Length -eq 0){continue}
   $name=$item.MainModule.FileVersionInfo.FileDescription
   if([string]::IsNullOrWhiteSpace($name)){$name=$item.ProcessName}
   @{pid=$item.Id; startedAt=$item.StartTime.ToUniversalTime().Ticks.ToString(); target=$item.Path;
    name=$name; active=($windows -contains $front); minimized=[LaunchpadTaskWindow]::Minimized($item.Id);
    canMinimize=$true; canQuit=(Can-QuitTask $item); iconData=(Task-Icon $item.Path)}
  } catch { continue }
 })
 @{protocol=1;apps=$apps} | ConvertTo-Json -Depth 4 -Compress
 exit
}
if ($Operation -notin @('activate', 'minimize', 'quit') -or $TaskPid -le 0) { throw '应用操作无效' }
$item = Get-Process -Id $TaskPid -ErrorAction SilentlyContinue
if (!$item -or $item.StartTime.ToUniversalTime().Ticks.ToString() -cne $StartedAt -or $item.Path -ine $Target -or $item.MainWindowHandle -eq [IntPtr]::Zero) { throw '应用已退出或重新启动，请刷新列表' }
if ($Operation -eq 'activate') {
 if (![LaunchpadTaskWindow]::Activate($item.MainWindowHandle,$item.Id)) { throw '无法切换到应用，请在电脑上检查' }
 @{status='activated'} | ConvertTo-Json -Compress
} elseif ($Operation -eq 'minimize') {
 if (![LaunchpadTaskWindow]::Minimize($item.Id)) { throw '窗口未完成最小化，请在电脑上检查权限或应用状态' }
 @{status='minimized'} | ConvertTo-Json -Compress
} else {
 if (!(Can-QuitTask $item)) { throw '此应用需要在电脑上退出' }
 if (![LaunchpadTaskWindow]::Close($item.Id)) { throw '应用未接受退出请求，请在电脑上检查' }
 $exited = $item.WaitForExit(1500)
 @{status=$(if($exited){'exited'}else{'pending'})} | ConvertTo-Json -Compress
}
