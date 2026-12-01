Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
public class LaunchpadSwitcher {
 [StructLayout(LayoutKind.Sequential)] struct K { public ushort vk,scan;public uint flags,time;public UIntPtr extra; }
 [StructLayout(LayoutKind.Sequential)] struct M {public int x,y;public uint data,flags,time;public UIntPtr extra;}
 [StructLayout(LayoutKind.Explicit)] struct U {[FieldOffset(0)]public K k;[FieldOffset(0)]public M m;}
 [StructLayout(LayoutKind.Sequential)] struct I {public uint type;public U u;}
 [DllImport("user32.dll",SetLastError=true)] static extern uint SendInput(uint count,I[] input,int size);
 [DllImport("user32.dll")] static extern IntPtr OpenInputDesktop(uint flags,bool inherit,uint access);
 [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
 [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
 public static void Check(){IntPtr desktop=OpenInputDesktop(0,false,0x0100);if(desktop==IntPtr.Zero)throw new Exception("请先在电脑上解锁，再切换应用");CloseDesktop(desktop);foreach(int key in new int[]{0x12,0x10,0x11,0x5b,0x5c})if(GetAsyncKeyState(key)<0)throw new Exception("请先松开电脑键盘上的修饰键");}
 public static void Key(ushort key,bool down){I i=new I();i.type=1;i.u.k.vk=key;i.u.k.flags=down?0u:2u;if(SendInput(1,new I[]{i},Marshal.SizeOf(typeof(I)))!=1)throw new Exception("系统拒绝切换按键，请确认电脑已解锁，且目标应用没有以管理员身份运行");}
 public static void Tap(ushort key){Key(key,true);Key(key,false);}
 public static void Step(int delta){if(delta==0||Math.Abs(delta)>5)throw new Exception("切换步数无效");try{if(delta<0)Key(0x10,true);for(int n=0;n<Math.Abs(delta);n++)Tap(9);}finally{if(delta<0)Key(0x10,false);}}
 public static string ReadLine(){var read=Task.Run(()=>Console.In.ReadLine());return read.Wait(10000)?read.Result:null;}
}
'@
$held=$false
try {
 while($true){
  $line=[LaunchpadSwitcher]::ReadLine()
  if($null -eq $line){break}
  $request=$line|ConvertFrom-Json
  $errorText=$null
  try {
   switch($request.command){
    'begin' {if($held){throw '切换会话已经开始'};[LaunchpadSwitcher]::Check();$held=$true;[LaunchpadSwitcher]::Key(0x12,$true);[LaunchpadSwitcher]::Tap(9)}
    'step' {if(!$held){throw '切换会话已结束'};[LaunchpadSwitcher]::Step([int]$request.delta)}
    'ping' {}
    'commit' {if($held){[LaunchpadSwitcher]::Key(0x12,$false);$held=$false}}
    'cancel' {if($held){[LaunchpadSwitcher]::Tap(27);[LaunchpadSwitcher]::Key(0x12,$false);$held=$false}}
    default {throw '未知切换操作'}
   }
  }catch{$errorText=$_.Exception.Message}
  if($errorText){@{id=$request.id;error=$errorText}|ConvertTo-Json -Compress}else{@{id=$request.id;ok=$true}|ConvertTo-Json -Compress}
  if($errorText -or $request.command -eq 'commit' -or $request.command -eq 'cancel'){break}
 }
} finally {if($held){try{[LaunchpadSwitcher]::Tap(27)}finally{[LaunchpadSwitcher]::Key(0x12,$false)}}}
