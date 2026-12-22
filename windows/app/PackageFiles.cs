using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace ThreeRT;

public sealed class Failure(string text) : Exception(text);

public static class J
{
    public static string? S(JsonNode? n) => n is JsonValue v && v.TryGetValue<string>(out var s) ? s : null;
    public static int? I(JsonNode? n) => n is JsonValue v ? v.TryGetValue<int>(out var x) ? x : v.TryGetValue<double>(out var d) ? (int)d : null : null;
    public static long L(JsonNode? n) => n is JsonValue v ? v.TryGetValue<long>(out var x) ? x : v.TryGetValue<double>(out var d) ? (long)d : 0 : 0;
    public static bool B(JsonNode? n) => n is JsonValue v && v.TryGetValue<bool>(out var b) && b;
}

/// A package's files.json: what to download, and the plan the page runs.
public sealed class PackageFiles
{
    public sealed record File(string Sha256, long Bytes);
    public int Format;
    public string? Name, Version, Renderer, Html;
    public string Entry = "";
    public int? Resolution;
    public Dictionary<string, File> Files = new();
    /// The page's module plan (android/runtime/modules.ts), kept as JSON.
    public JsonObject Modules = new();
    public JsonObject? Input;
    public JsonObject? Hybrid;
    public JsonObject? HybridV2;
    /// What the package says about itself, for the compatibility report. Nothing here changes how it is opened.
    public JsonObject About = new();

    readonly byte[] data;
    PackageFiles(byte[] data) { this.data = data; }
    public long Total { get; private set; }

    public static PackageFiles Parse(byte[] data)
    {
        if (JsonNode.Parse(data) is not JsonObject o) throw new Failure("The package's files.json is not valid");
        var f = new PackageFiles(data)
        {
            Format = o["format"] is JsonValue format && format.TryGetValue<int>(out var version) ? version : 0,
            Name = J.S(o["name"]), Version = J.S(o["version"]), Renderer = J.S(o["renderer"]), Html = J.S(o["html"]),
            Entry = J.S(o["entry"]) ?? "",
            Resolution = J.I(o["resolution"]),
            Modules = o["modules"]?.DeepClone() as JsonObject ?? new(),
            Input = o["input"]?.DeepClone() as JsonObject,
            Hybrid = o["hybrid"]?.DeepClone() as JsonObject,
            HybridV2 = o["hybridV2"]?.DeepClone() as JsonObject,
        };
        foreach (var key in new[] { "format", "version", "build", "rendererRequirements", "builtWith", "hybrid", "hybridV2" })
            if (o[key] is { } said) f.About[key] = said.DeepClone();
        f.About["digest"] = Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(data)).ToLowerInvariant();
        if (f.Format != 1) throw new Failure($"This package needs a newer ThreeRT (format {f.Format})");
        if ((o["renderer"] != null && f.Renderer == null) || f.Renderer is not (null or "webgpu" or "hybrid" or "webgl"))
            throw new Failure($"This package needs a newer ThreeRT (renderer {f.Renderer})");
        if (o["files"] is JsonObject files)
            foreach (var (path, v) in files)
            {
                if (v is not JsonObject record || J.S(record["sha256"]) is not { } sha || !Regex.IsMatch(sha, @"\A[0-9a-f]{64}\z") ||
                    record["bytes"] is not JsonValue size || !size.TryGetValue<long>(out var bytes) || bytes < 0 || bytes > long.MaxValue - f.Total)
                    throw new Failure($"Invalid package record for {path}");
                f.Files[path] = new File(sha, bytes);
                f.Total += bytes;
            }
        if (f.Modules[f.Entry] is not JsonObject entry || !f.Files.TryGetValue(f.Entry, out var source) || J.S(entry["sha256"]) != source.Sha256)
            throw new Failure($"The package's files.json has no matching plan for {f.Entry}");
        return f;
    }

    // Keep the installed plan intact on incomplete downloads and failed writes.
    public void Commit(string path, Func<string, bool> hasBlob)
    {
        if (Files.Values.Any(f => !hasBlob(f.Sha256))) throw new Failure("Some of the package's files did not arrive");
        var temp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            System.IO.File.WriteAllBytes(temp, data);
            System.IO.File.Move(temp, path, overwrite: true);
        }
        finally { System.IO.File.Delete(temp); }
    }
}
