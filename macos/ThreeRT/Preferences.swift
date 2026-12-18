import Foundation
import SwiftUI

/// What a person sets once: kept in the app's defaults.
final class Preferences: ObservableObject {
    static let shared = Preferences()

    /// The most pixels (height) a page draws: 720, 1080, 1440, or 0 for the display's own.
    @Published var resolutionCap: Int { didSet { UserDefaults.standard.set(resolutionCap, forKey: "resolutionCap") } }
    /// Ray tracing in hybrid projects, where the Mac has the hardware.
    @Published var rayTracing: Bool { didSet { UserDefaults.standard.set(rayTracing, forKey: "rayTracing") } }
    /// The iPhone app's diagnostics panel over a game (GPU, ray tracing state, frame rate, the page's warnings).
    @Published var diagnostics: Bool { didSet { UserDefaults.standard.set(diagnostics, forKey: "diagnostics") } }

    private init() {
        let d = UserDefaults.standard
        d.register(defaults: ["resolutionCap": Preferences.defaultCap, "rayTracing": true])
        resolutionCap = d.integer(forKey: "resolutionCap")
        rayTracing = d.bool(forKey: "rayTracing")
        diagnostics = d.bool(forKey: "diagnostics")
    }

    /// The drawable height for a title: its own resolution and the setting, whichever is less.
    func resolution(for launch: Launch) -> Int {
        let cap = resolutionCap > 0 ? resolutionCap : 4320
        return max(360, min(cap, launch.resolution > 0 ? launch.resolution : cap))
    }

    #if os(macOS)
    static let defaultCap = 1080
    static let caps: [(Int, String)] = [(720, "720p"), (1080, "1080p"), (1440, "1440p"), (0, "Display")]
    #else
    // A phone's screen is small and its GPU shares the battery: 720p unless the person asks for more.
    static let defaultCap = 720
    static let caps: [(Int, String)] = [(540, "540p"), (720, "720p"), (1080, "1080p"), (0, "Display")]
    #endif
}
