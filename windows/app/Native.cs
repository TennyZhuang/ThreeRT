// The page's C ABI (android/native/src/ios.rs, built for Windows as threert_android.dll): the same calls the macOS
// and iOS shells make (ios/Shell/threert.h). Every call on the UI thread; every one but stop and free returns NULL or
// an error to free with threert_free. The messages a call's JavaScript posted reach the sink before it returns.
using System.Runtime.InteropServices;

namespace ThreeRT;

internal static unsafe class Native
{
    const string Dll = "threert_android";

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    public delegate void Sink(IntPtr message, IntPtr context);

    [DllImport(Dll, CallingConvention = CallingConvention.Cdecl)] public static extern void threert_set_sink(Sink sink, IntPtr context);
    /// `layer`: the SwapChainPanel's ISwapChainPanelNative. `width`×`height` drawable pixels, `scale` pixels a stage pixel.
    [DllImport(Dll, CallingConvention = CallingConvention.Cdecl)]
    public static extern IntPtr threert_start(IntPtr layer, int width, int height, float scale, [MarshalAs(UnmanagedType.LPUTF8Str)] string boot, [MarshalAs(UnmanagedType.LPUTF8Str)] string runtime);
    [DllImport(Dll, CallingConvention = CallingConvention.Cdecl)]
    public static extern IntPtr threert_eval([MarshalAs(UnmanagedType.LPUTF8Str)] string code, [MarshalAs(UnmanagedType.LPUTF8Str)] string url);
    /// `data` NULL: no body; an empty body still needs a pointer.
    [DllImport(Dll, CallingConvention = CallingConvention.Cdecl)]
    public static extern IntPtr threert_event([MarshalAs(UnmanagedType.LPUTF8Str)] string json, byte* data, nuint length);
    [DllImport(Dll, CallingConvention = CallingConvention.Cdecl)] public static extern IntPtr threert_frame(byte* presented);
    [DllImport(Dll, CallingConvention = CallingConvention.Cdecl)] public static extern IntPtr threert_resize(int width, int height, float scale);
    [DllImport(Dll, CallingConvention = CallingConvention.Cdecl)] public static extern IntPtr threert_visible(byte visible);
    [DllImport(Dll, CallingConvention = CallingConvention.Cdecl)] public static extern void threert_stop();
    [DllImport(Dll, CallingConvention = CallingConvention.Cdecl)] public static extern void threert_free(IntPtr message);

    /// The error a call returned (freed), or null.
    public static string? Take(IntPtr error)
    {
        if (error == IntPtr.Zero) return null;
        var text = Marshal.PtrToStringUTF8(error) ?? "Unknown error";
        threert_free(error);
        return text;
    }

    // ------------------------------------------------------------------------------------------ Win32

    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }

    [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
    [DllImport("user32.dll")] public static extern bool ScreenToClient(IntPtr hwnd, ref POINT p);
    [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr hwnd, ref POINT p);
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] public static extern int ShowCursor(bool show);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern bool GetKeyboardState(byte[] state);
    [DllImport("user32.dll")] public static extern IntPtr GetKeyboardLayout(uint thread);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int ToUnicodeEx(uint vk, uint scan, byte[] state, [Out] char[] buffer, int size, uint flags, IntPtr layout);
    [DllImport("user32.dll")] public static extern short GetKeyState(int vk);
    [DllImport("user32.dll")] public static extern void DisableProcessWindowsGhosting();
    /// ES_CONTINUOUS | ES_SYSTEM_REQUIRED while a title plays (a controller does not count as input to the idle timer).
    [DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint flags);
    public const uint EsContinuous = 0x80000000, EsSystemRequired = 0x00000001;
}
