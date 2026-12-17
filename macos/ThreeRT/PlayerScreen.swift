// The player: the page's view, its loading card until the first frame, and a card when it stops.
import AppKit
import SwiftUI

struct PlayerScreen: View {
    @EnvironmentObject var app: AppState
    @EnvironmentObject var library: Library
    @ObservedObject private var state = Page.shared.state

    var body: some View {
        ZStack {
            Color.black
            if let view = app.playerView { PageHost(view: view) }
            if !state.presented && state.failure == nil { loading.transition(.opacity) }
            if let failure = state.failure { stopped(failure) }
        }
        .animation(.easeOut(duration: 0.25), value: state.presented)
    }

    private var id: String { if case .player(let id) = app.screen { return id } else { return "" } }

    private var loading: some View {
        ZStack {
            Cover(image: library.covers[id]).blur(radius: 24).opacity(0.35)
            VStack(spacing: 14) {
                Mark(size: 44, mono: false)
                Text(library.titles.first { $0.id == id }?.name ?? library.project(id)?.name ?? "").font(.geist(22, bold: true)).foregroundStyle(Ink.bone)
                HStack(spacing: 10) {
                    ProgressView().controlSize(.small)
                    Text(state.stage).font(.caption).foregroundStyle(Ink.bone2)
                    if state.received > 0 { Text(bytes(state.received)).font(.mono(11)).foregroundStyle(Ink.mute) }
                }
            }
        }
    }

    private func stopped(_ failure: String) -> some View {
        VStack(spacing: 12) {
            Text("The game stopped").font(.title).foregroundStyle(Ink.faultText)
            Text(failure).font(.mono(12)).foregroundStyle(Ink.bone2).multilineTextAlignment(.center).textSelection(.enabled).lineLimit(8)
            HStack {
                Button("Back to Library") { app.stop() }.buttonStyle(InkButtonStyle(kind: .ghost))
                Button("Try Again") { app.play(id) }.buttonStyle(InkButtonStyle(kind: .primary))
            }
            .padding(.top, 6)
        }
        .padding(24).frame(maxWidth: 600).raised()
    }
}

/// The page's AppKit view in SwiftUI.
struct PageHost: NSViewRepresentable {
    let view: PlayerView
    func makeNSView(context: Context) -> NSView {
        let box = NSView()
        box.wantsLayer = true
        view.frame = box.bounds
        view.autoresizingMask = [.width, .height]
        box.addSubview(view)
        return box
    }
    func updateNSView(_ box: NSView, context: Context) {
        if view.superview !== box {
            box.subviews.forEach { $0.removeFromSuperview() }
            view.frame = box.bounds
            view.autoresizingMask = [.width, .height]
            box.addSubview(view)
        }
        DispatchQueue.main.async { box.window?.makeFirstResponder(view.game) }
    }
}

struct SettingsView: View {
    @EnvironmentObject var library: Library
    @EnvironmentObject var settings: Preferences
    @EnvironmentObject var updates: Updates
    @State private var cache: Int64 = 0

    var body: some View {
        Form {
            Section("Graphics") {
                Picker("Resolution", selection: $settings.resolutionCap) {
                    ForEach(Preferences.caps, id: \.0) { Text($0.1).tag($0.0) }
                }
                Toggle("Ray tracing in hybrid projects", isOn: $settings.rayTracing)
                Text("The most pixels a game draws at (its height); the window scales the picture to fit. Ray tracing needs a Mac with hardware ray queries (Apple M3 or later); elsewhere hybrid projects draw raster.")
                    .font(.caption).foregroundStyle(.secondary)
            }
            Section("Downloads") {
                LabeledContent("Packages and game files", value: bytes(cache))
                Button("Clear Downloads") { library.clearCache(); cache = library.cacheSize() }
            }
            if updates.enabled {
                Section("Updates") {
                    Toggle("Check for updates automatically", isOn: $updates.automaticChecks)
                    Toggle("Download updates automatically", isOn: $updates.automaticDownloads)
                    LabeledContent("Version \(Bundle.main.shortVersion)") { Button("Check Now") { updates.check() }.disabled(!updates.canCheck) }
                }
            }
        }
        .formStyle(.grouped)
        .frame(width: 520)
        .onAppear { cache = library.cacheSize() }
    }
}
