import CryptoKit
import Foundation

struct Failure: LocalizedError {
    let text: String
    init(_ text: String) { self.text = text }
    var errorDescription: String? { text }
}

/// A package's files.json: what to download, and the plan the page runs.
struct PackageFiles: Decodable {
    struct File: Decodable { let sha256: String; let bytes: Int64 }
    var format: Int
    var name: String?
    var version: String?
    var renderer: String?
    var entry: String
    var html: String?
    var resolution: Int?
    var files: [String: File]
    private var data = Data()
    private(set) var total: Int64 = 0
    /// The page's module plan (android/runtime/modules.ts), kept as JSON.
    var modules: [String: Any] = [:]
    var input: [String: Any]?
    var hybrid: [String: Any]?
    var hybridV2: [String: Any]?
    /// What the package says about itself, for the compatibility report. Nothing here changes how it is opened.
    private(set) var about: [String: Any] = [:]

    enum Keys: String, CodingKey { case format, name, version, renderer, entry, html, resolution, files }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        format = try c.decode(Int.self, forKey: .format)
        // A later format may no longer have our entry or file table.
        guard format == 1 else { throw Failure("This package needs a newer ThreeRT (format \(format))") }
        name = try c.decodeIfPresent(String.self, forKey: .name)
        version = try c.decodeIfPresent(String.self, forKey: .version)
        renderer = try c.decodeIfPresent(String.self, forKey: .renderer)
        if let renderer, !["webgpu", "hybrid", "webgl"].contains(renderer) {
            throw Failure("This package needs a newer ThreeRT (renderer \(renderer))")
        }
        entry = try c.decode(String.self, forKey: .entry)
        html = try c.decodeIfPresent(String.self, forKey: .html)
        resolution = try c.decodeIfPresent(Int.self, forKey: .resolution)
        files = try c.decode([String: File].self, forKey: .files)
    }

    static func parse(_ data: Data) throws -> PackageFiles {
        var files = try JSONDecoder().decode(PackageFiles.self, from: data)
        files.data = data
        let raw = try JSONSerialization.jsonObject(with: data) as? [String: Any] ?? [:]
        files.modules = raw["modules"] as? [String: Any] ?? [:]
        files.input = raw["input"] as? [String: Any]
        files.hybrid = raw["hybrid"] as? [String: Any]
        files.hybridV2 = raw["hybridV2"] as? [String: Any]
        files.about = raw.filter { ["format", "version", "build", "rendererRequirements", "builtWith", "hybrid", "hybridV2"].contains($0.key) }
        files.about["digest"] = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        guard let entry = files.modules[files.entry] as? [String: Any],
              let sha = entry["sha256"] as? String, files.files[files.entry]?.sha256 == sha else {
            throw Failure("The package's files.json has no matching plan for \(files.entry)")
        }
        for (path, file) in files.files {
            guard file.bytes >= 0, file.bytes <= Int64.max - files.total,
                  file.sha256.utf8.count == 64, file.sha256.allSatisfy({ $0.isHexDigit && !$0.isUppercase }) else {
                throw Failure("Invalid package record for \(path)")
            }
            files.total += file.bytes
        }
        return files
    }

    /// Only an intact candidate may replace the previously playable plan.
    func commit(to url: URL, hasBlob: (String) -> Bool) throws {
        guard files.values.allSatisfy({ hasBlob($0.sha256) }) else {
            throw Failure("Some of the package's files did not arrive")
        }
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try data.write(to: url, options: .atomic)
    }
}
