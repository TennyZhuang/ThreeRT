// ThreeRT for macOS: a library of three.js games and projects, played natively.
//
//   Library   Meshy Land's checked titles (the Android client's catalog) and
//             projects from GitHub (a repository with a threert.json, such as
//             EdinburghRT). A card opens its page; Play opens the player.
//   Player    the page: JavaScriptCore + WebGPU on Metal (android/native),
//             three.js r187, and for hybrid projects hardware ray tracing.
//
// Links: threert://github.com/<owner>/<repo> adds a GitHub project and shows it.
import AppKit
import SwiftUI

enum Screen: Equatable {
    case library
    case detail(String)
    case player(String)
}

@MainActor
final class AppState: ObservableObject {
    static let shared = AppState()
    @Published var screen: Screen = .library
    /// Where the player came from, to go back to.
    @Published var returnTo: Screen = .library
    @Published var adding = false
    @Published var notice: String?
    @Published var playerView: PlayerView?

    var playing: Bool { if case .player = screen { return true } else { return false } }

    func show(_ id: String) { screen = .detail(id) }

    func back() {
        if playing { stop() } else { screen = .library }
    }

    /// Opens a title or project in the player.
    func play(_ id: String) {
        let library = Library.shared
        do {
            let launch: Launch
            if let t = library.titles.first(where: { $0.id == id }) { launch = try library.launch(t) }
            else if let p = library.project(id) { launch = try library.launch(p) }
            else { throw Failure("Nothing called \(id) in the library") }
            if !playing { returnTo = screen }
            playerView = Page.shared.open(launch)
            screen = .player(id)
            Recents.played(id)
        } catch {
            notice = error.localizedDescription
        }
    }

    /// Plays a GitHub project: downloads it first, or brings an installed copy up to date.
    func start(_ project: Project) {
        Task {
            let library = Library.shared
            do {
                if library.installed(project) { await library.updateIfNeeded(project.id) }
                else { try await library.install(project.id) }
                play(project.id)
            } catch {
                notice = "\(project.name): \(error.localizedDescription)"
            }
        }
    }

    func stop() {
        Page.shared.close()
        playerView = nil
        screen = returnTo == .library ? .library : returnTo
    }

    /// A link from outside: threert://github.com/owner/repo (or an https://github.com address).
    func open(_ url: URL) {
        guard let repo = Library.repo(from: url.absoluteString) else {
            // threert://host:port and threerts:// package links are ThreeRT 0.5's scenes and dev servers.
            notice = "This version opens GitHub projects (threert://github.com/owner/repo). \(url.absoluteString) is a link for ThreeRT 0.5's scenes and dev servers."
            return
        }
        if playing { stop() }
        let id = "github.com/" + repo
        if Library.shared.project(id) != nil { screen = .detail(Library.shared.project(id)!.id) }
        Task {
            do {
                let p = try await Library.shared.add(repo: repo)
                screen = .detail(p.id)
            } catch {
                if Library.shared.project(id) == nil { notice = error.localizedDescription }
            }
        }
    }
}

/// What was played last, newest first.
enum Recents {
    static func played(_ id: String) {
        var list = UserDefaults.standard.stringArray(forKey: "recents") ?? []
        list.removeAll { $0 == id }
        list.insert(id, at: 0)
        UserDefaults.standard.set(Array(list.prefix(12)), forKey: "recents")
    }
    static var list: [String] { UserDefaults.standard.stringArray(forKey: "recents") ?? [] }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
    func application(_ application: NSApplication, open urls: [URL]) {
        Task { @MainActor in for url in urls { AppState.shared.open(url) } }
    }
    func applicationDidFinishLaunching(_ notification: Notification) {
        Task { @MainActor in Hooks.start() }
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
    func applicationWillTerminate(_ notification: Notification) { Page.shared.close() }
}

@main
struct ThreeRTApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @StateObject private var app = AppState.shared
    @StateObject private var library = Library.shared
    @StateObject private var settings = Preferences.shared
    @ObservedObject private var updates = Updates.shared

    init() { Fonts.register() }

    var body: some Scene {
        Window("ThreeRT", id: "main") {
            RootView()
                .environmentObject(app).environmentObject(library).environmentObject(settings)
                .preferredColorScheme(.dark)
                .onOpenURL { app.open($0) }
        }
        .windowStyle(.hiddenTitleBar)
        .defaultSize(width: 1360, height: 860)
        .handlesExternalEvents(matching: ["*"])
        .commands {
            CommandGroup(after: .appInfo) {
                if updates.enabled { Button("Check for Updates…") { updates.check() }.disabled(!updates.canCheck) }
            }
            CommandGroup(replacing: .newItem) {
                Button("Add a GitHub Project…") { if app.playing { app.stop() }; app.screen = .library; app.adding = true }.keyboardShortcut("o")
            }
            CommandMenu("Game") {
                Button("Restart") { Page.shared.retry() }.keyboardShortcut("r").disabled(!app.playing)
                Button(settings.rayTracing ? "Turn Ray Tracing Off" : "Turn Ray Tracing On") { Page.shared.setRayTracing(!settings.rayTracing) }
                    .keyboardShortcut("t").disabled(!app.playing || Page.shared.state.rayTracing == nil)
                Divider()
                Button("Back to Library") { app.back() }.keyboardShortcut("[").disabled(app.screen == .library)
            }
        }
        Settings {
            SettingsView().environmentObject(library).environmentObject(settings).environmentObject(updates).preferredColorScheme(.dark)
        }
    }
}

struct RootView: View {
    @EnvironmentObject var app: AppState
    @EnvironmentObject var library: Library

    var body: some View {
        VStack(spacing: 0) {
            TopBar().zIndex(1)
            Rectangle().fill(Ink.hairline).frame(height: 1).zIndex(1)
            ZStack {
                switch app.screen {
                case .library:
                    LibraryView().transition(.opacity)
                case .detail(let id):
                    DetailView(id: id).id(id).transition(.asymmetric(insertion: .opacity.combined(with: .offset(x: 28)), removal: .opacity))
                case .player:
                    PlayerScreen()
                }
                if let notice = app.notice {
                    VStack {
                        Spacer()
                        Notice(symbol: "exclamationmark.triangle", text: notice, tone: .warn, action: "Dismiss") { app.notice = nil }
                            .frame(maxWidth: 560).padding(20)
                    }
                    .transition(.opacity)
                }
            }
            .clipped()
        }
        .background(Ink.bg)
        .ignoresSafeArea()
        .tint(Ink.bone2)
        .frame(minWidth: 860, minHeight: 560)
        .background(WindowSetup())
        .animation(.easeOut(duration: 0.2), value: app.screen)
        .sheet(isPresented: $app.adding) { AddProjectSheet() }
    }
}

// ---------------------------------------------------------------------------------------------- the bar

struct TopBar: View {
    @EnvironmentObject var app: AppState
    @ObservedObject private var state = Page.shared.state

    var body: some View {
        HStack(spacing: 12) {
            Color.clear.frame(width: 78)
            switch app.screen {
            case .player(let id):
                Button { app.stop() } label: { Label("Library", systemImage: "chevron.left") }
                    .buttonStyle(InkButtonStyle(kind: .ghost, inset: true)).keyboardShortcut("[", modifiers: .command)
                Text(Library.shared.titles.first { $0.id == id }?.name ?? Library.shared.project(id)?.name ?? "")
                    .font(.title).foregroundStyle(Ink.bone).lineLimit(1)
                if state.locked { Text("Esc releases the mouse").font(.caption).foregroundStyle(Ink.mute) }
                Spacer(minLength: 12)
                if let on = state.rayTracing {
                    RayToggle(on: on) { Page.shared.setRayTracing(!on) }
                } else if Library.shared.project(id)?.renderer == "hybrid", state.presented, !state.rayTracingAvailable {
                    Badge(text: "Raster · no ray queries", tone: .warn)
                }
            case .detail:
                Button { app.back() } label: { Label("Library", systemImage: "chevron.left") }
                    .buttonStyle(InkButtonStyle(kind: .ghost, inset: true))
                Spacer(minLength: 12)
                settingsLink
            case .library:
                Lockup()
                Spacer(minLength: 12)
                Button { app.adding = true } label: { Label("Add from GitHub", systemImage: "plus") }.buttonStyle(InkButtonStyle(kind: .secondary, inset: true))
                settingsLink
            }
        }
        .padding(.trailing, 16)
        .frame(height: 52)
        .background(Ink.bg)
    }

    private var settingsLink: some View {
        SettingsLink { Image(systemName: "gearshape").font(.system(size: 14, weight: .medium)).foregroundStyle(Ink.bone2).frame(width: 36, height: 36).contentShape(Rectangle()) }
            .buttonStyle(.plain)
            .help("Settings")
    }
}

/// The player's ray tracing switch: tungsten when the light is traced.
struct RayToggle: View {
    let on: Bool
    let action: () -> Void
    @State private var hover = false
    var body: some View {
        Button(action: action) {
            HStack(spacing: 7) {
                Circle().fill(on ? Ink.tungsten : Ink.faint).frame(width: 7, height: 7).shadow(color: on ? Ink.tungsten.opacity(0.8) : .clear, radius: 4)
                Text(on ? "Ray tracing on" : "Ray tracing off").font(.geist(13, bold: on))
            }
            .foregroundStyle(on ? Ink.filament : Ink.bone2)
            .padding(.horizontal, 12).frame(height: 28)
            .background(RoundedRectangle(cornerRadius: Radius.inset).fill(on ? Ink.tungsten.opacity(hover ? 0.16 : 0.1) : Ink.bone.opacity(hover ? 0.08 : 0.04)))
            .overlay(RoundedRectangle(cornerRadius: Radius.inset).strokeBorder(on ? Ink.tungsten.opacity(0.35) : Ink.line))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hover = $0 }
        .help("⌘T")
    }
}

/// The window: its content runs under a transparent title bar, and the app's own bar (52 tall) is where the title bar
/// would be, with the traffic lights centred in it.
struct WindowSetup: NSViewRepresentable {
    func makeNSView(context: Context) -> NSView { Chrome() }
    func updateNSView(_ v: NSView, context: Context) {}

    final class Chrome: NSView {
        static let bar: CGFloat = 52
        static let inset: CGFloat = 20
        private var watching: [NSObjectProtocol] = []

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            for w in watching { NotificationCenter.default.removeObserver(w) }
            watching = []
            guard let w = window else { return }
            w.titlebarAppearsTransparent = true
            w.titleVisibility = .hidden
            w.styleMask.insert(.fullSizeContentView)
            w.toolbar = nil
            w.backgroundColor = NSColor(red: 6 / 255, green: 7 / 255, blue: 9 / 255, alpha: 1)
            w.minSize = NSSize(width: 860, height: 560)
            w.tabbingMode = .disallowed
            w.collectionBehavior.insert(.fullScreenPrimary)
            for name in [NSWindow.didResizeNotification, NSWindow.didUpdateNotification, NSWindow.didExitFullScreenNotification, NSWindow.didBecomeKeyNotification] {
                watching.append(NotificationCenter.default.addObserver(forName: name, object: w, queue: nil) { [weak self] _ in self?.place() })
            }
            place()
        }

        private func place() {
            guard let w = window, !w.styleMask.contains(.fullScreen),
                  let close = w.standardWindowButton(.closeButton), let titlebar = close.superview, let container = titlebar.superview else { return }
            let h = Chrome.bar
            var f = container.frame
            let y = w.frame.height - h
            if f.height != h || f.origin.y != y {
                f.size.height = h
                f.origin.y = y
                container.frame = f
            }
            let shift = Chrome.inset - close.frame.minX
            for kind in [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton] {
                guard let b = w.standardWindowButton(kind) else { continue }
                let to = NSPoint(x: b.frame.minX + shift, y: ((h - b.frame.height) / 2).rounded())
                if b.frame.origin != to { b.setFrameOrigin(to) }
            }
        }
    }
}
