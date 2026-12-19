// What a person sets once, and what pages keep (their localStorage): %LOCALAPPDATA%\ThreeRT\settings.json.
using System.Text.Json;
using System.Text.Json.Nodes;

namespace ThreeRT;

public sealed class Preferences
{
    public static readonly Preferences Shared = Load();

    /// The most pixels (height) a page draws: 720, 1080, 1440, or 0 for the display's own.
    public int ResolutionCap { get; set; } = 1080;
    /// Ray tracing in hybrid projects, where the GPU has ray queries.
    public bool RayTracing { get; set; } = true;
    /// The Meshy Land section of the library (three.js games from meshy.land that the Android catalog checked). Off by
    /// default: the library shows the featured project and the GitHub projects a person adds, and the Meshy Land games
    /// appear only after they turn this on (the Android handheld client shows them by default; this app does not).
    public bool MeshyLand { get; set; }
    public List<string> Recents { get; set; } = [];
    /// Each title's storage (the page's JSON), by library id.
    public Dictionary<string, string> Storage { get; set; } = new();

    static string FilePath => Path.Combine(Paths.Support, "settings.json");

    static Preferences Load()
    {
        try { return JsonSerializer.Deserialize<Preferences>(File.ReadAllText(FilePath)) ?? new(); } catch { return new(); }
    }

    public void Save()
    {
        try
        {
            var tmp = FilePath + ".tmp";
            File.WriteAllText(tmp, JsonSerializer.Serialize(this));
            File.Move(tmp, FilePath, true);
        }
        catch (Exception e) { Log.Write($"settings: {e.Message}"); }
    }

    /// The drawable height for a title: its own resolution and the setting, whichever is less.
    public int Resolution(Launch launch)
    {
        var cap = ResolutionCap > 0 ? ResolutionCap : 4320;
        return Math.Max(360, Math.Min(cap, launch.Resolution > 0 ? launch.Resolution : cap));
    }

    public static readonly (int, string)[] Caps = [(720, "720p"), (1080, "1080p"), (1440, "1440p"), (0, "Display")];
}
