using Microsoft.UI.Xaml;

namespace ThreeRT;

public partial class App : Application
{
    public App()
    {
        InitializeComponent();
        UnhandledException += (_, e) => Log.Write($"[WinUI] {e.Message}\n{e.Exception}");
    }

    protected override void OnLaunched(LaunchActivatedEventArgs args) => new MainWindow().Activate();
}
