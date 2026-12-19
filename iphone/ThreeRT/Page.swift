import Combine
import GameController
import QuartzCore
import UIKit
import WebKit

// One running title on iPhone: the Android host's page (android/native, src/ios.rs C ABI) presenting into a
// CAMetalLayer, as in ThreeRT for macOS (macos/ThreeRT/Page.swift) and the game shell (ios/Shell). The library opens
// one page at a time; the Rust side keeps it on the main thread, where the display link ticks. Touches go to the page
// as Android's do (the titles draw their own touch controls), through the HUD's web view once the page has one.

private let sink: threert_sink = { message, context in
    guard let message, let context else { return }
    let page = Unmanaged<Page>.fromOpaque(context).takeUnretainedValue()
    page.message(String(cString: message))
}

/// The CAMetalLayer view the page draws into. Touches on it (before the page has a HUD) reach the page directly.
final class GameView: UIView {
    weak var page: Page?
    override class var layerClass: AnyClass { CAMetalLayer.self }
    var metal: CAMetalLayer { layer as! CAMetalLayer }

    override init(frame: CGRect) {
        super.init(frame: frame)
        isMultipleTouchEnabled = true
        // Clear until the first frame (PlayerView.drawn): the loading card behind shows through.
        backgroundColor = .clear
        metal.isOpaque = false
        metal.contentsGravity = .resize
        metal.needsDisplayOnBoundsChange = false
    }
    required init?(coder: NSCoder) { fatalError() }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) { page?.touches(touches, "down", in: self) }
    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) { page?.touches(touches, "move", in: self) }
    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) { page?.touches(touches, "up", in: self) }
    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) { page?.touches(touches, "cancel", in: self) }
}

/// The game's box (16:9, centred) and the HUD view on top of it.
final class PlayerView: UIView {
    let game = GameView(frame: .zero)
    var hud: WKWebView? { didSet { oldValue?.removeFromSuperview(); if let hud { insertSubview(hud, aboveSubview: game); setNeedsLayout() } } }
    var onLayout: (() -> Void)?

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        isMultipleTouchEnabled = true
        addSubview(game)
    }
    required init?(coder: NSCoder) { fatalError() }

    /// The first frame is on the screen: from now on the view is the game in black bars. Until then it is clear, and the
    /// player's loading card (the poster and what the page is doing) shows through it and under the HUD.
    func drawn() {
        backgroundColor = .black
        game.backgroundColor = .black
        game.metal.isOpaque = true
    }

    /// The largest 16:9 box that fits, centred (on a phone held sideways: the full height, bars at the sides).
    var box: CGRect {
        let w = min(bounds.width, bounds.height * 16 / 9), h = (w * 9 / 16).rounded()
        return CGRect(x: ((bounds.width - w) / 2).rounded(), y: ((bounds.height - h) / 2).rounded(), width: w.rounded(), height: h)
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        game.frame = box
        // (The HUD's document is 960 CSS pixels wide: its viewport scales it to the box.)
        hud?.frame = box
        onLayout?()
    }
}

/// The HUD's web view: transparent, never scrolls or zooms, no callouts.
final class HUDView: WKWebView {
    override init(frame: CGRect, configuration: WKWebViewConfiguration) {
        super.init(frame: frame, configuration: configuration)
        isOpaque = false
        backgroundColor = .clear
        scrollView.backgroundColor = .clear
        scrollView.isScrollEnabled = false
        scrollView.bounces = false
        scrollView.contentInsetAdjustmentBehavior = .never
        scrollView.pinchGestureRecognizer?.isEnabled = false
        allowsLinkPreview = false
        isMultipleTouchEnabled = true
        #if DEBUG
        isInspectable = true
        #endif
    }
    required init?(coder: NSCoder) { fatalError() }
    override var safeAreaInsets: UIEdgeInsets { .zero }
}

/// The running page. Main thread only.
final class Page: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
    static let shared = Page()

    let state = PlayerState()
    private(set) var launch: Launch?
    private(set) var view: PlayerView?
    private var resources: Resources?
    private var link: CADisplayLink?
    private var stamp = CACurrentMediaTime()
    private var busy: CFTimeInterval = 0
    private var started = false
    private var failed = false
    private var drawable = CGSize.zero
    private var hudReady = false
    private var observers: [NSObjectProtocol] = []
    private var held: [String: Bool] = [:]
    private var axes: [Float] = [0, 0, 0, 0]
    private var touchIds: [ObjectIdentifier: Int] = [:]
    private var nextTouch = 0
    private var progress: Timer?
    private var background = false
    private var frames = 0, shown = 0
    /// Package files the page has read (each counted once), and the page's fetches still open.
    private var servedURLs: Set<String> = []
    private var pending = 0
    /// THREERT_DIAGNOSTIC=1 in a test run, or Settings → Diagnostics: the page reports its GPU and ray tracing
    /// state (three-hybrid.ts) and the player shows them with the frame rate, for a screenshot sent as TestFlight
    /// feedback.
    private var diagnostic: Bool { ProcessInfo.processInfo.environment["THREERT_DIAGNOSTIC"] == "1" || Preferences.shared.diagnostics }
    private var diagnosticReport: [String] = [], diagnosticRate = "", diagnosticNotes: [String] = []

    /// The view to show for `launch`; the page starts once it has a size.
    func open(_ launch: Launch) -> PlayerView {
        close()
        RunLog.line("open \(launch.id) (\(launch.renderer)) · \(RunLog.memory())")
        self.launch = launch
        failed = false
        hudReady = false
        background = UIApplication.shared.applicationState == .background
        drawable = .zero
        state.stage = "Opening"
        state.presented = false
        state.drawn = false
        state.served = 0
        state.expected = launch.bytes
        state.reading = false
        servedURLs = []
        pending = 0
        state.failure = nil
        state.locked = false
        state.rayTracing = nil
        state.rayTracingAvailable = false
        state.diagnostics = []
        diagnosticReport = []
        diagnosticRate = ""
        diagnosticNotes = []
        let start = HTTP.shared.received
        progress = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] _ in
            guard let self else { return }
            let now = HTTP.shared.received - start
            if self.state.received != now { self.state.received = now }
        }
        resources = Resources(scope: launch.scope, pins: launch.pins)
        let view = PlayerView(frame: .zero)
        view.game.page = self
        view.onLayout = { [weak self] in self?.layout() }
        self.view = view
        installInput()
        // A game is played without touching the screen for a while (a controller, a cutscene): keep it awake.
        UIApplication.shared.isIdleTimerDisabled = true
        return view
    }

    /// Stops the page and forgets the title.
    func close() {
        link?.invalidate()
        link = nil
        progress?.invalidate()
        progress = nil
        if started { threert_stop() }
        started = false
        resources?.close()
        resources = nil
        if let hud = view?.hud {
            hud.configuration.userContentController.removeScriptMessageHandler(forName: "trt")
            hud.navigationDelegate = nil
        }
        view?.hud = nil
        view = nil
        launch = nil
        removeInput()
        UIApplication.shared.isIdleTimerDisabled = false
    }

    // ---- Size and start ---------------------------------------------------------------

    private func layout() {
        guard let view, let launch, !failed else { return }
        let box = view.box
        let scale = view.window?.screen.scale ?? view.traitCollection.displayScale
        let cap = Preferences.shared.resolution(for: launch)
        let height = min(CGFloat(cap), (box.height * max(scale, 1)).rounded())
        let size = CGSize(width: (height * 16 / 9).rounded(), height: height)
        guard size.width >= 16, size != drawable else { return }
        drawable = size
        view.game.metal.drawableSize = size
        if started { _ = check(threert_resize(Int32(size.width), Int32(size.height), Float(size.height / StageHeight))) }
        else { start() }
    }

    private func asset(_ name: String) -> String? {
        guard let url = Bundle.main.url(forResource: name, withExtension: nil, subdirectory: "page") else { return nil }
        return try? String(contentsOf: url, encoding: .utf8)
    }

    private var storageKey: String { "storage." + (launch?.id ?? "") }

    private func start() {
        guard let launch, let view, !started, !failed, drawable != .zero else { return }
        guard let runtime = asset("runtime.js"), let player = asset("player.js"), let pad = asset("pad.js") else {
            return fail("ThreeRT is missing its page runtime. Reinstall the app.")
        }
        let hybrid = launch.renderer == "hybrid"
        let three = asset(hybrid ? "three-hybrid.js" : "three.js")
        if (hybrid || launch.renderer == "webgl"), three == nil { return fail("ThreeRT is missing three.js. Reinstall the app.") }
        // What the phone has and the scheme the title declares for it (android/INPUT.md). The page shows the controls
        // that scheme calls for (its own touch controls on a coarse pointer); the app adds none. The library has
        // already said when a title cannot be played here; this refuses one that got past it.
        let device = InputDevice.shared
        device.update()
        let admission = device.admit(launch.game["input"])
        guard admission.ok, let scheme = admission.scheme else { return fail("\(launch.title): \(admission.reason)") }
        RunLog.line("input \(device.mode.rawValue) [\(device.capabilities.sorted().joined(separator: ","))] → \(scheme.rawValue), pointer \(admission.pointer)")
        var boot: [String: Any] = [
            "game": launch.game,
            "url": launch.url.absoluteString,
            "title": launch.title,
            "resolution": Int(drawable.height),
            "benchmark": false,
            "renderer": "native",
            "adaptive": false,
            "initialHeight": Int(drawable.height),
            "minNormalHeight": 324,
            "targetFps": 0,
            "quality": "",
            "fixed": true,
            "preset": "original",
            "frameLatency": 2,
            "tune": hybrid ? "stock" : "handheld",
            "storage": UserDefaults.standard.string(forKey: storageKey) ?? "{}",
            "companion": false,
            "lang": pageLanguage(),
            "input": ["capabilities": device.capabilities.sorted(), "mode": device.mode.rawValue, "scheme": scheme.rawValue],
        ]
        if diagnostic { boot["diagnostic"] = true }
        threert_set_sink(sink, Unmanaged.passUnretained(self).toOpaque())
        started = true
        let layer = Unmanaged.passUnretained(view.game.metal).toOpaque()
        guard check(threert_start(layer, Int32(drawable.width), Int32(drawable.height), Float(drawable.height / StageHeight), json(boot), runtime)) else { return }
        if let three, hybrid || launch.renderer == "webgl" {
            guard check(threert_eval(three, hybrid ? "three-hybrid.js" : "three.js")) else { return }
        }
        guard check(threert_eval(pad, "pad.js")), check(threert_eval(player, "player.js")) else { return }
        let link = CADisplayLink(target: self, selector: #selector(tick))
        link.preferredFrameRateRange = CAFrameRateRange(minimum: 30, maximum: 60, preferred: 60)
        link.add(to: .main, forMode: .common)
        link.isPaused = background
        self.link = link
        if background { _ = check(threert_visible(false)) }
    }

    @objc private func tick() {
        guard started, !failed, !background else { return }
        // A new loading line reaches the screen before a frame that may hold the main thread for seconds.
        if building() { return }
        var presented = false
        let begin = CACurrentMediaTime()
        guard check(threert_frame(&presented)) else { return }
        frames += 1
        if presented { shown += 1 }
        if presented, !state.drawn {
            state.drawn = true
            state.stage = "Playing"
            view?.drawn()
            RunLog.line("first frame drawn · \(RunLog.memory())")
        }
        if diagnostic {
            let now = CACurrentMediaTime()
            busy += now - begin
            if frames % 120 == 0 {
                NSLog("ThreeRT frames %d presented %d · %.1f fps · %.1f ms in frame", frames, shown, 120 / (now - stamp), busy / 120 * 1000)
                diagnosticRate = String(format: "%.1f fps · %.1f ms in frame · %dx%d", 120 / (now - stamp), busy / 120 * 1000, Int(drawable.width), Int(drawable.height))
                RunLog.line(diagnosticRate)
                showDiagnostics()
                stamp = now
                busy = 0
            }
        }
        if presented { reveal() }
    }

    /// The first frame reached the screen, or the publisher's own menu laid out in the HUD
    /// (as on Android: a page may show its CSS menu before its first WebGPU frame).
    private func reveal() {
        guard !state.presented else { return }
        state.presented = true
        RunLog.line("first frame · \(RunLog.memory())")
        progress?.invalidate()
        progress = nil
        if launch?.renderer == "hybrid" { send(["type": "rayTracing", "enabled": Preferences.shared.rayTracing]) }
        NotificationCenter.default.post(name: .pagePresented, object: nil)
    }

    @discardableResult
    private func check(_ error: UnsafeMutablePointer<CChar>?) -> Bool {
        guard let error else { return true }
        let text = String(cString: error)
        threert_free(error)
        fail(text)
        return false
    }

    func fail(_ reason: String) {
        guard !failed else { return }
        failed = true
        NSLog("ThreeRT: %@", reason)
        RunLog.line("failure: \(reason)")
        link?.invalidate()
        link = nil
        resources?.close()
        if started { threert_stop() }
        started = false
        state.failure = reason
    }

    /// Opens the same title again after a failure.
    func retry() {
        guard let launch else { return }
        let fresh = open(launch)
        MainActor.assumeIsolated { AppState.shared.playerView = fresh }
    }

    // ---- To and from the page ----------------------------------------------------------

    func send(_ event: [String: Any]) {
        guard started, !failed else { return }
        _ = check(threert_event(json(event), nil, 0))
    }

    private func reply(_ event: [String: Any], _ data: Data?) {
        guard started, !failed else { return }
        if let data, !data.isEmpty {
            data.withUnsafeBytes { raw in
                _ = check(threert_event(json(event), raw.bindMemory(to: UInt8.self).baseAddress, data.count))
            }
        } else if data != nil {
            // An empty body still needs a pointer: NULL means "no body".
            var zero: UInt8 = 0
            _ = check(threert_event(json(event), &zero, 0))
        } else {
            _ = check(threert_event(json(event), nil, 0))
        }
    }

    fileprivate func message(_ text: String) {
        guard let m = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any], let type = m["type"] as? String else { return }
        switch type {
        case "fetch":
            guard let id = m["id"] as? Int, let url = m["url"] as? String else { return }
            reading(+1)
            resources?.fetch(id: id, method: (m["method"] as? String) ?? "GET", url: url) { [weak self] event, data in
                guard let self else { return }
                if let data, self.servedURLs.insert(url).inserted { self.state.served = min(self.state.expected, self.state.served + Int64(data.count)) }
                self.reading(-1)
                self.reply(event, data)
            }
        case "abort":
            if let id = m["id"] as? Int { resources?.abort(id) }
        case "storage":
            if let value = m["value"] as? String, value.utf8.count < 1 << 20 { UserDefaults.standard.set(value, forKey: storageKey) }
        case "error":
            let reason = (m["message"] as? String) ?? "The game stopped"
            DispatchQueue.main.async { self.fail(reason) }
        case "status":
            if let s = m["message"] as? String, !s.isEmpty {
                let short = s.components(separatedBy: "·").last?.trimmingCharacters(in: .whitespaces) ?? s
                DispatchQueue.main.async { if !self.state.reading, self.servedURLs.isEmpty { self.state.stage = short } }
            }
        case "overlay":
            DispatchQueue.main.async { self.overlay(m, raw: text) }
        case "cursor":
            // No pointer to lock on a touchscreen: the page keeps its touch look.
            if (m["grab"] as? Bool) == true { DispatchQueue.main.async { self.send(["type": "pointerLock", "active": false]) } }
        case "rayTracing":
            let on = (m["enabled"] as? Bool) ?? false, available = (m["available"] as? Bool) ?? false
            NSLog("ThreeRT ray tracing: %@, %@", available ? "available" : "unavailable", on ? "on" : "off")
            RunLog.line("ray tracing: \(available ? "available" : "unavailable"), \(on ? "on" : "off")")
            DispatchQueue.main.async {
                self.state.rayTracingAvailable = available
                self.state.rayTracing = available ? on : nil
            }
        case "diagnostic":
            guard diagnostic else { return }
            NSLog("ThreeRT diagnostic: %@", text)
            RunLog.line(text)
            if m["gpu"] != nil || m["hybrid"] != nil {
                diagnosticReport = Self.describe(m)
            } else if let level = m["level"] as? String, level == "warn" || level == "error", let note = m["message"] as? String {
                diagnosticNotes = Array((diagnosticNotes + ["\(level): \(note.prefix(140))"]).suffix(3))
            } else { return }
            DispatchQueue.main.async { self.showDiagnostics() }
        default:
            break
        }
    }

    private func showDiagnostics() {
        guard diagnostic else { return }
        let version = (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "?") + " (" + (Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "?") + ")"
        let device = UIDevice.current
        var lines = ["ThreeRT \(version) · \(RunLog.model()) · \(device.systemName) \(device.systemVersion)"]
        lines += diagnosticReport
        lines.append(RunLog.memory())
        if !diagnosticRate.isEmpty { lines.append(diagnosticRate) }
        lines += diagnosticNotes
        state.diagnostics = lines
    }

    /// The page's report (three-hybrid.ts) as the panel's lines.
    private static func describe(_ m: [String: Any]) -> [String] {
        var lines = ["GPU \((m["gpu"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? "?") · ray queries \((m["rayQueries"] as? Bool) == true ? "yes" : "no")"]
        func yes(_ v: Any?) -> String { (v as? Bool) == true ? "yes" : "no" }
        if let h = m["hybrid"] as? [String: Any] {
            if let error = h["error"] as? String { lines.append("ray tracing error: \(error.prefix(160))") }
            else {
                lines.append("ray tracing: available \(yes(h["available"])) · on \(yes(h["enabled"])) · active \(yes(h["active"]))"
                    + ((h["rasterReason"] as? String).map { " · raster: \($0)" } ?? ""))
                lines.append("traced \(h["size"] as? String ?? "?") · denoiser \(h["denoiser"] as? String ?? "?") · upscaler \(h["upscaler"] as? String ?? "?") · \(h["instances"] as? Int ?? 0) instances, \(h["skippedMeshes"] as? Int ?? 0) skipped")
            }
        } else if let h = m["hybrid"] as? String { lines.append("ray tracing: \(h)") }
        return lines
    }

    /// The loading card's line while the page waits on files (tick() says when it builds with what it has).
    private func reading(_ change: Int) {
        pending = max(0, pending + change)
        guard !state.drawn, let launch, pending > 0, !state.reading else { return }
        state.reading = true
        state.stage = launch.kind == .package ? "Loading the scene" : "Downloading"
    }

    /// The page has the files it asked for and works on them: its first frame compiles the shaders and builds the ray
    /// tracing structures, which holds the main thread for seconds (longer on a phone than on a Mac). Says so first.
    private func building() -> Bool {
        guard !state.drawn, state.reading, pending == 0, let launch else { return false }
        state.reading = false
        state.stage = launch.renderer == "hybrid" ? "Building the scene: shaders and ray tracing structures" : "Building the scene: shaders"
        RunLog.line("read \(servedURLs.count) files, \(bytes(state.served)) · building · \(RunLog.memory())")
        return true
    }

    func setRayTracing(_ on: Bool) {
        Preferences.shared.rayTracing = on
        send(["type": "rayTracing", "enabled": on])
    }

    // ---- HUD: the page's CSS overlay, drawn by WebKit (android/runtime/hud.ts) ----------

    private func overlay(_ message: [String: Any], raw: String) {
        guard let view, let launch, !failed else { return }
        if view.hud == nil {
            guard let hud = asset("hud.js") else { return }
            let config = WKWebViewConfiguration()
            config.websiteDataStore = .nonPersistent()
            config.allowsInlineMediaPlayback = true
            config.dataDetectorTypes = []
            let content = WKUserContentController()
            content.add(self, name: "trt")
            // hud.js talks to its host on the console, as with Android's WebView; a touchscreen must not select,
            // magnify or call out what the fingers hold.
            content.addUserScript(WKUserScript(source: """
                (()=>{const log=console.log.bind(console);console.log=(m,...r)=>{if(typeof m==='string'&&m.startsWith('TRT:'))webkit.messageHandlers.trt.postMessage(m.slice(4));else log(m,...r);};
                const s=document.createElement('style');s.textContent='html,body{touch-action:none;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none;-webkit-tap-highlight-color:transparent;-webkit-text-size-adjust:100%}input,textarea,select{-webkit-user-select:auto;user-select:auto}';
                document.documentElement.appendChild(s);})();
                """, injectionTime: .atDocumentStart, forMainFrameOnly: true))
            config.userContentController = content
            let web = HUDView(frame: view.box, configuration: config)
            web.navigationDelegate = self
            view.hud = web
            let nonce = UUID().uuidString.replacingOccurrences(of: "-", with: "")
            let html = "<html><head><meta name='viewport' content='width=960,user-scalable=no'>"
                + "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; img-src https: data: blob:; style-src 'unsafe-inline' https:; font-src https: data:; script-src 'nonce-\(nonce)'; base-uri 'none'\">"
                + "<style>html,body{margin:0;background:transparent}</style>"
                + "</head><body><script nonce='\(nonce)'>\(hud)</script></body></html>"
            HUDView.rules(for: launch.scope) { rules in
                if let rules { config.userContentController.add(rules) }
                web.loadHTMLString(html, baseURL: launch.url)
            }
            return
        }
        guard hudReady, let hud = view.hud else { return }
        hud.evaluateJavaScript("window.applyHUD(\(raw))", completionHandler: nil)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard webView === view?.hud, started else { return }
        hudReady = true
        send(["type": "hud-ready"])
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        // The HUD never navigates; its first document is the only one.
        decisionHandler(action.navigationType == .other && !hudReady ? .allow : .cancel)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        // iOS reclaims a web view's process under memory pressure: the menus come back with a fresh document.
        guard webView === view?.hud else { return }
        hudReady = false
        view?.hud = nil
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let text = message.body as? String,
              let m = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any],
              let type = m["type"] as? String,
              ["layout", "touch", "form", "hud-ready", "fonts"].contains(type) else { return }
        send(m)
        if type == "layout" { reveal() }
    }

    // ---- Touches, controllers, the app's lifecycle --------------------------------------

    /// Touches on the game's own view, in stage coordinates (960×540), one id per finger.
    fileprivate func touches(_ touches: Set<UITouch>, _ phase: String, in game: GameView) {
        let size = game.bounds.size
        guard size.width > 0, started, !failed else { return }
        for touch in touches {
            let key = ObjectIdentifier(touch)
            var id = touchIds[key]
            if id == nil {
                guard phase == "down" else { continue }
                nextTouch += 1
                id = nextTouch
                touchIds[key] = nextTouch
            }
            let p = touch.location(in: game)
            send(["type": "touch", "phase": phase, "id": id!, "x": p.x * StageWidth / size.width, "y": p.y * StageHeight / size.height,
                  "pointerType": "touch", "pressure": phase == "up" || phase == "cancel" ? 0 : max(0.5, touch.force / max(touch.maximumPossibleForce, 1))])
            if phase == "up" || phase == "cancel" { touchIds[key] = nil }
        }
    }

    private func installInput() {
        removeInput()
        let center = NotificationCenter.default
        observers.append(center.addObserver(forName: .GCControllerDidConnect, object: nil, queue: .main) { [weak self] _ in self?.controllers() })
        observers.append(center.addObserver(forName: .GCControllerDidDisconnect, object: nil, queue: .main) { [weak self] _ in self?.controllers() })
        observers.append(center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in self?.setBackground(true) })
        observers.append(center.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in self?.setBackground(false) })
        // Control Center, a call, the app switcher: let go of what the fingers and the controller were holding.
        observers.append(center.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { [weak self] _ in self?.letGo() })
        controllers()
    }

    private func removeInput() {
        for o in observers { NotificationCenter.default.removeObserver(o) }
        observers = []
        held = [:]
        touchIds = [:]
    }

    private func setBackground(_ on: Bool) {
        guard on != background else { return }
        background = on
        link?.isPaused = on
        if diagnostic { NSLog("ThreeRT %@", on ? "background" : "foreground") }
        guard started, !failed else { return }
        if on {
            letGo()
            send(["type": "suspend"])
        }
        _ = check(threert_visible(!on))
    }

    private func letGo() {
        guard started, !failed else { return }
        for (key, id) in touchIds { send(["type": "touch", "phase": "cancel", "id": id, "x": 0, "y": 0, "pointerType": "touch", "pressure": 0]); touchIds[key] = nil }
        for code in held.keys.sorted() where code.hasPrefix("pad.") { send(["type": "button", "code": String(code.dropFirst(4)), "down": false]) }
        held = [:]
    }

    private func controllers() {
        for c in GCController.controllers() {
            guard let pad = c.extendedGamepad else { continue }
            pad.valueChangedHandler = { [weak self] g, _ in self?.gamepad(g) }
        }
    }

    private func button(_ code: String, _ down: Bool) {
        let key = "pad." + code
        guard (held[key] ?? false) != down else { return }
        held[key] = down ? true : nil
        send(["type": "button", "code": code, "down": down])
    }

    private func gamepad(_ g: GCExtendedGamepad) {
        guard !background else { return }
        let buttons: [(String, GCControllerButtonInput)] = [
            ("a", g.buttonA), ("b", g.buttonB), ("x", g.buttonX), ("y", g.buttonY),
            ("l1", g.leftShoulder), ("r1", g.rightShoulder), ("l2", g.leftTrigger), ("r2", g.rightTrigger),
            ("up", g.dpad.up), ("down", g.dpad.down), ("left", g.dpad.left), ("right", g.dpad.right), ("start", g.buttonMenu)]
        for (code, b) in buttons { button(code, b.isPressed) }
        if let options = g.buttonOptions { button("select", options.isPressed) }
        // The page's y points down the screen, as on Android.
        let now: [Float] = [g.leftThumbstick.xAxis.value, -g.leftThumbstick.yAxis.value, g.rightThumbstick.xAxis.value, -g.rightThumbstick.yAxis.value]
        guard zip(now, axes).contains(where: { abs($0 - $1) > 0.01 }) else { return }
        axes = now
        send(["type": "axis", "lx": now[0], "ly": now[1], "rx": now[2], "ry": now[3]])
    }
}
