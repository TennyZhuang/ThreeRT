// Test hooks, for scripts that check a build without anyone at the Mac:
//
//   THREERT_OPEN=<id>          open a title (a catalog slug) or a GitHub project
//                              (github.com/owner/repo; installed first if needed) at launch
//   THREERT_DRIVE='[[ms,{…}]]' events to the page at times after its first frame
//                              (the shell's own: key, hover, touch, button, axis, rayTracing…;
//                              {"type":"back"} returns to the library, {"type":"open","id":…} plays a title)
//   THREERT_STATE=<path>       writes where the app is as JSON every second
//                              (screen, stage, presented, failure, rayTracing)
//   THREERT_QUIT=<seconds>     quits that long after the first frame
//   THREERT_DATA=<folder>      keeps the library, downloads and caches there instead of Application Support / Caches
//                              (a fresh download without touching the person's own; preferences stay in UserDefaults:
//                              override them for a run with launch arguments, e.g. `--args -rayTracing NO`)
//
// Shared with ThreeRT for iPhone (iphone/): there the variables come from `simctl launch` (SIMCTL_CHILD_THREERT_…) or
// `devicectl device process launch --environment-variables`.
import Foundation
#if os(macOS)
import AppKit
#endif

@MainActor
enum Hooks {
    static func start() {
        let env = ProcessInfo.processInfo.environment
        if let open = env["THREERT_OPEN"], !open.isEmpty {
            if Library.shared.titles.contains(where: { $0.id == open }) { AppState.shared.play(open) }
            else if let repo = Library.repo(from: open) {
                Task {
                    do {
                        let p = (try? await Library.shared.add(repo: repo)) ?? Library.shared.project("github.com/" + repo)
                        guard let p else { throw Failure("No project \(repo)") }
                        if Library.shared.installed(p) { await Library.shared.updateIfNeeded(p.id) }
                        else { try await Library.shared.install(p.id) }
                        AppState.shared.play(p.id)
                    } catch {
                        AppState.shared.notice = error.localizedDescription
                    }
                }
            }
        }
        NotificationCenter.default.addObserver(forName: .pagePresented, object: nil, queue: .main) { _ in
            Task { @MainActor in presented() }
        }
        if let path = env["THREERT_STATE"] {
            Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { _ in Task { @MainActor in write(path) } }
        }
    }

    private static var driven = false

    /// The first frame of the first title: start the scripted steps and the quit timer.
    private static func presented() {
        guard !driven else { return }
        driven = true
        let env = ProcessInfo.processInfo.environment
        if let script = env["THREERT_DRIVE"], let steps = (try? JSONSerialization.jsonObject(with: Data(script.utf8))) as? [[Any]] {
            for step in steps {
                guard step.count == 2, let ms = (step[0] as? NSNumber)?.doubleValue, let event = step[1] as? [String: Any] else { continue }
                DispatchQueue.main.asyncAfter(deadline: .now() + ms / 1000) {
                    MainActor.assumeIsolated {
                        switch event["type"] as? String {
                        case "rayTracing": Page.shared.setRayTracing(event["enabled"] as? Bool ?? true)
                        case "back": AppState.shared.stop()
                        case "open": if let id = event["id"] as? String { AppState.shared.play(id) }
                        default: Page.shared.send(event)
                        }
                    }
                }
            }
        }
        if let s = env["THREERT_QUIT"], let seconds = Double(s) {
            #if os(macOS)
            DispatchQueue.main.asyncAfter(deadline: .now() + seconds) { NSApp.terminate(nil) }
            #else
            DispatchQueue.main.asyncAfter(deadline: .now() + seconds) { Page.shared.close(wait: true); exit(0) }
            #endif
        }
    }

    private static func write(_ path: String) {
        let s = Page.shared.state
        var screen = "library"
        switch AppState.shared.screen {
        case .library: break
        case .detail(let id): screen = "detail:" + id
        case .player(let id): screen = "player:" + id
        }
        var now: [String: Any] = [
            "screen": screen, "stage": s.stage, "presented": s.presented, "failure": s.failure ?? NSNull(),
            "rayTracing": s.rayTracing.map { $0 as Any } ?? NSNull(), "rayTracingAvailable": s.rayTracingAvailable,
            "locked": s.locked, "received": s.received, "notice": AppState.shared.notice ?? NSNull(),
            "drawn": s.drawn, "served": s.served, "expected": s.expected, "wire": HTTP.shared.wire,
            "installs": Library.shared.installs.mapValues { ["done": $0.done, "total": $0.total, "exact": $0.exact, "failure": $0.failure ?? ""] },
            "sizes": Dictionary(uniqueKeysWithValues: Library.shared.projects.compactMap { p in
                p.size.map { (p.id, ["transfer": $0.transfer, "disk": $0.disk, "exact": $0.exact] as [String: Any]) }
            }),
        ]
        #if os(macOS)
        now["window"] = NSApp.windows.first(where: \.isVisible).map { "\(Int($0.windowNumber))" } ?? ""
        #endif
        if let data = try? JSONSerialization.data(withJSONObject: now, options: [.prettyPrinted, .sortedKeys]) {
            try? data.write(to: URL(fileURLWithPath: path), options: .atomic)
        }
    }
}
