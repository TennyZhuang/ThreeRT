// Compatibility reports (docs/DIAGNOSTICS.md): the model. The page writes the report itself (android/runtime/report.ts):
// how the open project and this client match, what the GPU has, and what went wrong. The app keeps the last few sessions'
// on this PC, adds what only it knows (a failure the page could not report, a session that never ended), and shows,
// copies and saves them (ReportView.cs). It never sends one. macos/ThreeRT/Reports.swift is the same on macOS.
//
//   page → shell   {type:"compatibility", schema, verdict, sections, text, data} at the start, on changes, before an error
//   shell → page   {type:"compatibility"} asks for a fresh one
//
// No WinUI here: windows/tests runs this file on any OS.
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace ThreeRT;

/// One session's report, as kept in reports\<id>.json.
public sealed class Report
{
    public sealed record Row(string Label, string Value, string? Level, string? Detail);
    public sealed record Section(string Title, List<Row> Rows);
    public sealed record Judgement(string Level, string Title, List<string> Reasons);

    public const string Gone = "ThreeRT went away during this session: it crashed, or the system stopped it.";
    static readonly JsonSerializerOptions Plain = new() { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping };

    /// Milliseconds since 1970 when the session started: the file's name, and the order.
    public long Id { get; }
    public string Title { get; }
    /// What the page was opened with (`client`, `package`): enough for a report when the page never wrote one.
    public JsonObject Given { get; }
    /// The page's last {type:"compatibility"}.
    public JsonObject? Page { get; internal set; }
    /// Why the session stopped, from the app or the page.
    public string? Failure { get; internal set; }
    /// The session ended as it should: false while it runs, and for ever when the app went away under it.
    public bool Closed { get; internal set; }

    public Report(long id, string title, JsonObject given)
    {
        Id = id;
        Title = title;
        Given = given;
    }

    public static Report? Read(string text)
    {
        try
        {
            if (JsonNode.Parse(text) is not JsonObject m || J.L(m["id"]) is not (> 0 and var id) || J.S(m["title"]) is not { } title) return null;
            return new Report(id, title, m["given"]?.DeepClone() as JsonObject ?? new())
            {
                Page = m["page"]?.DeepClone() as JsonObject, Failure = J.S(m["failure"]), Closed = J.B(m["closed"]),
            };
        }
        catch (JsonException) { return null; }
    }

    /// The kept file, and the machine-readable half of a saved one.
    public string Json()
    {
        var o = new JsonObject { ["schema"] = 1, ["id"] = Id, ["title"] = Title, ["given"] = Given.DeepClone(), ["closed"] = Closed };
        if (Page != null) o["page"] = Page.DeepClone();
        if (Failure != null) o["failure"] = Failure;
        return o.ToJsonString(Plain);
    }

    public DateTime Started => DateTimeOffset.FromUnixTimeMilliseconds(Id).LocalDateTime;

    /// The page's verdict, unless the app knows better: a failure outside the page, or a session that never ended.
    /// `running`: this is the session in the player.
    public Judgement Verdict(bool running = false)
    {
        var v = Page?["verdict"] as JsonObject;
        var level = J.S(v?["level"]) ?? "checking";
        var title = J.S(v?["title"]) ?? (running ? "Starting" : "No report");
        var reasons = (v?["reasons"] as JsonArray)?.Select(J.S).OfType<string>().ToList() ?? [];
        if (Failure != null && level is not ("blocked" or "failed"))
            return new("failed", Page == null ? "Could not start" : "Stopped by an error", [Failure, .. reasons]);
        if (Failure == null && !Closed && !running) return new("failed", "Ended unexpectedly", [Gone, .. reasons]);
        return new(level, title, reasons);
    }

    public List<Section> Sections()
    {
        if (Page?["sections"] is JsonArray sections)
            return sections.OfType<JsonObject>().Select(s => new Section(J.S(s["title"]) ?? "",
                (s["rows"] as JsonArray)?.OfType<JsonObject>().Select(r => new Row(J.S(r["label"]) ?? "", J.S(r["value"]) ?? "", J.S(r["level"]), J.S(r["detail"]))).ToList() ?? [])).ToList();
        // The page never started: what it was given.
        static IEnumerable<Row> Rows(JsonObject? o, params (string Key, string Label)[] keys) =>
            keys.Where(k => o?[k.Key] != null).Select(k => new Row(k.Label, o![k.Key]!.ToString(), null, null));
        return
        [
            new("Project", [new("Project", Title, null, null), .. Rows(Given["package"] as JsonObject, ("source", "From"), ("version", "Version"), ("format", "Package format"), ("renderer", "Renderer"), ("files", "Package"))]),
            new("Client", [.. Rows(Given["client"] as JsonObject, ("name", "Client"), ("version", "Version"), ("os", "System"), ("device", "Device"))]),
        ];
    }

    /// What Copy puts on the clipboard: the page's own text, with the app's verdict first when that differs.
    public string Text(bool running = false)
    {
        var v = Verdict(running);
        var b = new StringBuilder();
        if (J.S(Page?["text"]) is { } text)
        {
            if (J.S(Page?["verdict"]?["title"]) != v.Title) b.Append($"{v.Title}\n- {v.Reasons.FirstOrDefault()}\n\n");
            return b.Append(text).ToString();
        }
        b.Append($"ThreeRT compatibility report · {DateTimeOffset.FromUnixTimeMilliseconds(Id):yyyy-MM-ddTHH:mm:ssZ}\n\n{v.Title}: {Title}\n");
        foreach (var r in v.Reasons) b.Append($"- {r}\n");
        foreach (var s in Sections())
        {
            b.Append($"\n{s.Title}\n");
            foreach (var r in s.Rows) b.Append($"       {r.Label}: {r.Value}\n");
        }
        return b.ToString();
    }

    /// What Save writes: the text to read, then everything as JSON.
    public string File(bool running = false) => Text(running) + "\n--- data (JSON) ---\n" + Json() + "\n";

    public string FileName => $"ThreeRT-report-{string.Join("-", new string(Title.Select(c => char.IsAsciiLetterOrDigit(c) ? c : '-').ToArray()).Split('-', StringSplitOptions.RemoveEmptyEntries))}-{Started:yyyyMMdd-HHmm}.txt";
}

/// The sessions kept on this PC, newest first. On the UI thread.
public sealed class Reports(string folder)
{
    public const int Kept = 8;
    List<Report> list = Load(folder);
    /// The session in the player.
    long current;

    public IReadOnlyList<Report> List => list;
    public Report? Current => list.FirstOrDefault(r => r.Id == current);
    public event Action? Changed;

    static List<Report> Load(string folder)
    {
        try
        {
            return Directory.GetFiles(folder, "*.json").Select(f => { try { return Report.Read(File.ReadAllText(f)); } catch (IOException) { return null; } })
                .OfType<Report>().OrderByDescending(r => r.Id).ToList();
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { return []; }
    }

    /// A title is about to open in the player.
    public Report Begin(string title, JsonObject client, JsonObject package)
    {
        var report = Insert(title, client, package);
        current = report.Id;
        Write(report);
        return report;
    }

    public void Page(JsonObject message)
    {
        if (Current is not { } r) return;
        var m = (JsonObject)message.DeepClone();
        m.Remove("type");
        m.Remove("asked");
        if (J.S(r.Page?["text"]) == J.S(m["text"])) return;
        r.Page = m;
        Write(r);
    }

    public void Failed(string reason)
    {
        if (Current is not { } r) return;
        r.Failure = Tidy(reason);
        Write(r);
    }

    public void End()
    {
        if (Current is { } r)
        {
            r.Closed = true;
            Write(r);
        }
        current = 0;
    }

    /// A project that never reached the player: its package could not be read or downloaded.
    public void Refused(string title, JsonObject client, JsonObject package, string reason)
    {
        var r = Insert(title, client, package);
        r.Failure = Tidy(reason);
        r.Closed = true;
        Write(r);
    }

    public void Clear()
    {
        foreach (var r in list.Where(r => r.Id != current)) Delete(r);
        list = list.Where(r => r.Id == current).ToList();
        Changed?.Invoke();
    }

    /// A failure from the app can name a file: without the person's folder, as the page's own report (scrubText).
    public static string Tidy(string reason)
    {
        var home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        return home.Length > 3 ? reason.Replace(home, "~", StringComparison.OrdinalIgnoreCase) : reason;
    }

    Report Insert(string title, JsonObject client, JsonObject package)
    {
        // Two sessions in one millisecond still have files of their own.
        var id = Math.Max(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), (list.FirstOrDefault()?.Id ?? 0) + 1);
        var report = new Report(id, title, new JsonObject { ["client"] = client, ["package"] = package });
        list.Insert(0, report);
        foreach (var old in list.Skip(Kept)) Delete(old);
        if (list.Count > Kept) list.RemoveRange(Kept, list.Count - Kept);
        return report;
    }

    string PathOf(Report r) => Path.Combine(folder, r.Id + ".json");
    void Delete(Report r) { try { File.Delete(PathOf(r)); } catch (Exception e) when (e is IOException or UnauthorizedAccessException) { } }

    void Write(Report r)
    {
        // Keeping a report must never stop a game.
        try
        {
            Directory.CreateDirectory(folder);
            File.WriteAllText(PathOf(r) + ".tmp", r.Json());
            File.Move(PathOf(r) + ".tmp", PathOf(r), true);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
        Changed?.Invoke();
    }
}
