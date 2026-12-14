using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

// Capture capability only: no browser, network, screen scrape or desktop capture.
internal static class InertWindowCapture
{
    private const int Width = 640;
    private const int Height = 360;
    private const string Title = "chvm inert owned-window capture canary";
    private static readonly Color Canvas = Color.FromArgb(24, 40, 64);
    private static readonly Color Swatch = Color.FromArgb(252, 204, 78);
    private static readonly Color Panel = Color.FromArgb(54, 182, 152);

    [StructLayout(LayoutKind.Sequential)]
    private struct Rect { public int Left, Top, Right, Bottom; }

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetClientRect(IntPtr window, out Rect rect);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool IsWindowVisible(IntPtr window);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool PrintWindow(IntPtr window, IntPtr hdc, uint flags);

    [STAThread]
    private static int Main(string[] args)
    {
        if (args.Length == 1 && args[0] == "--show")
        {
            Application.EnableVisualStyles();
            Application.Run(new Fixture());
            return 0;
        }
        var output = Path.Combine(Environment.GetEnvironmentVariable("RUNNER_TEMP") ?? "", "chvm-inert-window-capture.png");
        if (args.Length != 1 || !Path.IsPathRooted(output) ||
            !String.Equals(Path.GetFullPath(args[0]), output, StringComparison.OrdinalIgnoreCase) ||
            File.Exists(output))
            return 2;

        var self = Process.GetCurrentProcess().MainModule.FileName;
        using (var child = Process.Start(new ProcessStartInfo(self, "--show") { UseShellExecute = false }))
        {
            try
            {
                var clock = Stopwatch.StartNew();
                while (clock.ElapsedMilliseconds < 10000)
                {
                    if (child.HasExited) break;
                    child.Refresh();
                    var window = child.MainWindowHandle;
                    if (OwnsWindow(child, self, window) && Capture(child, self, window, output))
                    {
                        Console.WriteLine("Captured the owned inert client region; dimensions and three fixture pixels verified.");
                        return 0;
                    }
                    Thread.Sleep(150);
                }
                Console.Error.WriteLine("No verified inert client image; no screenshot saved.");
                return 1;
            }
            finally
            {
                if (!child.HasExited)
                {
                    child.CloseMainWindow();
                    if (!child.WaitForExit(3000))
                    {
                        child.Kill();
                        if (!child.WaitForExit(3000)) throw new InvalidOperationException("Owned inert fixture did not exit.");
                    }
                }
            }
        }
    }

    private static bool OwnsWindow(Process child, string self, IntPtr window)
    {
        uint owner;
        return window != IntPtr.Zero && !child.HasExited && IsWindowVisible(window) &&
            GetWindowThreadProcessId(window, out owner) != 0 && owner == (uint)child.Id &&
            String.Equals(child.MainModule.FileName, self, StringComparison.OrdinalIgnoreCase) &&
            String.Equals(child.MainWindowTitle, Title, StringComparison.Ordinal);
    }

    private static bool Capture(Process child, string self, IntPtr window, string output)
    {
        Rect rect;
        if (!GetClientRect(window, out rect) || rect.Left != 0 || rect.Top != 0 ||
            rect.Right != Width || rect.Bottom != Height)
            return false;
        using (var image = new Bitmap(Width, Height, PixelFormat.Format32bppRgb))
        using (var graphics = Graphics.FromImage(image))
        {
            var hdc = graphics.GetHdc();
            bool printed;
            try { printed = PrintWindow(window, hdc, 1); } // PW_CLIENTONLY, never the desktop DC
            finally { graphics.ReleaseHdc(hdc); }
            if (!printed || !OwnsWindow(child, self, window) ||
                image.GetPixel(15, 15).ToArgb() != Canvas.ToArgb() ||
                image.GetPixel(565, 80).ToArgb() != Swatch.ToArgb() ||
                image.GetPixel(100, 220).ToArgb() != Panel.ToArgb())
                return false;
            image.Save(output, ImageFormat.Png);
            return true;
        }
    }

    private sealed class Fixture : Form
    {
        public Fixture()
        {
            Text = Title;
            AutoScaleMode = AutoScaleMode.None;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            ClientSize = new Size(InertWindowCapture.Width, InertWindowCapture.Height);
            StartPosition = FormStartPosition.CenterScreen;
            MaximizeBox = false;
        }

        protected override void OnPaint(PaintEventArgs args)
        {
            args.Graphics.Clear(Canvas);
            using (var swatch = new SolidBrush(Swatch))
            using (var panel = new SolidBrush(Panel))
            using (var font = new Font(FontFamily.GenericSansSerif, 19))
            {
                args.Graphics.FillRectangle(swatch, 512, 45, 96, 72);
                args.Graphics.FillRectangle(panel, 48, 180, 550, 132);
                args.Graphics.DrawString("INERT WINDOW CAPTURE CANARY", font, Brushes.White, 35, 47);
                args.Graphics.DrawString("Synthetic fixture. No browser or desktop pixels.", SystemFonts.MessageBoxFont, Brushes.White, 39, 106);
            }
        }
    }
}
