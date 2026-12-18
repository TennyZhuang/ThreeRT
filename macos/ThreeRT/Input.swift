import Foundation

// What a title needs and what this device has (android/INPUT.md): android/catalog/capabilities.ts in Swift, shared
// by the Mac and iPhone clients. macos/tests/admission.swift checks it against the fixtures every implementation
// reads (android/catalog/test/admission.tsv). Foundation only.
//
// A client reports the capability ids it has (Page.capabilities()) and draws no controls of its own for a title:
// what the page shows comes from the title's `input`, through the scheme admission picks. A title that cannot be
// played here says so in the library, before it opens.

/// A way to play a title: a controller, the screen, or a keyboard and a mouse (the desktop page as it was written).
enum Scheme: String, CaseIterable {
    case gamepad, touch, keyboard
}

struct Admission {
    let ok: Bool
    /// The scheme the title plays with; nil when it cannot be played.
    let scheme: Scheme?
    /// The device's input mode the title was admitted in.
    let mode: Scheme
    /// False when the title plays another way than the device's mode.
    let preferred: Bool
    /// False for a title without a declaration (an opened project that declares no `input`).
    let declared: Bool
    /// `fine` or `coarse`: what the page is told about its pointer.
    let pointer: String
    /// Per declared scheme, what the device lacks, when the title cannot be played.
    let misses: [(Scheme, [String])]

    /// capabilities.ts WORDS: the badge of a title that plays only one way, how it plays, the sentence for a mode the
    /// title lacks, and the badge of a title that needs it.
    private static func words(_ scheme: Scheme) -> (only: String, plays: String, lacks: String, needs: String) {
        switch scheme {
        case .gamepad: ("Controller only", "Plays with the controller", "This title has no controller support", "Needs controller")
        case .touch: ("Touch only", "Plays by touch", "This title has no touch controls", "Needs touch")
        case .keyboard: ("Keyboard only", "Plays with a keyboard and mouse", "This title has no keyboard controls", "Needs keyboard")
        }
    }

    /// The tile's badge, or "" when there is nothing to say.
    var badge: String {
        if ok { return preferred ? "" : Self.words(scheme!).only }
        return misses.count == 1 ? Self.words(misses[0].0).needs : "Unavailable"
    }

    /// The sentence for a hint line, or "" when there is nothing to say.
    var detail: String {
        if ok { return preferred ? "" : Self.words(scheme!).plays + " · " + Self.words(mode).lacks }
        return "Not available on this device · " + reason
    }

    /// The sentence's second half, for a line that already shows the badge or a disabled Play.
    var reason: String {
        if ok { return preferred ? "" : Self.words(scheme!).plays }
        return "Needs " + misses.map { InputModel.need($0.0, $0.1) }.joined(separator: " or ")
    }
}

enum InputModel {
    /// The modes a device can be put in, in this order: the controller with buttons, touch with a touchscreen, the
    /// keyboard with a keyboard and a mouse.
    static func modes(_ caps: Set<String>) -> [Scheme] {
        var out: [Scheme] = []
        if caps.contains("input.buttons") { out.append(.gamepad) }
        if caps.contains("input.touch") { out.append(.touch) }
        if caps.contains("input.text") && caps.contains("input.pointer") { out.append(.keyboard) }
        return out
    }

    /// The mode in effect: the preference (the user's, or the client's own) where the device offers it, otherwise
    /// the first it offers.
    static func mode(_ caps: Set<String>, preference: Scheme?) -> Scheme {
        let offered = modes(caps)
        if let preference, offered.contains(preference) { return preference }
        return offered.first ?? .gamepad
    }

    /// A title's `input` per scheme: what each needs. nil for a title that declares none.
    static func needs(_ input: Any?) -> [Scheme: [String]]? {
        guard let input = input as? [String: Any] else { return nil }
        var out: [Scheme: [String]] = [:]
        for scheme in Scheme.allCases {
            guard let spec = input[scheme.rawValue] as? [String: Any] else { continue }
            out[scheme] = spec["needs"] as? [String] ?? []
        }
        return out
    }

    /// What the page is told about its pointer under a scheme.
    static func pagePointer(_ input: Any?, _ scheme: Scheme) -> String {
        switch scheme {
        case .touch: return "coarse"
        case .keyboard: return "fine"
        case .gamepad:
            let gamepad = (input as? [String: Any])?["gamepad"] as? [String: Any]
            return gamepad?["pointer"] as? String ?? "fine"
        }
    }

    /// Whether a device with `caps` in mode `mode` can play a title, and how: the mode's own scheme first, then the
    /// others in their order. A title without a declaration is admitted in the mode.
    static func admit(_ input: Any?, caps: Set<String>, mode: Scheme) -> Admission {
        guard let needs = needs(input) else {
            return Admission(ok: true, scheme: mode, mode: mode, preferred: true, declared: false, pointer: pagePointer(nil, mode), misses: [])
        }
        let order = [mode] + Scheme.allCases.filter { $0 != mode }
        for scheme in order {
            guard let list = needs[scheme], list.allSatisfy(caps.contains) else { continue }
            return Admission(ok: true, scheme: scheme, mode: mode, preferred: scheme == mode, declared: true, pointer: pagePointer(input, scheme), misses: [])
        }
        let misses = Scheme.allCases.compactMap { s in needs[s].map { (s, $0.filter { !caps.contains($0) }) } }
        return Admission(ok: false, scheme: nil, mode: mode, preferred: false, declared: true, pointer: "fine", misses: misses)
    }

    /// The ways a title declares it can be played, in words: "Touch, a controller or a keyboard and mouse".
    static func ways(_ input: Any?) -> String {
        guard let needs = needs(input) else { return "Declared by the project" }
        let words = Scheme.allCases.filter { needs[$0] != nil }.map { s in
            switch s { case .touch: "touch"; case .gamepad: "a controller"; case .keyboard: "a keyboard and mouse" }
        }
        guard let last = words.last else { return "–" }
        let text = words.count == 1 ? last : words.dropLast().joined(separator: ", ") + " or " + last
        return text.prefix(1).uppercased() + text.dropFirst()
    }

    private static func name(_ id: String) -> String {
        switch id {
        case "input.buttons": "a controller"
        case "input.analog.left": "a left stick"
        case "input.analog.right": "a right stick"
        case "input.touch": "a touchscreen"
        case "input.touch.auxiliary": "a touch second screen"
        case "input.pointer": "a mouse"
        case "input.text": "a keyboard"
        case "display.auxiliary": "a second screen"
        default: id
        }
    }

    /// One scheme's misses in words: "a touchscreen", "a controller with a right stick".
    static func need(_ scheme: Scheme, _ missing: [String]) -> String {
        if scheme == .gamepad, !missing.contains("input.buttons") {
            let sticks = missing.filter { $0.hasPrefix("input.analog.") }
            let rest = missing.filter { !$0.hasPrefix("input.analog.") }.map(name)
            let stick = sticks.count == 2 ? "a controller with two sticks" : sticks.count == 1 ? "a controller with " + name(sticks[0]) : ""
            return ([stick] + rest).filter { !$0.isEmpty }.joined(separator: " and ")
        }
        return missing.map(name).joined(separator: " and ")
    }
}

/// A title's or project's `input` as threert.json declares it (unknown fields are ignored).
struct InputDeclaration: Codable, Hashable {
    struct Spec: Codable, Hashable {
        var needs: [String]
        var controls: String?
        var pointer: String?
    }
    var gamepad: Spec?
    var touch: Spec?
    var keyboard: Spec?

    /// As the page reads it (`boot.game.input`) and InputModel.admit takes it.
    var json: [String: Any] {
        var out: [String: Any] = [:]
        for (scheme, spec) in [(Scheme.gamepad, gamepad), (.touch, touch), (.keyboard, keyboard)] {
            guard let spec else { continue }
            var o: [String: Any] = ["needs": spec.needs]
            if let c = spec.controls { o["controls"] = c }
            if let p = spec.pointer { o["pointer"] = p }
            out[scheme.rawValue] = o
        }
        return out
    }
}
