// The design language (macos/ui/DESIGN.md), on WinUI: ink surfaces and hairlines, bone for text and the one primary
// action, tungsten only where light is traced. One control rhythm (36, or 28 inset) with concentric corners
// (Windows: 4 / 4 / 8). Segoe UI Variable, Geist Mono for figures. The same values as the macOS app (macos/ThreeRT/Theme.swift)
// and the HUD over the picture.
using Microsoft.UI;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Media;
using Windows.UI;

namespace ThreeRT;

public static class Ink
{
    public static Color C(uint hex, double alpha = 1) => Color.FromArgb((byte)Math.Round(alpha * 255), (byte)(hex >> 16), (byte)(hex >> 8), (byte)hex);
    static SolidColorBrush B(uint hex, double alpha = 1) => new(C(hex, alpha));

    public static readonly SolidColorBrush Bg = B(0x060709);
    public static readonly SolidColorBrush RaisedTop = B(0x111318);
    public static readonly SolidColorBrush Raised = B(0x0b0c10);
    public static readonly SolidColorBrush Field = B(0x0e1014);
    public static readonly SolidColorBrush FieldFocus = B(0x121419);
    public static readonly SolidColorBrush Control = B(0x1a1d23);
    public static readonly SolidColorBrush Bone = B(0xece8e1);
    public static readonly SolidColorBrush Bone2 = B(0xbdb8af);
    public static readonly SolidColorBrush Mute = B(0x868b94);
    public static readonly SolidColorBrush Faint = B(0x5d636d);
    public static readonly SolidColorBrush Hairline = B(0xece8e1, 0.08);
    public static readonly SolidColorBrush Line = B(0xece8e1, 0.12);
    public static readonly SolidColorBrush LineStrong = B(0xece8e1, 0.2);
    public static readonly SolidColorBrush Tungsten = B(0xffb454);
    public static readonly SolidColorBrush Live = B(0x5bd08a);
    public static readonly SolidColorBrush LiveText = B(0x7fe0a6);
    public static readonly SolidColorBrush Warn = B(0xf2b43c);
    public static readonly SolidColorBrush WarnText = B(0xf2c45c);
    public static readonly SolidColorBrush Fault = B(0xf0605a);
    public static readonly SolidColorBrush FaultText = B(0xff8a84);
    public static readonly SolidColorBrush PrimaryText = B(0x08090b);
    public static readonly SolidColorBrush PrimaryDown = B(0xd4cfc6);
    public static readonly SolidColorBrush White = new(Colors.White);
    public static readonly SolidColorBrush Clear = new(Colors.Transparent);
    public static SolidColorBrush BoneA(double a) => B(0xece8e1, a);
    public static SolidColorBrush Black(double a) => new(Color.FromArgb((byte)(a * 255), 0, 0, 0));

    /// Light from above: the raised surfaces' fill.
    public static Brush RaisedFill() => new LinearGradientBrush
    {
        StartPoint = new(0, 0), EndPoint = new(0, 1),
        GradientStops = { new GradientStop { Color = C(0x111318), Offset = 0 }, new GradientStop { Color = C(0x0b0c10), Offset = 1 } },
    };

    public static class Radius
    {
        public const double Inset = 4, Control = 4, Card = 8;
    }
}

/// Geist (400; SemiBold for headings and labels) and Geist Mono, carried in Resources\fonts.
public static class Fonts
{
    public static readonly FontFamily Regular = new("Segoe UI Variable,Segoe UI");
    public static readonly FontFamily Bold = new("Segoe UI Variable,Segoe UI");
    public static readonly FontFamily Mono = new("ms-appx:///Resources/fonts/GeistMono-Regular.ttf#Geist Mono");
    /// Icons: Windows' own (Segoe Fluent Icons on Windows 11, MDL2 Assets on 10).
    public static readonly FontFamily Icons = new("Segoe Fluent Icons,Segoe MDL2 Assets");
}

/// The icons the app uses (Segoe Fluent Icons code points; SF Symbols on macOS).
public static class Glyph
{
    public const string Play = "", Branch = "", Back = "", Reload = "", Camera = "", Log = "",
        FullScreen = "", Phone = "", PhoneOff = "", Settings = "", Link = "", Sparkle = "",
        Add = "", More = "", Folder = "", Copy = "", Check = "", Up = "", Hammer = "",
        Warning = "", Photo = "", Terminal = "", Down = "\uE896", Report = "\uE9D5";
}
