using System;
using System.Text;
using Microsoft.Win32.SafeHandles;
using System.Runtime.InteropServices;

// Enumerate present interfaces only. Never open unrelated HID devices.
class Discover {
 [DllImport("hid.dll")] static extern void HidD_GetHidGuid(out Guid guid);
 [DllImport("cfgmgr32.dll",CharSet=CharSet.Unicode)] static extern int CM_Get_Device_Interface_List_SizeW(out uint count,ref Guid guid,string id,uint flags);
 [DllImport("cfgmgr32.dll",CharSet=CharSet.Unicode)] static extern int CM_Get_Device_Interface_ListW(ref Guid guid,string id,[Out] char[] list,uint count,uint flags);
 [DllImport("cfgmgr32.dll",CharSet=CharSet.Unicode)] static extern int CM_Locate_DevNodeW(out uint node,string id,uint flags);
 [DllImport("cfgmgr32.dll")] static extern int CM_Get_DevNode_Status(out uint status,out uint code,uint node,uint flags);
 static int Main(string[] args) {
  if(args.Length==0||args[0]!="--pipe")return Scan(args);
  while(Console.ReadLine()!=null){
   int rc=Scan(args);
   if(rc!=0)return rc;
   Console.WriteLine(".");
   Console.Out.Flush();
  }
  return 0;
 }
 static int Scan(string[] args){
  foreach(string id in args){
   if(id=="--pipe")continue;
   uint node,status,code;
   if(CM_Locate_DevNodeW(out node,id,0)==0 && CM_Get_DevNode_Status(out status,out code,node,0)==0 && code==43)Console.WriteLine("!43\t"+id);
  }
  Guid g; HidD_GetHidGuid(out g);
  uint n;
  if(CM_Get_Device_Interface_List_SizeW(out n,ref g,null,0)!=0)return 2;
  char[] list=new char[n];
  if(CM_Get_Device_Interface_ListW(ref g,null,list,n,0)!=0)return 3;
  foreach(var dev in new string(list).Split('\0')){
   if(!dev.StartsWith(@"\\?\hid#vid_1d6b&pid_0160#",StringComparison.OrdinalIgnoreCase))continue;
   var parts=dev.Split('#');
   const string root=@"SYSTEM\CurrentControlSet\Enum\";
   using(var hid=Microsoft.Win32.Registry.LocalMachine.OpenSubKey(root+@"HID\"+parts[1]+@"\"+parts[2]))
   using(var usb=Microsoft.Win32.Registry.LocalMachine.OpenSubKey(root+@"USB\"+parts[1])){
    if(hid==null||usb==null)continue;
    string id=hid.GetValue("ContainerID") as string;
    if(string.IsNullOrEmpty(id))continue;
    foreach(var serial in usb.GetSubKeyNames()){
     using(var device=usb.OpenSubKey(serial)){
      if(device!=null && string.Equals(id,device.GetValue("ContainerID") as string,StringComparison.OrdinalIgnoreCase))
       Console.WriteLine(serial+"\t"+dev);
     }
    }
   }
  }
  return 0;
 }
}
