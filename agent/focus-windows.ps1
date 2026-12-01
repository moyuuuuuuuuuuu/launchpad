Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Diagnostics;
using System.Text;
using System.Threading;
public class LaunchpadWindow {
 [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h,int n);
 [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
 [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,IntPtr p);
 [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
 [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a,uint b,bool attach);
 [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
 [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h,StringBuilder text,int count);
 delegate bool WindowCallback(IntPtr h,IntPtr data);
 [DllImport("user32.dll")] static extern bool EnumWindows(WindowCallback callback,IntPtr data);
 [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent,WindowCallback callback,IntPtr data);
 [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access,bool inherit,uint id);
 [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern int GetApplicationUserModelId(IntPtr p,ref uint length,StringBuilder id);
 [DllImport("user32.dll",EntryPoint="GetWindowThreadProcessId")] static extern uint WindowProcess(IntPtr h,out uint id);
 static bool Matches(IntPtr h,string target,string resolved) {
  uint id;WindowProcess(h,out id);IntPtr process=OpenProcess(0x1000,false,id);
  try {
   if(process!=IntPtr.Zero){uint length=512;var appId=new StringBuilder((int)length);if(GetApplicationUserModelId(process,ref length,appId)==0&&String.Equals(appId.ToString(),target,StringComparison.OrdinalIgnoreCase))return true;}
   if(!String.IsNullOrEmpty(resolved)){try{return String.Equals(Process.GetProcessById((int)id).MainModule.FileName,resolved,StringComparison.OrdinalIgnoreCase);}catch{}}
   return false;
  }finally{if(process!=IntPtr.Zero)CloseHandle(process);}
 }
 public static IntPtr Find(string target,string resolved,string name) {
  IntPtr exact=IntPtr.Zero,fallback=IntPtr.Zero;
  EnumWindows((h,data)=>{
   if(!IsWindowVisible(h))return true;
   bool match=Matches(h,target,resolved);
   // Store apps may own their visible window through ApplicationFrameHost.
   if(!match&&target.Contains("!"))EnumChildWindows(h,(child,unused)=>{if(Matches(child,target,resolved)){match=true;return false;}return true;},IntPtr.Zero);
   if(match){exact=h;return false;}
   var text=new StringBuilder(2048);GetWindowText(h,text,text.Capacity);
   string title=text.ToString().Replace("\u200b","").Replace("\u200e","").Replace("\u200f","");
   if(fallback==IntPtr.Zero&&!String.IsNullOrWhiteSpace(name)&&title.IndexOf(name,StringComparison.OrdinalIgnoreCase)>=0)fallback=h;
   return true;
  },IntPtr.Zero);
  return exact!=IntPtr.Zero?exact:fallback;
 }
 public static bool Activate(IntPtr h) {
  ShowWindowAsync(h,IsIconic(h)?9:5);
  uint current=GetCurrentThreadId(),front=GetWindowThreadProcessId(GetForegroundWindow(),IntPtr.Zero),target=GetWindowThreadProcessId(h,IntPtr.Zero);
  bool frontAttached=current!=front&&AttachThreadInput(current,front,true),targetAttached=current!=target&&target!=front&&AttachThreadInput(current,target,true);
  try {BringWindowToTop(h);SetForegroundWindow(h);}finally{if(targetAttached)AttachThreadInput(current,target,false);if(frontAttached)AttachThreadInput(current,front,false);}
  for(int i=0;i<5;i++){if(GetForegroundWindow()==h)return true;Thread.Sleep(50);}return false;
 }
}
'@
function Find-LaunchpadWindow($target,$name) {
 $resolved=$target
 if ($target.EndsWith('.lnk',[System.StringComparison]::OrdinalIgnoreCase)) { try { $resolved=(New-Object -ComObject WScript.Shell).CreateShortcut($target).TargetPath } catch {} }
 if (![IO.Path]::IsPathRooted($target)) {
  if(!$script:LaunchpadTargets){$script:LaunchpadTargets=@{};try{foreach($item in (New-Object -ComObject Shell.Application).NameSpace('shell:AppsFolder').Items()){$script:LaunchpadTargets[$item.Path]=$item.ExtendedProperty('System.Link.TargetParsingPath')}}catch{}}
  $resolved=$script:LaunchpadTargets[$target]
 }
 $handle=[LaunchpadWindow]::Find($target,$resolved,$name)
 if($handle -ne [IntPtr]::Zero){return [pscustomobject]@{MainWindowHandle=$handle}}
}
