import Foundation

// Exercise the actual parser and cache write used by both Apple hosts. No network or graphics context.
@main
enum PackageTest {
    static func main() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let copy = folder.appendingPathComponent("project.files.json")
        let id = String(repeating: "a", count: 64)
        let other = String(repeating: "b", count: 64)
        let base: [String: Any] = [
            "format": 1, "entry": "game.js", "renderer": "hybrid",
            "modules": ["game.js": ["sha256": id, "length": 1, "edits": []] as [String: Any]],
            "files": ["game.js": ["sha256": id, "bytes": 1] as [String: Any]],
            "hybrid": ["quality": "performance"]
        ]
        func serialize(_ overrides: [String: Any]) throws -> Data {
            try JSONSerialization.data(withJSONObject: base.merging(overrides) { _, value in value })
        }
        let old = try serialize([:])
        let legacy = try PackageFiles.parse(old)
        precondition(legacy.hybrid?["quality"] as? String == "performance" && legacy.hybridV2 == nil)
        try legacy.commit(to: copy) { $0 == id }

        // A newer format might omit the entire old file table. Diagnose
        // the incompatible version before trying to decode its payload.
        for (candidate, reason) in [
            (Data(#"{"format":2}"#.utf8), "newer ThreeRT"),
            (try serialize(["renderer": "future"]), "newer ThreeRT"),
            (try serialize(["modules": ["game.js": ["sha256": other]]]), "matching plan"),
            (try serialize(["files": ["game.js": ["sha256": id, "bytes": -1] as [String: Any]]]), "Invalid package"),
            (try serialize(["files": [
                "game.js": ["sha256": id, "bytes": 1] as [String: Any],
                "new.bin": ["sha256": other, "bytes": 3] as [String: Any]
            ]]), "did not arrive")
        ] {
            do {
                try PackageFiles.parse(candidate).commit(to: copy) { $0 == id }
                fatalError("Accepted invalid or incomplete update")
            } catch let error as Failure {
                precondition(error.text.contains(reason), error.text)
            }
            let offline = try Data(contentsOf: copy)
            precondition(offline == old)
            _ = try PackageFiles.parse(offline)
        }

        let update = try serialize([
            "hybrid": ["reflectionSamples": 0], "hybridV2": ["targetFps": 60],
            "unrecognized": "optional", "input": ["keyboard": ["needs": ["input.pointer"]]]
        ])
        let newer = try PackageFiles.parse(update)
        precondition(newer.hybrid?["reflectionSamples"] as? Int == 0)
        precondition(newer.hybridV2?["targetFps"] as? Int == 60 && newer.input?["keyboard"] != nil)
        try newer.commit(to: copy) { $0 == id }
        let cached = try Data(contentsOf: copy)
        precondition(cached == update)
        let malformed = try PackageFiles.parse(serialize(["hybridV2": 42]))
        precondition(malformed.hybridV2 == nil && malformed.hybrid != nil)
        print("Package compatibility and offline update tests passed")
    }
}
