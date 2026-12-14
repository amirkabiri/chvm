using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

// Compatibility fixture capture only. Never creates a desktop/screen DC.
internal static class CaptureOwnedClient
{
    [StructLayout(LayoutKind.Sequential)]
    private struct Rect { public int Left, Top, Right, Bottom; }

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetClientRect(IntPtr window, out Rect rect);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool IsWindowVisible(IntPtr window);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool PrintWindow(IntPtr window, IntPtr hdc, uint flags);

    private static int Main(string[] args)
    {
        int pid;
        if (args.Length != 4 || Environment.GetEnvironmentVariable("GITHUB_ACTIONS") != "true" ||
            !Int32.TryParse(args[0], NumberStyles.None, CultureInfo.InvariantCulture, out pid) || pid <= 0)
            return 2;
        var output = Path.Combine(Environment.GetEnvironmentVariable("RUNNER_TEMP"),
            "chvm-m138-demo-evidence", "owned-client.png");
        if (!String.Equals(Path.GetFullPath(args[3]), output, StringComparison.OrdinalIgnoreCase) ||
            File.Exists(output) || !String.Equals(Path.GetFileName(args[1]), "chrome.exe", StringComparison.OrdinalIgnoreCase) ||
            !System.Text.RegularExpressions.Regex.IsMatch(args[2], "^chvm local Chromium demo [a-f0-9]{24}$"))
            return 2;
        using (var browser = Process.GetProcessById(pid))
        {
            var clock = Stopwatch.StartNew();
            while (clock.ElapsedMilliseconds < 8000)
            {
                if (browser.HasExited) break;
                browser.Refresh();
                var window = browser.MainWindowHandle;
                if (OwnsWindow(browser, args[1], args[2], window) &&
                    (Capture(browser, args[1], args[2], window, output, 1) ||
                     Capture(browser, args[1], args[2], window, output, 3)))
                {
                    for (int n = 0; n < 18; n++)
                    {
                        var frame = Path.Combine(Path.GetDirectoryName(output), "browser-" + n.ToString("D3") + ".png");
                        if (!Capture(browser, args[1], args[2], window, frame, 1) &&
                            !Capture(browser, args[1], args[2], window, frame, 3)) return 1;
                        Thread.Sleep(120);
                    }
                    return 0;
                }
                Thread.Sleep(120);
            }
        }
        return 1; // Fail closed: no verified fixture pixels, no artifact.
    }

    private static bool OwnsWindow(Process browser, string image, string title, IntPtr window)
    {
        uint owner;
        return window != IntPtr.Zero && !browser.HasExited && IsWindowVisible(window) &&
            GetWindowThreadProcessId(window, out owner) != 0 && owner == (uint)browser.Id &&
            String.Equals(browser.MainModule.FileName, image, StringComparison.OrdinalIgnoreCase) &&
            browser.MainWindowTitle.StartsWith(title, StringComparison.Ordinal);
    }

    private static bool Capture(Process browser, string expectedImage, string title,
                                IntPtr window, string output, uint flags)
    {
        Rect rect;
        if (!GetClientRect(window, out rect) || rect.Left != 0 || rect.Top != 0 ||
            rect.Right < 640 || rect.Right > 1600 || rect.Bottom < 360 || rect.Bottom > 1000)
            return false;

        using (var image = new Bitmap(rect.Right, rect.Bottom, PixelFormat.Format24bppRgb))
        {
            bool printed;
            using (var graphics = Graphics.FromImage(image))
            {
                var hdc = graphics.GetHdc();
                try { printed = PrintWindow(window, hdc, flags); }
                finally { graphics.ReleaseHdc(hdc); }
            }
            browser.Refresh();
            if (!printed || browser.MainWindowHandle != window || !OwnsWindow(browser, expectedImage, title, window))
                return false;
            var background = 0;
            var modern = 0;
            var literal = 0;
            for (var y = 0; y < image.Height; y += 4)
            {
                for (var x = 0; x < image.Width; x += 4)
                {
                    var sample = image.GetPixel(x, y);
                    if (Near(sample, 23, 38, 59)) background++;
                    if (Near(sample, 144, 160, 176)) modern++;
                    if (Near(sample, 128, 144, 160)) literal++;
                }
            }
            if (background < 1000 || modern < 400 || literal < 400)
                return false;
            image.Save(output, ImageFormat.Png);
            return true;
        }
    }

    private static bool Near(Color sample, int r, int g, int b)
    {
        return Math.Abs(sample.R - r) <= 2 && Math.Abs(sample.G - g) <= 2 && Math.Abs(sample.B - b) <= 2;
    }
}
