Add-Type @'
using System;
using System.Runtime.InteropServices;
public class LaunchpadWindow {
 [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h,int n);
 [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
 [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,IntPtr p);
 [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
 [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a,uint b,bool attach);
 public static bool Activate(IntPtr h) {
  ShowWindowAsync(h,9); uint current=GetCurrentThreadId(), front=GetWindowThreadProcessId(GetForegroundWindow(),IntPtr.Zero); bool attached=current!=front && AttachThreadInput(current,front,true);
  try { BringWindowToTop(h); return SetForegroundWindow(h); } finally { if(attached)AttachThreadInput(current,front,false); }
 }
}
'@
function Find-LaunchpadWindow($target,$name) {
 $resolved=$target
 if ($target.EndsWith('.lnk',[System.StringComparison]::OrdinalIgnoreCase)) { try { $resolved=(New-Object -ComObject WScript.Shell).CreateShortcut($target).TargetPath } catch {} }
 $processes=@(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 })
 $exact=$processes | Where-Object { try { $_.Path -eq $resolved } catch { $false } } | Select-Object -First 1
 if($exact){return $exact}
 return $processes | Where-Object { $_.MainWindowTitle.IndexOf($name,[System.StringComparison]::OrdinalIgnoreCase) -ge 0 } | Select-Object -First 1
}
