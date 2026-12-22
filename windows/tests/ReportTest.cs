using System.Text.Json.Nodes;
using ThreeRT;

// The kept compatibility reports (windows/app/Reports.cs), without WinUI.
static class ReportTest
{
    static void Expect(bool ok, string what)
    {
        if (!ok) throw new Exception("Reports: " + what);
    }

    static JsonObject Client() => new() { ["name"] = "ThreeRT for Windows", ["version"] = "0.6.8" };
    static JsonObject Package() => new() { ["source"] = "GitHub", ["version"] = "2.0.0", ["format"] = 1 };
    static JsonObject Page(string level, string title, string text, params string[] reasons) => new()
    {
        ["type"] = "compatibility", ["asked"] = false, ["schema"] = 1,
        ["verdict"] = new JsonObject { ["level"] = level, ["title"] = title, ["reasons"] = new JsonArray(reasons.Select(r => (JsonNode)r).ToArray()) },
        ["sections"] = new JsonArray(new JsonObject { ["title"] = "Project and client", ["rows"] = new JsonArray(new JsonObject { ["label"] = "Renderer", ["value"] = "three.js", ["level"] = "ok" }) }),
        ["text"] = text, ["data"] = new JsonObject(),
    };

    public static void Run()
    {
        var folder = Path.Combine(Path.GetTempPath(), "threert-reports-" + Guid.NewGuid().ToString("N"));
        try
        {
            var reports = new Reports(folder);
            var changes = 0;
            reports.Changed += () => changes++;
            reports.Begin("Edinburgh RT", Client(), Package());
            Expect(reports.Current!.Verdict(true).Title == "Starting", "a session starts without a verdict");
            reports.Page(Page("ok", "Compatible", "Compatible: Edinburgh RT"));
            var written = changes;
            reports.Page(Page("ok", "Compatible", "Compatible: Edinburgh RT"));
            Expect(changes == written, "the same report is not written again");
            Expect(reports.Current!.Page!["type"] == null, "the message's own fields are not kept");

            // The app goes away under the session: the next start knows.
            var gone = new Reports(folder).List.Single();
            Expect(gone.Verdict() is { Level: "failed", Title: "Ended unexpectedly" } v && v.Reasons.Single() == Report.Gone, "a session that never closed");
            Expect(gone.Text().StartsWith("Ended unexpectedly\n") && gone.Text().EndsWith("Compatible: Edinburgh RT"), "its text says so first");

            reports.End();
            Expect(reports.Current == null, "no session in the player");
            var kept = new Reports(folder).List.Single();
            Expect(kept.Verdict().Title == "Compatible" && kept.Text() == "Compatible: Edinburgh RT", "a session that ended well keeps the page's words");
            Expect(kept.Sections().Single().Rows.Single() is { Label: "Renderer", Level: "ok" }, "rows");
            var data = JsonNode.Parse(kept.File().Split("--- data (JSON) ---\n")[1])!;
            Expect((string?)data["given"]!["package"]!["version"] == "2.0.0", "a saved file has the data");

            // A failure outside the page; the page's own refusal keeps its reason.
            reports.Begin("Broken", Client(), Package());
            var home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            reports.Failed($"Cannot read {home}{Path.DirectorySeparatorChar}x");
            Expect(reports.Current!.Verdict(true) is { Title: "Could not start" } early && !early.Reasons[0].Contains(home), "a failure before the page, without the person's folder");
            Expect(reports.Current!.Text().Contains("Could not start: Broken") && reports.Current.Sections()[0].Rows.Any(r => r is { Label: "Version", Value: "2.0.0" }), "a report without the page");
            reports.Page(Page("blocked", "Not compatible", "Not compatible: Broken", "No ray queries"));
            Expect(reports.Current!.Verdict(true) is { Title: "Not compatible" } no && no.Reasons.Single() == "No ray queries", "the page's refusal");
            reports.End();

            reports.Refused("Gone", Client(), Package(), "github.com did not answer");
            Expect(reports.List[0].Verdict() is { Title: "Could not start" } refused && refused.Reasons.Single() == "github.com did not answer" && reports.Current == null, "a project that never opened");

            for (var i = 0; i < 12; i++) reports.Refused("P" + i, Client(), Package(), "no");
            Expect(reports.List.Count == Reports.Kept && Directory.GetFiles(folder).Length == Reports.Kept && reports.List[0].Title == "P11", "the newest are kept");
            reports.Begin("Running", Client(), Package());
            reports.Clear();
            Expect(reports.List.Single().Title == "Running" && Directory.GetFiles(folder).Length == 1, "Clear leaves the running session");

            File.WriteAllText(Path.Combine(folder, "1.json"), "{");
            Expect(new Reports(folder).List.Count == 1, "a broken file is left out");
            Expect(new Report(1, "Edinburgh RT · 2", new()).FileName.StartsWith("ThreeRT-report-Edinburgh-RT-2-"), "the file name");
        }
        finally { Directory.Delete(folder, true); }
        Console.WriteLine("reports: ok");
    }
}
