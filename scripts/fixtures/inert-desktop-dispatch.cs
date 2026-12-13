using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Text;
using System.Threading;

// Synthetic launch marker only: no browser logic, sockets, or child processes.
internal static class DesktopDispatchFixture
{
    private static int Main(string[] args)
    {
        string root = Environment.GetEnvironmentVariable("CHVM_DISPATCH_FIXTURE_ROOT");
        string nonce = Environment.GetEnvironmentVariable("CHVM_DISPATCH_FIXTURE_NONCE");
        if (String.IsNullOrEmpty(root) || String.IsNullOrEmpty(nonce) ||
            args.Length != 1 || !args[0].StartsWith("--user-data-dir=", StringComparison.Ordinal))
        {
            return 2;
        }

        string processId = Process.GetCurrentProcess().Id.ToString(CultureInfo.InvariantCulture);
        string ready = Path.Combine(root, "ready-" + processId + ".txt");
        string pending = ready + ".pending";
        File.WriteAllLines(pending, new[] { nonce, processId, "1", args[0] }, new UTF8Encoding(false));
        File.Move(pending, ready);

        string stop = Path.Combine(root, "stop");
        Stopwatch lifetime = Stopwatch.StartNew();
        while (lifetime.ElapsedMilliseconds < 90000 && !File.Exists(stop))
        {
            Thread.Sleep(50);
        }

        return 0;
    }
}
