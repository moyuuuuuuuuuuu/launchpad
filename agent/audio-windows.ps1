Add-Type @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
[StructLayout(LayoutKind.Sequential)] public struct LPKey { public Guid id; public uint pid; }
[StructLayout(LayoutKind.Explicit,Size=24)] public struct LPValue { [FieldOffset(0)] public ushort type; [FieldOffset(8)] public IntPtr value; }
[ComImport,Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface LPStore {
 [PreserveSig]int GetCount(out uint n);[PreserveSig]int GetAt(uint n,out LPKey k);[PreserveSig]int GetValue(ref LPKey k,out LPValue v);[PreserveSig]int SetValue(ref LPKey k,ref LPValue v);[PreserveSig]int Commit();
}
[ComImport,Guid("D666063F-1587-4E43-81F1-B948E807363F"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface LPDevice {
 [PreserveSig]int Activate(ref Guid id,int ctx,IntPtr p,[MarshalAs(UnmanagedType.IUnknown)]out object o);[PreserveSig]int OpenPropertyStore(int mode,out LPStore store);[PreserveSig]int GetId([MarshalAs(UnmanagedType.LPWStr)]out string id);[PreserveSig]int GetState(out uint state);
}
[ComImport,Guid("0BD7A1BE-7A1A-44DB-8397-C0A9D98F32BA"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface LPDevices { [PreserveSig]int GetCount(out uint n);[PreserveSig]int Item(uint n,out LPDevice d); }
[ComImport,Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface LPEnumerator {
 [PreserveSig]int EnumAudioEndpoints(int flow,uint mask,out LPDevices devices);[PreserveSig]int GetDefaultAudioEndpoint(int flow,int role,out LPDevice d);[PreserveSig]int GetDevice([MarshalAs(UnmanagedType.LPWStr)]string id,out LPDevice d);
}
[ComImport,Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class LPEnumeratorClass {}
[ComImport,Guid("5CDF2C82-841E-4546-9722-0CF74078229A"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface LPVolume {
 [PreserveSig]int RegisterControlChangeNotify(IntPtr p);[PreserveSig]int UnregisterControlChangeNotify(IntPtr p);[PreserveSig]int GetChannelCount(out uint n);
 [PreserveSig]int SetMasterVolumeLevel(float v,ref Guid g);[PreserveSig]int SetMasterVolumeLevelScalar(float v,ref Guid g);[PreserveSig]int GetMasterVolumeLevel(out float v);[PreserveSig]int GetMasterVolumeLevelScalar(out float v);
 [PreserveSig]int SetChannelVolumeLevel(uint n,float v,ref Guid g);[PreserveSig]int SetChannelVolumeLevelScalar(uint n,float v,ref Guid g);[PreserveSig]int GetChannelVolumeLevel(uint n,out float v);[PreserveSig]int GetChannelVolumeLevelScalar(uint n,out float v);
 [PreserveSig]int SetMute([MarshalAs(UnmanagedType.Bool)]bool m,ref Guid g);[PreserveSig]int GetMute([MarshalAs(UnmanagedType.Bool)]out bool m);
}
// Windows exposes enumeration publicly; default selection uses the OS policy COM interface.
[ComImport,Guid("F8679F50-850A-41CF-9C72-430F290290C8"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface LPPolicy {
 [PreserveSig]int GetMixFormat([MarshalAs(UnmanagedType.LPWStr)]string id,IntPtr p);[PreserveSig]int GetDeviceFormat([MarshalAs(UnmanagedType.LPWStr)]string id,int def,IntPtr p);[PreserveSig]int ResetDeviceFormat([MarshalAs(UnmanagedType.LPWStr)]string id);
 [PreserveSig]int SetDeviceFormat([MarshalAs(UnmanagedType.LPWStr)]string id,IntPtr p,IntPtr mix);[PreserveSig]int GetProcessingPeriod([MarshalAs(UnmanagedType.LPWStr)]string id,int def,IntPtr p,IntPtr min);[PreserveSig]int SetProcessingPeriod([MarshalAs(UnmanagedType.LPWStr)]string id,IntPtr p);
 [PreserveSig]int GetShareMode([MarshalAs(UnmanagedType.LPWStr)]string id,IntPtr p);[PreserveSig]int SetShareMode([MarshalAs(UnmanagedType.LPWStr)]string id,IntPtr p);[PreserveSig]int GetPropertyValue([MarshalAs(UnmanagedType.LPWStr)]string id,IntPtr k,IntPtr v);[PreserveSig]int SetPropertyValue([MarshalAs(UnmanagedType.LPWStr)]string id,IntPtr k,IntPtr v);
 [PreserveSig]int SetDefaultEndpoint([MarshalAs(UnmanagedType.LPWStr)]string id,int role);[PreserveSig]int SetEndpointVisibility([MarshalAs(UnmanagedType.LPWStr)]string id,int visible);
}
[ComImport,Guid("870AF99C-171D-4F9E-AF0D-E63DF40C2BC9")] class LPPolicyClass {}
public class LPEndpoint { public string id; public string name; public bool selected; }
public class LPMicrophone { public bool available;public bool muted;public string deviceId; }
public class LPRouteSnapshot { public LPEndpoint[] outputs; public LPEndpoint[] inputs; public LPMicrophone microphone; }
public static class LaunchpadEndpoints {
 [DllImport("ole32.dll")] static extern int PropVariantClear(ref LPValue v);
 static void Check(int hr){Marshal.ThrowExceptionForHR(hr);}
 static string Id(LPDevice d){string id;Check(d.GetId(out id));return id;}
 static string Default(LPEnumerator e,int flow){LPDevice d;if(e.GetDefaultAudioEndpoint(flow,1,out d)<0)return "";try{return Id(d);}finally{Marshal.ReleaseComObject(d);}}
 static LPEndpoint[] List(LPEnumerator e,int flow){LPDevices ds;Check(e.EnumAudioEndpoints(flow,1,out ds));try{uint n;Check(ds.GetCount(out n));var result=new List<LPEndpoint>();string selected=Default(e,flow);for(uint i=0;i<n;i++){LPDevice d;Check(ds.Item(i,out d));try{string id=Id(d),name=id;LPStore store;Check(d.OpenPropertyStore(0,out store));try{var key=new LPKey{id=new Guid("A45C254E-DF1C-4EFD-8020-67D146A850E0"),pid=14};LPValue value;Check(store.GetValue(ref key,out value));try{if(value.type==31)name=Marshal.PtrToStringUni(value.value);}finally{PropVariantClear(ref value);}}finally{Marshal.ReleaseComObject(store);}result.Add(new LPEndpoint{id=id,name=name,selected=id==selected});}finally{Marshal.ReleaseComObject(d);}}return result.ToArray();}finally{Marshal.ReleaseComObject(ds);}}
 static LPVolume Input(LPEnumerator e){LPDevice d;Check(e.GetDefaultAudioEndpoint(1,1,out d));try{object o;Guid id=typeof(LPVolume).GUID;Check(d.Activate(ref id,23,IntPtr.Zero,out o));return (LPVolume)o;}finally{Marshal.ReleaseComObject(d);}}
 static LPMicrophone Mic(LPEnumerator e){try{LPVolume v=Input(e);try{bool muted;Check(v.GetMute(out muted));return new LPMicrophone{available=true,muted=muted,deviceId=Default(e,1)};}finally{Marshal.ReleaseComObject(v);}}catch{return new LPMicrophone{available=false,deviceId=""};}}
 public static LPRouteSnapshot Snapshot(){LPEnumerator e=(LPEnumerator)new LPEnumeratorClass();try{return new LPRouteSnapshot{outputs=List(e,0),inputs=List(e,1),microphone=Mic(e)};}finally{Marshal.ReleaseComObject(e);}}
 public static void Select(string id,int flow){LPEnumerator e=(LPEnumerator)new LPEnumeratorClass();try{bool exists=false;foreach(var d in List(e,flow))if(d.id==id)exists=true;if(!exists)throw new Exception("Audio device is no longer connected");LPPolicy p=(LPPolicy)new LPPolicyClass();try{for(int role=0;role<3;role++)Check(p.SetDefaultEndpoint(id,role));}finally{Marshal.ReleaseComObject(p);}}finally{Marshal.ReleaseComObject(e);}}
 public static LPMicrophone Mute(bool muted){LPEnumerator e=(LPEnumerator)new LPEnumeratorClass();try{LPVolume v=Input(e);try{Guid g=Guid.Empty;Check(v.SetMute(muted,ref g));}finally{Marshal.ReleaseComObject(v);}return Mic(e);}finally{Marshal.ReleaseComObject(e);}}
}
'@
