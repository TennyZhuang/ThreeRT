// The compatibility report on screen (Reports.cs, docs/DIAGNOSTICS.md): the verdict, what the project needs against what
// this client has, and Copy and Save. While its session plays, it follows the page.
using System.Text.Json.Nodes;
using Microsoft.UI.Dispatching;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Shapes;
using Windows.ApplicationModel.DataTransfer;

namespace ThreeRT;

/// This app and PC, as the page's report names them (`boot.client`).
public static class ClientFacts
{
    public static JsonObject Json() => new()
    {
        ["name"] = "ThreeRT for Windows", ["version"] = Program.Version,
        ["os"] = "Windows " + Environment.OSVersion.Version,
        ["device"] = Environment.GetEnvironmentVariable("PROCESSOR_IDENTIFIER") ?? "PC",
        ["arch"] = System.Runtime.InteropServices.RuntimeInformation.ProcessArchitecture.ToString().ToLowerInvariant(),
        ["memoryMb"] = GC.GetGCMemoryInfo().TotalAvailableMemoryBytes >> 20,
    };
    public static readonly Reports Kept = new(System.IO.Path.Combine(Paths.Support, "reports"));
}

public static class ReportView
{
    static Brush? Lamp(string? level) => level switch
    {
        "ok" => Ink.Live,
        "note" => Ink.Bone2,
        "warn" or "limited" => Ink.Warn,
        "fail" or "blocked" or "failed" => Ink.Fault,
        "wait" or "checking" => Ink.Faint,
        _ => null,
    };

    static Ellipse Dot(string? level) => new() { Width = 7, Height = 7, Fill = Lamp(level) ?? Ink.Clear, VerticalAlignment = VerticalAlignment.Center };

    static bool Running(Report r) => ClientFacts.Kept.Current?.Id == r.Id && r.Failure == null;

    /// A kept session in Settings' list.
    public static Button Item(Report r, Action open)
    {
        var v = r.Verdict(Running(r));
        var b = UI.Button("", null, Kind.Ghost, open);
        b.Content = UI.H(10, Dot(v.Level), UI.V(1, UI.Text(r.Title, 13), UI.Caption($"{v.Title} · {r.Started:g}")));
        b.Height = double.NaN;
        b.Padding = new Thickness(8, 6, 8, 6);
        b.HorizontalAlignment = HorizontalAlignment.Stretch;
        b.HorizontalContentAlignment = HorizontalAlignment.Left;
        return b;
    }

    static TextBlock Wrapped(string text, double size, Brush color, bool mono = false)
    {
        var t = UI.Text(text, size, false, color, mono, 0, true);
        t.TextWrapping = TextWrapping.Wrap;
        return t;
    }

    static StackPanel Body(Report r)
    {
        var v = r.Verdict(Running(r));
        var head = UI.V(6, UI.H(9, Dot(v.Level), UI.Text(v.Title, 18, true)), UI.Caption($"{r.Title} · {r.Started:g}"));
        foreach (var reason in v.Reasons) head.Children.Add(Wrapped(reason, 13, Ink.Bone2));
        var body = UI.V(18, head);
        foreach (var s in r.Sections())
        {
            var rows = UI.V(0, UI.Title(s.Title));
            foreach (var row in s.Rows)
            {
                var line = new Grid { ColumnSpacing = 10, Padding = new Thickness(0, 7, 0, 7), BorderBrush = Ink.Hairline, BorderThickness = new Thickness(0, 1, 0, 0) };
                line.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
                line.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(2, GridUnitType.Star) });
                line.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(3, GridUnitType.Star) });
                line.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
                line.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
                line.Children.Add(Dot(row.Level));
                line.Children.Add(Wrapped(row.Label, 12, Ink.Bone2).At(1));
                var value = Wrapped(row.Value, 12, Ink.Bone, mono: true);
                value.TextAlignment = TextAlignment.Right;
                line.Children.Add(value.At(2));
                if (row.Detail != null) line.Children.Add(Wrapped(row.Detail, 12, Ink.Mute).At(1, 1, 2));
                rows.Children.Add(line);
            }
            body.Children.Add(rows);
        }
        return body;
    }

    /// The report in a dialog over the window. One dialog at a time is WinUI's rule: the caller holds it (MainWindow).
    public static async Task Show(XamlRoot root, Report report, IntPtr window)
    {
        var scroll = new ScrollViewer { Width = 560, Content = Body(report), Padding = new Thickness(0, 0, 14, 0) };
        // The dialog cuts off what the window has no room for: the report gives way, so Copy and Save stay in sight.
        void Fit() => scroll.MaxHeight = Math.Clamp(root.Size.Height - 250, 140, 520);
        void Resized(XamlRoot _, XamlRootChangedEventArgs e) => Fit();
        Fit();
        var dialog = new ContentDialog
        {
            XamlRoot = root,
            Title = "Compatibility report",
            CloseButtonText = "Done",
            RequestedTheme = ElementTheme.Dark,
        };
        dialog.Resources["ContentDialogMaxWidth"] = 680.0;
        var said = UI.Caption("Kept on this PC. Nothing is sent.");
        said.VerticalAlignment = VerticalAlignment.Center;
        var copy = UI.Button("Copy", Glyph.Copy, Kind.Secondary, () =>
        {
            var data = new DataPackage();
            data.SetText(report.Text(Running(report)));
            Clipboard.SetContent(data);
            // The text stays when the app closes.
            Clipboard.Flush();
            said.Text = "Copied.";
        }, inset: true);
        var save = UI.Button("Save…", null, Kind.Primary, async () =>
        {
            try { if (await Save(report, window) is { } file) said.Text = "Saved " + file; }
            catch (Exception e) { said.Text = "Could not save it: " + e.Message; }
        }, inset: true);
        dialog.Content = UI.V(14, scroll, UI.Row(10, [said], [copy, save]));

        void Refresh() { scroll.Content = Body(report); }
        void Ask() { if (Running(report)) Page.Shared.Send(new JsonObject { ["type"] = "compatibility" }); }
        var timer = DispatcherQueue.GetForCurrentThread().CreateTimer();
        timer.Interval = TimeSpan.FromSeconds(3);
        timer.Tick += (_, _) => Ask();
        ClientFacts.Kept.Changed += Refresh;
        root.Changed += Resized;
        timer.Start();
        Ask();
        try { await dialog.ShowAsync(); }
        finally
        {
            timer.Stop();
            ClientFacts.Kept.Changed -= Refresh;
            root.Changed -= Resized;
        }
    }

    static async Task<string?> Save(Report report, IntPtr window)
    {
        var picker = new Windows.Storage.Pickers.FileSavePicker { SuggestedStartLocation = Windows.Storage.Pickers.PickerLocationId.Desktop, SuggestedFileName = report.FileName };
        picker.FileTypeChoices.Add("Text", [".txt"]);
        WinRT.Interop.InitializeWithWindow.Initialize(picker, window);
        if (await picker.PickSaveFileAsync() is not { } file) return null;
        await Windows.Storage.FileIO.WriteTextAsync(file, report.File(Running(report)));
        return file.Name;
    }
}
