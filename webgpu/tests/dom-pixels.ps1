# A transparent CSS background alone does not prove the native swapchain
# is visible. Check three points in this process's visible client area.
$ErrorActionPreference = 'Stop'
Add-Type -ReferencedAssemblies System.Windows.Forms,System.Drawing -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Windows.Forms;
public static class DomPixels {
    delegate bool Enumerator(IntPtr hwnd, IntPtr unused);
    [StructLayout(LayoutKind.Sequential)] struct Point { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int Left, Top, Right, Bottom; }
    [DllImport("user32")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    [DllImport("user32")] static extern bool EnumThreadWindows(int thread, Enumerator callback, IntPtr unused);
    [DllImport("user32")] static extern bool GetWindowRect(IntPtr window, out Rect rect);
    [DllImport("user32")] static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int w, int h, uint flags);
    [DllImport("user32")] static extern bool GetClientRect(IntPtr window, out Rect rect);
    [DllImport("user32")] static extern bool ClientToScreen(IntPtr window, ref Point point);
    [DllImport("user32")] static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32")] static extern IntPtr GetAncestor(IntPtr window, uint which);
    [DllImport("user32")] static extern IntPtr GetDC(IntPtr window);
    [DllImport("user32")] static extern int ReleaseDC(IntPtr window, IntPtr dc);
    [DllImport("gdi32")] static extern int GetPixel(IntPtr dc, int x, int y);

    // Process.MainWindowHandle can be zero during WebView startup. Only
    // consider windows created on the test application's winit thread.
    public static IntPtr Find(int thread) {
        IntPtr result = IntPtr.Zero;
        EnumThreadWindows(thread, delegate(IntPtr hwnd, IntPtr unused) {
            Rect rect;
            if (!GetClientRect(hwnd, out rect) || rect.Right < 100 || rect.Bottom < 100) return true;
            result = hwnd;
            return false;
        }, IntPtr.Zero);
        return result;
    }
    static IntPtr placed;
    public static string Sample(IntPtr window, uint expectedPid) {
        uint pid;
        if (window == IntPtr.Zero || GetWindowThreadProcessId(window, out pid) == 0 || pid != expectedPid) return null;
        SetThreadDpiAwarenessContext(new IntPtr(-4));
        Rect bounds;
        if (!GetClientRect(window, out bounds) || bounds.Right < 100 || bounds.Bottom < 100) return null;
        // Windows cascades newly launched windows. A later high-DPI fixture
        // can straddle the taskbar or the edge of a display. Position only
        // our own test window and leave activation and z-order alone.
        Rect outer;
        if (placed != window && GetWindowRect(window, out outer)) {
            var area = Screen.FromHandle(window).WorkingArea;
            int x = area.Left + (area.Width - (outer.Right - outer.Left)) / 2;
            int y = area.Top + (area.Height - (outer.Bottom - outer.Top)) / 2;
            const uint NOSIZE = 1, NOZORDER = 4, NOACTIVATE = 16;
            SetWindowPos(window, IntPtr.Zero, x, y, 0, 0, NOSIZE | NOZORDER | NOACTIVATE);
            placed = window;
            return null;
        }
        string[] rgb = new string[3];
        IntPtr dc = GetDC(IntPtr.Zero);
        try {
            for (int i = 0; i < 3; i++) {
                Point p = new Point { X = bounds.Right * (1 + 4*i) / 10, Y = bounds.Bottom * 8 / 10 };
                if (!ClientToScreen(window, ref p) || GetAncestor(WindowFromPoint(p), 3) != window) return null;
                int color = GetPixel(dc, p.X, p.Y);
                if (color < 0) return null;
                rgb[i] = String.Format("{0:x2}{1:x2}{2:x2}", color & 255, color >> 8 & 255, color >> 16 & 255);
            }
            return String.Join(" ", rgb);
        } finally { ReleaseDC(IntPtr.Zero, dc); }
    }
}
'@
$start = New-Object Diagnostics.ProcessStartInfo
$start.FileName = $env:DOM_TEST_BIN
$start.Arguments = "--window --runtime runtime.js --script sample.js --size $env:DOM_TEST_SIZE --mode raster"
$start.UseShellExecute = $false
$app = [Diagnostics.Process]::Start($start)
$timer = [Diagnostics.Stopwatch]::StartNew()
$last = ''
try {
    $thread = $app.Threads[0].Id
    while (!$app.WaitForExit(50)) {
        if ($timer.Elapsed.TotalSeconds -gt 30) { throw 'DOM test timed out' }
        # Refresh the handle across startup and shutdown. The first window
        # reported by the process can be transient.
        $app.Refresh()
        $window = [DomPixels]::Find($thread)
        if ($window -eq [IntPtr]::Zero) {
            $window = $app.MainWindowHandle
            if ($null -eq $window) { continue }
        }
        $rgb = [DomPixels]::Sample($window, $app.Id)
        if ($rgb -and $last -ne $rgb) {
            Write-Output "DOM pixels $rgb"
            $last = $rgb
        }
    }
    exit $app.ExitCode
} finally {
    if (!$app.HasExited) { $app.Kill() }
}
