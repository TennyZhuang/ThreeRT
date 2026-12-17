// Updates: Sparkle (sparkle-project.org) with its standard window. The app checks threert.dev/releases/appcast.xml
// once a day (Info.plist: SUFeedURL, SUEnableAutomaticChecks), and on "Check for Updates…" (the app menu) or Settings'
// "Check Now". An update is the release's disk image, signed with the team's EdDSA key (Info.plist: SUPublicEDKey)
// and with the app's own Developer ID inside; Sparkle refuses anything else. tools/release.ts writes the feed.
//
// For tests: THREERT_UPDATE_FEED=<url> reads another feed, THREERT_UPDATE_CHECK=1 checks in the background at launch
// (with automatic downloads on, the update is installed when the app quits), THREERT_NO_UPDATES=1 never starts it.
import Combine
import Foundation
import Sparkle

@MainActor
final class Updates: NSObject, ObservableObject, SPUUpdaterDelegate {
    static let shared = Updates()

    @Published private(set) var canCheck = false
    @Published private(set) var lastCheck: Date?
    @Published var automaticChecks = false { didSet { if updater?.automaticallyChecksForUpdates != automaticChecks { updater?.automaticallyChecksForUpdates = automaticChecks } } }
    @Published var automaticDownloads = false { didSet { if updater?.automaticallyDownloadsUpdates != automaticDownloads { updater?.automaticallyDownloadsUpdates = automaticDownloads } } }
    /// Off in a build that cannot update (THREERT_NO_UPDATES).
    let enabled = ProcessInfo.processInfo.environment["THREERT_NO_UPDATES"] == nil

    private var controller: SPUStandardUpdaterController?
    private var updater: SPUUpdater? { controller?.updater }
    private var watching: [AnyCancellable] = []

    private override init() {
        super.init()
        guard enabled else { return }
        let c = SPUStandardUpdaterController(startingUpdater: true, updaterDelegate: self, userDriverDelegate: nil)
        controller = c
        c.updater.publisher(for: \.canCheckForUpdates).receive(on: RunLoop.main).sink { [weak self] in self?.canCheck = $0 }.store(in: &watching)
        c.updater.publisher(for: \.lastUpdateCheckDate).receive(on: RunLoop.main).sink { [weak self] in self?.lastCheck = $0 }.store(in: &watching)
        automaticChecks = c.updater.automaticallyChecksForUpdates
        automaticDownloads = c.updater.automaticallyDownloadsUpdates
        if ProcessInfo.processInfo.environment["THREERT_UPDATE_CHECK"] == "1" { c.updater.checkForUpdatesInBackground() }
    }

    /// The standard check: a window saying what there is (or that this is the newest).
    func check() { controller?.checkForUpdates(nil) }

    nonisolated func feedURLString(for updater: SPUUpdater) -> String? {
        ProcessInfo.processInfo.environment["THREERT_UPDATE_FEED"]
    }
}
