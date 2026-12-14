using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

internal static class DemoTerminalCapture {
    [StructLayout(LayoutKind.Sequential)]
    private struct RECT { public int L,T,R,B; }
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] private static extern bool GetClientRect(IntPtr hwnd, out RECT rect);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetClassName(IntPtr hwnd, StringBuilder text, int max);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int max);
    [DllImport("user32.dll")] private static extern bool PrintWindow(IntPtr hwnd, IntPtr dc, uint flags);
    private static bool Owned(IntPtr hwnd, string title) {
        var text = new StringBuilder(150);
        if (hwnd == IntPtr.Zero || !IsWindowVisible(hwnd) || GetClassName(hwnd,text,text.Capacity)==0 ||
            text.ToString()!="ConsoleWindowClass") return false;
        text.Clear();
        if (GetWindowText(hwnd,text,text.Capacity)==0 || text.ToString()!=title) return false;
        uint pid;
        if (GetWindowThreadProcessId(hwnd, out pid)==0 || pid==0) return false;
        using(var process = Process.GetProcessById((int)pid)) {
            var expected=Path.Combine(Environment.SystemDirectory,"conhost.exe");
            return !process.HasExited && String.Equals(process.MainModule.FileName,expected,StringComparison.OrdinalIgnoreCase);
        }
    }
    private static bool Frame(IntPtr hwnd, string title, string path) {
        RECT r;
        if (!Owned(hwnd,title) || !GetClientRect(hwnd,out r) || r.L!=0 || r.T!=0 || r.R<400 || r.R>2200 || r.B<150 || r.B>1300)
            return false;
        using(var b = new Bitmap(r.R,r.B,PixelFormat.Format24bppRgb)) {
            bool printed;
            using(var g = Graphics.FromImage(b)) {
                var dc=g.GetHdc();
                try { printed=PrintWindow(hwnd,dc,1); } finally { g.ReleaseHdc(dc); }
            }
            if (!printed || !Owned(hwnd,title)) return false;
            int content=0;
            for(int y=0;y<b.Height;y+=3) for(int x=0;x<b.Width;x+=3) {
                Color p=b.GetPixel(x,y);
                if(p.R>100 || p.G>100 || p.B>100) content++;
            }
            if(content<90) return false;
            b.Save(path,ImageFormat.Png);
            return true;
        }
    }
    static int Main() {
        var stage=Environment.GetEnvironmentVariable("CHVM_DEMO_STAGE");
        var output=Environment.GetEnvironmentVariable("CHVM_DEMO_EVIDENCE");
        var title=Environment.GetEnvironmentVariable("CHVM_DEMO_TITLE") ?? "";
        if(Environment.GetEnvironmentVariable("GITHUB_ACTIONS")!="true" ||
           Environment.GetEnvironmentVariable("GITHUB_HEAD_REF")!="test/readme-live-terminal-138" ||
           stage==null || output==null ||
           !System.Text.RegularExpressions.Regex.IsMatch(title,@"^chvm demo [a-f0-9]{32}$") ||
           !String.Equals(Path.GetDirectoryName(stage),Environment.GetEnvironmentVariable("RUNNER_TEMP"),StringComparison.OrdinalIgnoreCase) ||
           !String.Equals(output,Path.Combine(Environment.GetEnvironmentVariable("RUNNER_TEMP"),"chvm-m138-demo-evidence"),StringComparison.OrdinalIgnoreCase)) return 2;
        var hwndPath=Path.Combine(stage,"console.hwnd");
        var clock=Stopwatch.StartNew();
        long hwnd=0;
        while(clock.ElapsedMilliseconds<12000 && hwnd==0) {
            if(File.Exists(hwndPath)) long.TryParse(File.ReadAllText(hwndPath),out hwnd);
            if(hwnd==0 || !Owned(new IntPtr(hwnd),title)) { hwnd=0; Thread.Sleep(100); }
        }
        var window=new IntPtr(hwnd);
        if(!Owned(window,title)) return 3;
        foreach(var part in new[]{"ls","install","installed","open"}) {
            var start=Path.Combine(stage,"shot-"+part);
            var end=Path.Combine(stage,"done-"+part);
            clock.Restart();
            while(!File.Exists(start)) {
                if(clock.ElapsedMilliseconds>240000 || !Owned(window,title)) return 4;
                Thread.Sleep(40);
            }
            int n=0, attempts=0;
            while((!File.Exists(end) || n<4) && n<35 && attempts<45) {
                if(Frame(window,title,Path.Combine(output,"terminal-"+part+"-"+n.ToString("D3")+".png"))) n++;
                attempts++;
                Thread.Sleep(110);
            }
            if(n<4) return 5;
        }
        return 0;
    }
}
