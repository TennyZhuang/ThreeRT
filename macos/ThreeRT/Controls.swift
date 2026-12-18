import Combine
import Foundation
import GameController

/// What this device gives a game (android/INPUT.md), kept current as controllers come and go: the capabilities the
/// client really delivers to a page, and the input mode in effect. The library's badges and the player read this one
/// object, so a title the device cannot play says so before it opens, and the player never starts it.
///
/// - Mac: its window's keys and mouse reach the page (Page.swift), so `input.text` and `input.pointer`, in the
///   keyboard mode: the desktop pages the titles were written as.
/// - iPhone: `input.touch` (the screen the game is on), in touch mode; with a connected controller, the mode Settings →
///   Controls picks (the controller by default, as on Android).
/// - Both: a controller with sticks (`extendedGamepad`, which Page.swift reads) adds `input.buttons` and the two
///   sticks. Nothing else is claimed: no keyboard on the phone (its keys don't reach the page), no on-screen controller.
final class InputDevice: ObservableObject {
    static let shared = InputDevice()

    @Published private(set) var capabilities: Set<String> = []
    @Published private(set) var mode: Scheme = .gamepad
    private var observers: [NSObjectProtocol] = []
    private var preference: AnyCancellable?

    private init() {
        for name in [Notification.Name.GCControllerDidConnect, .GCControllerDidDisconnect] {
            observers.append(NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in self?.update() })
        }
        #if os(iOS)
        // @Published sends before the property changes: take the new value from the stream.
        preference = Preferences.shared.$controls.dropFirst().sink { [weak self] value in self?.update(preferring: value) }
        #endif
        update()
    }

    func update(preferring choice: String? = nil) {
        #if os(macOS)
        var caps: Set<String> = ["input.pointer", "input.text"]
        let preference = Scheme.keyboard
        #else
        var caps: Set<String> = ["input.touch"]
        let preference = Scheme(rawValue: choice ?? Preferences.shared.controls)
        #endif
        if GCController.controllers().contains(where: { $0.extendedGamepad != nil }) {
            caps.formUnion(["input.buttons", "input.analog.left", "input.analog.right"])
        }
        if caps != capabilities { capabilities = caps }
        let now = InputModel.mode(caps, preference: preference)
        if now != mode { mode = now }
    }

    /// Whether this device can play a title (its catalog entry's or project's `input`), and how.
    func admit(_ input: Any?) -> Admission { InputModel.admit(input, caps: capabilities, mode: mode) }

    /// Both ways a phone can play with a controller connected: the choice Settings → Controls offers.
    var offersChoice: Bool { InputModel.modes(capabilities).count > 1 }
}
