// The player, held sideways: the page's view (16:9, full height), a back button and the ray tracing switch in the
// bars beside it, the loading card until the first frame, and a card when it stops.
import SwiftUI
import UIKit

struct PlayerScreen: View {
    @EnvironmentObject var app: AppState
    @EnvironmentObject var library: Library
    @ObservedObject private var state = Page.shared.state

    var body: some View {
        GeometryReader { geo in
            let size = geo.size
            let boxWidth = min(size.width, size.height * 16 / 9)
            let bar = (size.width - boxWidth) / 2
            ZStack {
                Color.black
                if let view = app.playerView { PageHost(view: view) }
                if !state.presented && state.failure == nil { loading.transition(.opacity) }
                if let failure = state.failure { stopped(failure) }
                controls(bar: bar, size: size)
                if Preferences.shared.diagnostics, !state.diagnostics.isEmpty { diagnostics(bar: bar) }
            }
        }
        .ignoresSafeArea()
        .statusBarHidden(true)
        .persistentSystemOverlays(.hidden)
        .defersSystemGestures(on: .all)
        .animation(.easeOut(duration: 0.25), value: state.presented)
    }

    /// Settings → Diagnostics: what the page reports, at the picture's bottom left, for a screenshot.
    private func diagnostics(bar: CGFloat) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            ForEach(Array(state.diagnostics.enumerated()), id: \.offset) { Text($0.element) }
        }
        .font(.system(size: 10, weight: .medium, design: .monospaced))
        .foregroundStyle(.white)
        .padding(8)
        .background(.black.opacity(0.72), in: RoundedRectangle(cornerRadius: 8))
        .frame(maxWidth: 520, alignment: .leading)
        .padding(.leading, bar + 10)
        .padding(.bottom, 10)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomLeading)
        .allowsHitTesting(false)
    }

    private var id: String { if case .player(let id) = app.screen { return id } else { return "" } }
    private var name: String { library.titles.first { $0.id == id }?.name ?? library.project(id)?.name ?? "" }

    /// Back, and the ray tracing switch: in the bars beside the picture when they are wide enough (a phone held
    /// sideways), else over the picture's top corners.
    @ViewBuilder private func controls(bar: CGFloat, size: CGSize) -> some View {
        let inBars = bar >= 52
        let x = inBars ? bar / 2 : 34
        let y: CGFloat = inBars ? 64 : 34
        RoundButton(symbol: "chevron.left", label: "Back to Library") { app.stop() }
            .position(x: x, y: y)
        if let on = state.rayTracing {
            RoundButton(symbol: on ? "light.max" : "light.min", label: on ? "Ray tracing on" : "Ray tracing off", lit: on) { Page.shared.setRayTracing(!on) }
                .position(x: size.width - x, y: y)
        } else if library.project(id)?.renderer == "hybrid", state.presented, !state.rayTracingAvailable {
            Image(systemName: "light.min").font(.system(size: 13, weight: .semibold)).foregroundStyle(Ink.warnText)
                .frame(width: 40, height: 40)
                .accessibilityLabel("Raster: this device has no hardware ray tracing")
                .position(x: size.width - x, y: y)
        }
    }

    private var loading: some View {
        ZStack {
            Cover(image: library.covers[id]).blur(radius: 24).opacity(0.35)
            VStack(spacing: 14) {
                Mark(size: 44, mono: false)
                Text(name).font(.geist(22, bold: true)).foregroundStyle(Ink.bone)
                HStack(spacing: 10) {
                    ProgressView().controlSize(.small).tint(Ink.bone2)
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
        .padding(24).frame(maxWidth: 560).raised()
        .padding(40)
    }
}

/// A 40 round control over the game: ink, a hairline, the symbol in bone (tungsten when `lit`).
struct RoundButton: View {
    let symbol: String
    let label: String
    var lit = false
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            Image(systemName: symbol).font(.system(size: 15, weight: .semibold))
                .foregroundStyle(lit ? Ink.tungsten : Ink.bone)
                .frame(width: 40, height: 40)
                .background(Circle().fill(Color(hex: 0x060709, alpha: 0.72)))
                .overlay(Circle().strokeBorder(lit ? Ink.tungsten.opacity(0.45) : Ink.line))
                .shadow(color: lit ? Ink.tungsten.opacity(0.5) : .clear, radius: 6)
                .frame(width: 52, height: 52)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }
}

/// The page's UIKit view in SwiftUI.
struct PageHost: UIViewRepresentable {
    let view: PlayerView
    func makeUIView(context: Context) -> UIView {
        let box = UIView()
        box.backgroundColor = .black
        view.frame = box.bounds
        view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        box.addSubview(view)
        return box
    }
    func updateUIView(_ box: UIView, context: Context) {
        guard view.superview !== box else { return }
        box.subviews.forEach { $0.removeFromSuperview() }
        view.frame = box.bounds
        view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        box.addSubview(view)
    }
}
