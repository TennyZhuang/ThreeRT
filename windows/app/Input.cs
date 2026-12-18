// What a title needs and what this PC has (android/INPUT.md): android/catalog/capabilities.ts in C#. Plain .NET, so
// windows/tests checks it against the fixtures every implementation reads (android/catalog/test/admission.tsv).
//
// The client reports the capability ids it really delivers to a page (Page.Capabilities: the window's keys and mouse,
// and a connected controller) and draws no controls of its own: what the page shows comes from the title's `input`,
// through the scheme admission picks. A title that cannot be played here says so in the library and does not start.
using System.Text.Json.Nodes;

namespace ThreeRT;

public sealed record Admission(bool Ok, string? Scheme, string Mode, bool Preferred, bool Declared, string Pointer,
    IReadOnlyList<(string Scheme, List<string> Missing)> Misses)
{
    /// capabilities.ts WORDS: the badge of a title that plays only one way, how it plays, the sentence for a mode the
    /// title lacks, and the badge of a title that needs it.
    static (string Only, string Plays, string Lacks, string Needs) Words(string scheme) => scheme switch
    {
        "touch" => ("Touch only", "Plays by touch", "This title has no touch controls", "Needs touch"),
        "keyboard" => ("Keyboard only", "Plays with a keyboard and mouse", "This title has no keyboard controls", "Needs keyboard"),
        _ => ("Controller only", "Plays with the controller", "This title has no controller support", "Needs controller"),
    };

    /// The tile's badge, or "" when there is nothing to say.
    public string Badge => Ok ? (Preferred ? "" : Words(Scheme!).Only) : Misses.Count == 1 ? Words(Misses[0].Scheme).Needs : "Unavailable";

    /// The sentence for a hint line, or "" when there is nothing to say.
    public string Detail => Ok ? (Preferred ? "" : Words(Scheme!).Plays + " · " + Words(Mode).Lacks) : "Not available on this device · " + Reason;

    /// The sentence's second half, for a line that already shows the badge or a disabled Play.
    public string Reason => Ok ? (Preferred ? "" : Words(Scheme!).Plays) : "Needs " + string.Join(" or ", Misses.Select(m => InputModel.Need(m.Scheme, m.Missing)));
}

public static class InputModel
{
    public static readonly string[] Schemes = ["gamepad", "touch", "keyboard"];

    /// The modes a device can be put in, in this order: the controller with buttons, touch with a touchscreen, the
    /// keyboard with a keyboard and a mouse.
    public static List<string> Modes(IReadOnlySet<string> caps)
    {
        var modes = new List<string>();
        if (caps.Contains("input.buttons")) modes.Add("gamepad");
        if (caps.Contains("input.touch")) modes.Add("touch");
        if (caps.Contains("input.text") && caps.Contains("input.pointer")) modes.Add("keyboard");
        return modes;
    }

    /// The mode in effect: the preference (a PC's is the keyboard) where the device offers it, otherwise the first.
    public static string Mode(IReadOnlySet<string> caps, string? preference)
    {
        var modes = Modes(caps);
        return preference != null && modes.Contains(preference) ? preference : modes.FirstOrDefault() ?? "gamepad";
    }

    /// A title's `input` per scheme: what each needs. null for a title that declares none.
    public static Dictionary<string, List<string>>? Needs(JsonNode? input)
    {
        if (input is not JsonObject o) return null;
        var needs = new Dictionary<string, List<string>>();
        foreach (var scheme in Schemes)
            if (o[scheme] is JsonObject spec)
                needs[scheme] = spec["needs"] is JsonArray list ? list.Select(n => n?.GetValue<string>() ?? "").ToList() : [];
        return needs;
    }

    /// What the page is told about its pointer under a scheme.
    public static string PagePointer(JsonNode? input, string scheme) => scheme switch
    {
        "touch" => "coarse",
        "keyboard" => "fine",
        _ => (input as JsonObject)?["gamepad"]?["pointer"]?.GetValue<string>() ?? "fine",
    };

    /// Whether a device with `caps` in mode `mode` can play a title, and how: the mode's own scheme first, then the
    /// others in their order. A title without a declaration is admitted in the mode.
    public static Admission Admit(JsonNode? input, IReadOnlySet<string> caps, string mode)
    {
        var needs = Needs(input);
        if (needs == null) return new Admission(true, mode, mode, true, false, PagePointer(null, mode), []);
        foreach (var scheme in Schemes.Where(s => s == mode).Concat(Schemes.Where(s => s != mode)))
            if (needs.TryGetValue(scheme, out var list) && list.All(caps.Contains))
                return new Admission(true, scheme, mode, scheme == mode, true, PagePointer(input, scheme), []);
        var misses = Schemes.Where(needs.ContainsKey).Select(s => (s, needs[s].Where(id => !caps.Contains(id)).ToList())).ToList();
        return new Admission(false, null, mode, false, true, "fine", misses);
    }

    static string Name(string id) => id switch
    {
        "input.buttons" => "a controller",
        "input.analog.left" => "a left stick",
        "input.analog.right" => "a right stick",
        "input.touch" => "a touchscreen",
        "input.touch.auxiliary" => "a touch second screen",
        "input.pointer" => "a mouse",
        "input.text" => "a keyboard",
        "display.auxiliary" => "a second screen",
        _ => id,
    };

    /// One scheme's misses in words: "a touchscreen", "a controller with a right stick".
    public static string Need(string scheme, List<string> missing)
    {
        if (scheme == "gamepad" && !missing.Contains("input.buttons"))
        {
            var sticks = missing.Where(id => id.StartsWith("input.analog.")).ToList();
            var rest = missing.Where(id => !id.StartsWith("input.analog.")).Select(Name);
            var stick = sticks.Count == 2 ? "a controller with two sticks" : sticks.Count == 1 ? "a controller with " + Name(sticks[0]) : "";
            return string.Join(" and ", new[] { stick }.Concat(rest).Where(s => s.Length > 0));
        }
        return string.Join(" and ", missing.Select(Name));
    }
}
