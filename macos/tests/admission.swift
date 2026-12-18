import Foundation

// macos/ThreeRT/Input.swift against the admission fixtures every implementation reads
// (android/catalog/test/admission.tsv), and the words capabilities.ts notice() says. The Mac and iPhone build scripts
// run it before building:
//
//   swiftc -parse-as-library macos/ThreeRT/Input.swift macos/tests/admission.swift -o /tmp/admission
//   /tmp/admission android/catalog/test/admission.tsv

@main
enum AdmissionTest {
    static func input(_ column: String) -> [String: Any]? {
        if column == "-" { return nil }
        var out: [String: Any] = [:]
        for entry in column.split(separator: " ") {
            let parts = entry.split(separator: ":", omittingEmptySubsequences: false)
            out[String(parts[0])] = ["needs": parts[1].split(separator: ",").map(String.init)]
        }
        return out
    }

    static func expected(_ a: Admission) -> String {
        if a.ok { return "ok \(a.scheme!.rawValue)" + (a.preferred ? "" : " fallback") }
        return "no " + a.misses.map { "\($0.0.rawValue):\($0.1.joined(separator: ","))" }.joined(separator: " ")
    }

    static func check(_ ok: Bool, _ what: @autoclosure () -> String) {
        if !ok { FileHandle.standardError.write(("admission: " + what() + "\n").data(using: .utf8)!); exit(1) }
    }

    static func main() throws {
        let path = CommandLine.arguments.dropFirst().first ?? "android/catalog/test/admission.tsv"
        var n = 0
        for line in try String(contentsOfFile: path, encoding: .utf8).split(separator: "\n") where !line.hasPrefix("#") {
            let c = line.split(separator: "\t", omittingEmptySubsequences: false).map(String.init)
            let caps: Set<String> = c[1] == "-" ? [] : Set(c[1].split(separator: ",").map(String.init))
            let got = expected(InputModel.admit(input(c[0]), caps: caps, mode: Scheme(rawValue: c[2])!))
            check(got == c[3], "\(line) → \(got)")
            n += 1
        }
        check(n >= 20, "only \(n) fixtures")
        let desktop: [String: Any] = ["gamepad": ["needs": ["input.buttons"]], "keyboard": ["needs": ["input.text", "input.pointer"]]]
        let phone = InputModel.admit(desktop, caps: ["input.touch"], mode: .touch)
        check(phone.badge == "Unavailable" && phone.detail == "Not available on this device · Needs a controller or a keyboard and a mouse", phone.detail)
        let sticks = InputModel.admit(["gamepad": ["needs": ["input.buttons", "input.analog.left", "input.analog.right"]]], caps: ["input.buttons"], mode: .gamepad)
        check(sticks.badge == "Needs controller" && sticks.reason == "Needs a controller with two sticks", sticks.reason)
        let typed = InputModel.admit(desktop, caps: ["input.touch", "input.text", "input.pointer"], mode: .touch)
        check(typed.badge == "Keyboard only" && typed.detail == "Plays with a keyboard and mouse · This title has no touch controls", typed.detail)
        let coarse = InputModel.admit(["gamepad": ["needs": ["input.buttons"], "pointer": "coarse"]], caps: ["input.buttons"], mode: .gamepad)
        check(coarse.pointer == "coarse", "gamepad.pointer coarse")
        check(InputModel.modes(["input.pointer", "input.text", "input.buttons"]) == [.gamepad, .keyboard], "desktop modes")
        check(InputModel.mode(["input.touch", "input.buttons"], preference: nil) == .gamepad, "a controller first")
        check(InputModel.mode(["input.touch"], preference: .gamepad) == .touch, "no controller: touch")
        print("admission: \(n) fixtures pass")
    }
}
