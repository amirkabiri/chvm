using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Microsoft.Win32.SafeHandles;

internal static class Program {
  [StructLayout(LayoutKind.Sequential)] struct Coord { public short X,Y; }
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  struct StartupInfo {
    public int size; public string reserved,desktop,title;
    public int x,y,xs,ys,xc,yc,fill,flags;
    public short show,pad; public IntPtr reserved2,stdIn,stdOut,stdErr;
  }
  [StructLayout(LayoutKind.Sequential)] struct StartupInfoEx { public StartupInfo basic; public IntPtr attrs; }
  [StructLayout(LayoutKind.Sequential)] struct ProcessInfo {
    public IntPtr process,thread; public uint pid,tid;
  }
  [DllImport("kernel32.dll",SetLastError=true)]
  static extern bool CreatePipe(out IntPtr read,out IntPtr write,IntPtr attributes,int size);
  [DllImport("kernel32.dll")] static extern int CreatePseudoConsole(Coord dims,IntPtr read,IntPtr write,uint flags,out IntPtr pty);
  [DllImport("kernel32.dll")] static extern void ClosePseudoConsole(IntPtr pty);
  [DllImport("kernel32.dll",SetLastError=true)]
  static extern bool InitializeProcThreadAttributeList(IntPtr list,int count,int flags,ref IntPtr size);
  [DllImport("kernel32.dll",SetLastError=true)]
  static extern bool UpdateProcThreadAttribute(IntPtr list,uint flags,IntPtr attr,IntPtr value,IntPtr size,IntPtr before,IntPtr returnLen);
  [DllImport("kernel32.dll")] static extern void DeleteProcThreadAttributeList(IntPtr list);
  [DllImport("kernel32.dll",SetLastError=true,CharSet=CharSet.Unicode)]
  static extern bool CreateProcessW(string app,StringBuilder cmd,IntPtr pa,IntPtr ta,
      bool inherit,uint flags,IntPtr env,string cwd,ref StartupInfoEx startup,out ProcessInfo info);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle,uint millis);
  [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr process,out uint code);
  [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr process,uint code);
  static void Close(ref IntPtr h) { if(h!=IntPtr.Zero) { CloseHandle(h); h=IntPtr.Zero; } }
  static int Main(string[] args) {
    if(args.Length!=0 || Environment.GetEnvironmentVariable("GITHUB_ACTIONS")!="true" ||
       Environment.GetEnvironmentVariable("GITHUB_REPOSITORY")!="amirkabiri/chvm" ||
       Environment.GetEnvironmentVariable("GITHUB_HEAD_REF")!="test/chvm-minimal-terminal-capture") return 2;
    IntPtr inRead=IntPtr.Zero,inWrite=IntPtr.Zero,outRead=IntPtr.Zero,outWrite=IntPtr.Zero,pty=IntPtr.Zero,attrs=IntPtr.Zero;
    ProcessInfo child=new ProcessInfo();
    Thread drain=null;
    bool initialized=false;
    Exception drainError=null;
    try {
      if(!CreatePipe(out inRead,out inWrite,IntPtr.Zero,0) || !CreatePipe(out outRead,out outWrite,IntPtr.Zero,0)) return 3;
      if(CreatePseudoConsole(new Coord{X=82,Y=20},inRead,outWrite,0,out pty)!=0) return 4;
      Close(ref inRead); Close(ref outWrite);
      var owner=new SafeFileHandle(outRead,true); outRead=IntPtr.Zero;
      drain=new Thread(delegate() {
        try {
          using(var pipe=new FileStream(owner,FileAccess.Read))
          using(var dest=Console.OpenStandardOutput()) {
            var chunk=new byte[512]; int amount,total=0;
            while((amount=pipe.Read(chunk,0,chunk.Length))>0) {
              total+=amount;
              if(total>65536) throw new InvalidDataException("unexpected PTY output size");
              dest.Write(chunk,0,amount); dest.Flush();
            }
          }
        } catch(Exception e) { drainError=e; }
      });
      drain.IsBackground=true; drain.Start();
      IntPtr size=IntPtr.Zero;
      InitializeProcThreadAttributeList(IntPtr.Zero,1,0,ref size);
      if(size.ToInt64()<=0 || size.ToInt64()>4096) return 5;
      attrs=Marshal.AllocHGlobal(size);
      initialized=InitializeProcThreadAttributeList(attrs,1,0,ref size);
      if(!initialized || !UpdateProcThreadAttribute(attrs,0,new IntPtr(0x00020016),pty,new IntPtr(IntPtr.Size),IntPtr.Zero,IntPtr.Zero)) return 5;
      var setup=new StartupInfoEx();
      setup.basic.size=Marshal.SizeOf(typeof(StartupInfoEx)); setup.attrs=attrs;
      var shell=Path.Combine(Environment.SystemDirectory,@"WindowsPowerShell\v1.0\powershell.exe");
      // This capture branch can start only the checked-in fixture script.
      var root=Environment.GetEnvironmentVariable("GITHUB_WORKSPACE");
      if(String.IsNullOrEmpty(root)) return 6;
      var script=Path.Combine(root,@"scripts\fixtures\live-pty-chromium\terminal.ps1");
      if(!File.Exists(script) || (File.GetAttributes(script)&FileAttributes.ReparsePoint)!=0) return 6;
      var command=new StringBuilder("\""+shell+"\" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File \""+script+"\"");
      if(!CreateProcessW(shell,command,IntPtr.Zero,IntPtr.Zero,false,0x00080000,IntPtr.Zero,null,ref setup,out child)) return 6;
      var stage=Environment.GetEnvironmentVariable("CHVM_DEMO_STAGE");
      var temp=Environment.GetEnvironmentVariable("RUNNER_TEMP");
      if(String.IsNullOrEmpty(stage) || String.IsNullOrEmpty(temp) ||
         !String.Equals(Path.GetDirectoryName(Path.GetFullPath(stage)),Path.GetFullPath(temp),StringComparison.OrdinalIgnoreCase) ||
         !System.Text.RegularExpressions.Regex.IsMatch(Path.GetFileName(stage),@"^chvm-m138-stage-[a-f0-9]{32}$")) return 9;
      using(var f=new FileStream(Path.Combine(stage,"owned-pty-child.pid"),FileMode.CreateNew,FileAccess.Write,FileShare.Read))
      using(var w=new StreamWriter(f,Encoding.ASCII)) w.Write(child.pid.ToString(System.Globalization.CultureInfo.InvariantCulture));
      uint code;
      if(WaitForSingleObject(child.process,210000)!=0 || !GetExitCodeProcess(child.process,out code) || code!=0) return 7;
      Close(ref inWrite);
      ClosePseudoConsole(pty); pty=IntPtr.Zero;
      return drain.Join(2500) && drainError==null ? 0 : 8;
    } finally {
      if(child.process!=IntPtr.Zero && WaitForSingleObject(child.process,0)==258) TerminateProcess(child.process,1);
      Close(ref child.thread); Close(ref child.process);
      Close(ref inRead); Close(ref inWrite); Close(ref outRead); Close(ref outWrite);
      if(pty!=IntPtr.Zero) ClosePseudoConsole(pty);
      if(initialized) DeleteProcThreadAttributeList(attrs);
      if(attrs!=IntPtr.Zero) Marshal.FreeHGlobal(attrs);
    }
  }
}
