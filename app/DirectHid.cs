using System;
using System.Diagnostics;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

// Scope: the two configured 1D6B:0160 display interfaces only. No feature IO or exclusive metadata probe.
static class DirectHid {
 const uint ShareReadWrite=3, ReadWrite=0xC0000000, Overlapped=0x40000000;
 const int ErrorPending=997, ErrorAborted=995;
 const uint WaitObject=0, WaitTimeout=258;
 const int Report=1025;
 [StructLayout(LayoutKind.Sequential)] struct Attr {public uint Size; public ushort Vid,Pid,Version;}
 [StructLayout(LayoutKind.Sequential)] struct Caps {
  public ushort Usage,Page,Input,Output,Feature;
  [MarshalAs(UnmanagedType.ByValArray, SizeConst=17)] public ushort[] Reserved;
  [MarshalAs(UnmanagedType.ByValArray, SizeConst=10)] public ushort[] Counts;
 }
 [StructLayout(LayoutKind.Sequential)] struct Ov {public UIntPtr Internal,High; public uint Offset,OffsetHigh; public IntPtr Event;}
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern SafeFileHandle CreateFile(string p,uint access,uint share,IntPtr sa,uint disp,uint flags,IntPtr template);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern SafeWaitHandle CreateEvent(IntPtr sa,bool manual,bool initial,string name);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool ResetEvent(SafeWaitHandle ev);
 [DllImport("kernel32.dll",SetLastError=true)] static extern uint WaitForSingleObject(SafeWaitHandle ev,uint ms);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool ReadFile(SafeFileHandle fd,IntPtr p,uint n,IntPtr sync,IntPtr ov);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool WriteFile(SafeFileHandle fd,IntPtr p,uint n,IntPtr sync,IntPtr ov);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetOverlappedResult(SafeFileHandle fd,IntPtr ov,out uint n,bool wait);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool CancelIoEx(SafeFileHandle fd,IntPtr ov);
 [DllImport("hid.dll",SetLastError=true)] [return:MarshalAs(UnmanagedType.U1)] static extern bool HidD_GetAttributes(SafeFileHandle fd,ref Attr attr);
 [DllImport("hid.dll",SetLastError=true)] [return:MarshalAs(UnmanagedType.U1)] static extern bool HidD_GetSerialNumberString(SafeFileHandle fd,[Out] byte[] serial,uint n);
 [DllImport("hid.dll",SetLastError=true)] [return:MarshalAs(UnmanagedType.U1)] static extern bool HidD_GetPreparsedData(SafeFileHandle fd,out IntPtr data);
 [DllImport("hid.dll")] [return:MarshalAs(UnmanagedType.U1)] static extern bool HidD_FreePreparsedData(IntPtr data);
 [DllImport("hid.dll")] static extern int HidP_GetCaps(IntPtr data,out Caps caps);
 [DllImport("hid.dll")] static extern int HidP_InitializeReportForID(int type,byte reportId,IntPtr preparsed,[Out] byte[] report,uint length);
 static string Last(string what) {int e=Marshal.GetLastWin32Error();return what+" Win32="+e+" "+new Win32Exception(e).Message;}
 static Caps Check(SafeFileHandle fd,string expect) {
  if(fd.IsInvalid) throw new IOException(Last("open"));
  var a=new Attr{Size=(uint)Marshal.SizeOf(typeof(Attr))};
  if(!HidD_GetAttributes(fd,ref a)||a.Vid!=0x1d6b||a.Pid!=0x0160) throw new IOException("HID attributes mismatch");
  byte[] bs=new byte[128];
  if(!HidD_GetSerialNumberString(fd,bs,(uint)bs.Length)) throw new IOException(Last("read serial"));
  if(!String.Equals(Encoding.Unicode.GetString(bs).TrimEnd('\0'),expect,StringComparison.Ordinal)) throw new IOException("HID serial mismatch");
  IntPtr prep;
  if(!HidD_GetPreparsedData(fd,out prep)) throw new IOException(Last("preparsed data"));
  try {
   Caps caps;
   if(HidP_GetCaps(prep,out caps)!=0x00110000) throw new IOException("HID caps unavailable");
   if(caps.Page!=0xff00||caps.Usage!=1||caps.Input!=Report||caps.Output!=Report||caps.Feature!=0) throw new IOException("HID report caps do not match this display protocol");
   // Microsoft's parser must accept report ID 0 in both directions for these exact collections.
   if(HidP_InitializeReportForID(0,0,prep,new byte[Report],Report)!=0x00110000||
      HidP_InitializeReportForID(1,0,prep,new byte[Report],Report)!=0x00110000) throw new IOException("HID report ID 0 not supported");
   return caps;
  } finally {HidD_FreePreparsedData(prep);}
 }
 static uint Transfer(SafeFileHandle fd,SafeWaitHandle ev,IntPtr ov,IntPtr p,bool write,int ms) {
  if(!ResetEvent(ev)) throw new IOException(Last("reset IO event"));
  Marshal.StructureToPtr(new Ov{Event=ev.DangerousGetHandle()},ov,false);
  bool result=write?WriteFile(fd,p,Report,IntPtr.Zero,ov):ReadFile(fd,p,Report,IntPtr.Zero,ov);
  if(!result) {
   int e=Marshal.GetLastWin32Error();
   if(e!=ErrorPending) throw new IOException((write?"write":"read")+" Win32="+e);
   uint w=WaitForSingleObject(ev,(uint)ms);
   if(w!=WaitObject) {
    CancelIoEx(fd,ov);
    // A stuck kernel request still owns the buffer. Never reuse/free before completion.
    if(WaitForSingleObject(ev,300)!=WaitObject) Environment.Exit(24);
    uint raced;
    if(GetOverlappedResult(fd,ov,out raced,false)) return raced;
    e=Marshal.GetLastWin32Error();
    if(w==WaitTimeout&&e==ErrorAborted) return 0;
    throw new IOException((write?"write":"read")+" cancellation Win32="+e);
   }
  }
  uint n;
  if(!GetOverlappedResult(fd,ov,out n,false)) throw new IOException(Last(write?"write result":"read result"));
  return n;
 }
 static byte[] Exact(Stream input,int n) {
  var b=new byte[n]; int at=0;
  while(at<n) {int k=input.Read(b,at,n-at);if(k<=0) throw new EndOfStreamException();at+=k;}
  return b;
 }
 static void Out(string s) {Console.WriteLine(s);Console.Out.Flush();}
 static int Main(string[] a) {
  try {
   if(a.Length!=3||(a[0]!="--caps"&&a[0]!="--pipe")||
      !a[1].StartsWith(@"\\?\hid#vid_1d6b&pid_0160#",StringComparison.OrdinalIgnoreCase)||
      a[2].Length<1||a[2].Length>128) return 2;
   foreach(char ch in a[2]) if(ch<0x21||ch>0x7e) return 2;
   bool probe=a[0]=="--caps";
   using(var fd=CreateFile(a[1],probe?0:ReadWrite,probe?ShareReadWrite:0,IntPtr.Zero,3,probe?0:Overlapped,IntPtr.Zero)) {
    var caps=Check(fd,a[2]);
    Out("CAPS FF00 0001 IN="+caps.Input+" OUT="+caps.Output+" FEATURE="+caps.Feature+" ID=0");
    if(probe) return 0;
    using(var evt=CreateEvent(IntPtr.Zero,true,false,null))
    using(var input=Console.OpenStandardInput()) {
     if(evt.IsInvalid) throw new IOException(Last("create IO event"));
     IntPtr ov=Marshal.AllocHGlobal(Marshal.SizeOf(typeof(Ov))),p=Marshal.AllocHGlobal(Report);
     try {
      while(true) {
       int cmd=input.ReadByte();
       if(cmd<0||cmd==3) {Out("BYE");return 0;}
       if(cmd==1) {
        int n=input.ReadByte()*256+input.ReadByte();
        if(n!=1&&n!=44) throw new IOException("bad report count");
        var data=Exact(input,n*Report);
        // Portable report framing only. Never pass native feature commands.
        for(int i=0;i<n;i++) {
         int j=i*Report; int type=data[j+1]; int seq=(data[j+7]<<8)+data[j+8];
         if(data[j]!=0|| (type!=0x5a&&type!=0x5c) || (type==0x5a&&n!=1) || (type==0x5c&&(n!=44||seq!=i||((data[j+5]<<8)+data[j+6])!=n||((data[j+2]<<8)+data[j+3])!=(i==43?296:1021))))
          throw new IOException("report shape rejected");
        }
        var sw=Stopwatch.StartNew();
        for(int i=0;i<n;i++) {
         int ms=(int)(1800-sw.ElapsedMilliseconds);
         if(ms<=0) throw new IOException("frame write deadline");
         Marshal.Copy(data,i*Report,p,Report);
         if(Transfer(fd,evt,ov,p,true,Math.Min(250,ms))!=Report) throw new IOException("HID write short/timeout at report "+i);
        }
        Out("WRITTEN "+n);
       } else if(cmd==2) {
        int ms=input.ReadByte()*256+input.ReadByte();
        if(ms<1||ms>1000) throw new IOException("bad read deadline");
        uint n=Transfer(fd,evt,ov,p,false,ms);
        if(n==0) Out("TIMEOUT");
        else {
         if(n!=Report) throw new IOException("HID input report short");
         var data=new byte[n]; Marshal.Copy(p,data,0,(int)n); Out("READ "+Convert.ToBase64String(data));
        }
       } else throw new IOException("unknown pipe opcode");
      }
     } finally {Marshal.FreeHGlobal(ov);Marshal.FreeHGlobal(p);}
    }
   }
  } catch(Exception e) {Out("ERROR "+e.Message.Replace('\n',' ').Replace('\r',' ')); return 1;}
 }
}
