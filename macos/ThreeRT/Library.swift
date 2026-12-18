import Foundation
import SwiftUI

// The library: the Meshy Land titles this build checked (page/catalog.json, the
// Android catalog with its module plans), and projects from GitHub. A GitHub
// project is any repository with a threert.json at its root that names a
// published package (docs/PROJECTS.md): the package's files.json lists
// every file with its digest, the app downloads them once and opens the
// project from that copy.

/// A GitHub repository's threert.json, the fields the app reads.
struct Manifest: Decodable {
    var name: String?
    var id: String?
    var version: String?
    var description: String?
    var renderer: String?
    var package: String?
    var web: String?
    var poster: String?
    var author: String?
    var resolution: Int?
    var input: InputDeclaration?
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
    /// The page's module plan (android/runtime/modules.ts), kept as JSON.
    var modules: [String: Any] = [:]
    var hybrid: [String: Any]?

    enum Keys: String, CodingKey { case format, name, version, renderer, entry, html, resolution, files }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        format = try c.decode(Int.self, forKey: .format)
        name = try c.decodeIfPresent(String.self, forKey: .name)
        version = try c.decodeIfPresent(String.self, forKey: .version)
        renderer = try c.decodeIfPresent(String.self, forKey: .renderer)
        entry = try c.decode(String.self, forKey: .entry)
        html = try c.decodeIfPresent(String.self, forKey: .html)
        resolution = try c.decodeIfPresent(Int.self, forKey: .resolution)
        files = try c.decode([String: File].self, forKey: .files)
    }

    static func parse(_ data: Data) throws -> PackageFiles {
        var files = try JSONDecoder().decode(PackageFiles.self, from: data)
        let raw = try JSONSerialization.jsonObject(with: data) as? [String: Any] ?? [:]
        files.modules = raw["modules"] as? [String: Any] ?? [:]
        files.hybrid = raw["hybrid"] as? [String: Any]
        guard files.format == 1 else { throw Failure("This package needs a newer ThreeRT (format \(files.format))") }
        guard let entry = files.modules[files.entry] as? [String: Any], entry["sha256"] is String else { throw Failure("The package's files.json has no plan for \(files.entry)") }
        return files
    }

    var total: Int64 { files.values.reduce(0) { $0 + $1.bytes } }
}

struct Failure: LocalizedError {
    let text: String
    init(_ text: String) { self.text = text }
    var errorDescription: String? { text }
}

/// A project from GitHub.
struct Project: Codable, Hashable, Identifiable {
    var repo: String
    var name: String
    var summary: String
    var renderer: String
    var package: String?
    var web: String?
    var poster: String?
    var version: String?
    var resolution: Int?
    /// The digest of the files.json installed, and its size on disk.
    var installed: String?
    var bytes: Int64?
    var featured = false
    /// What each way of playing it needs (threert.json `input`; android/INPUT.md). nil: it declares none, and plays in
    /// the device's mode.
    var input: InputDeclaration?

    var id: String { "github.com/" + repo }
    var owner: String { String(repo.split(separator: "/").first ?? "") }
    var page: URL { URL(string: "https://github.com/" + repo)! }
    /// The package's files.json.
    var filesURL: URL? {
        guard let package, var url = URL(string: package), url.scheme == "https" else { return nil }
        if url.pathExtension.lowercased() != "json" { url = url.appendingPathComponent("files.json") }
        return url
    }

    static let edinburgh = Project(
        repo: "threert/EdinburghRT", name: "EdinburghRT",
        summary: "Walk the Royal Mile past St Giles' Cathedral, ray traced: 3.95 million triangles of Edinburgh's Old Town, with hardware ray-traced shadows, reflections and indirect light.",
        renderer: "hybrid", package: "https://edinburgh.threert.app/threert/", web: "https://edinburgh.threert.app/play/",
        poster: "https://raw.githubusercontent.com/threert/EdinburghRT/HEAD/docs/royal-mile.webp", version: nil, resolution: 1080, featured: true,
        input: InputDeclaration(touch: .init(needs: ["input.touch"], controls: "page"), keyboard: .init(needs: ["input.text", "input.pointer"])))
}

/// A Meshy Land title from the catalog.
struct Title: Identifiable, Hashable {
    let id: String
    let name: String
    let author: String
    let genre: String
    let summary: String
    let renderer: String
    let page: URL?
    let multiplayer: Bool
}

/// An install under way.
struct Install: Equatable {
    var done: Int64 = 0
    var total: Int64 = 0
    var failure: String?
    var fraction: Double { total > 0 ? min(1, Double(done) / Double(total)) : 0 }
}

@MainActor
final class Library: ObservableObject {
    static let shared = Library()

    @Published private(set) var titles: [Title] = []
    @Published private(set) var projects: [Project] = []
    @Published private(set) var covers: [String: PlatformImage] = [:]
    @Published private(set) var installs: [String: Install] = [:]
    @Published private(set) var problem: String?
    private var entries: [String: [String: Any]] = [:]

    private init() {
        loadCatalog()
        loadProjects()
        Task { await refresh() }
    }

    // ---- Meshy Land ------------------------------------------------------------------------

    private func loadCatalog() {
        guard let url = Bundle.main.url(forResource: "catalog", withExtension: "json", subdirectory: "page"),
              let data = try? Data(contentsOf: url),
              let catalog = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let games = catalog["games"] as? [[String: Any]] else {
            problem = "The bundled catalog is missing"
            return
        }
        let images = catalog["coverImages"] as? [String: String] ?? [:]
        var list: [Title] = []
        for g in games {
            guard let slug = g["slug"] as? String, g["entry"] is String, g["playUrl"] is String, (g["source"] as? String) == "meshy.land" else { continue }
            entries[slug] = g
            list.append(Title(id: slug, name: g["title"] as? String ?? slug, author: g["author"] as? String ?? "", genre: g["genre"] as? String ?? "",
                              summary: (g["start"] as? String) ?? (g["description"] as? String) ?? "",
                              renderer: g["renderer"] as? String ?? "webgpu", page: (g["pageUrl"] as? String).flatMap(URL.init(string:)),
                              multiplayer: g["multiplayer"] as? Bool ?? false))
            if let uri = images[slug], let comma = uri.firstIndex(of: ","), let bytes = Data(base64Encoded: String(uri[uri.index(after: comma)...])), let image = PlatformImage(data: bytes) {
                covers[slug] = image
            }
        }
        titles = list
    }

    /// What the page needs to open a Meshy Land title.
    func launch(_ title: Title) throws -> Launch {
        guard var game = entries[title.id], let play = game["playUrl"] as? String, let url = URL(string: play),
              let entry = game["entry"] as? String, let sha = game["entrySha256"] as? String else { throw Failure("\(title.name) is not in this build's catalog") }
        guard let planURL = Bundle.main.url(forResource: sha, withExtension: "json", subdirectory: "page/plans"),
              let data = try? Data(contentsOf: planURL),
              let revision = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let modules = revision["modules"] as? [String: Any],
              (modules[entry] as? [String: Any])?["sha256"] as? String == sha else { throw Failure("Missing verified game revision") }
        game["revision"] = revision
        let base = url.deletingLastPathComponent()
        var pins: [URL: String] = [:]
        for (path, plan) in modules {
            if let plan = plan as? [String: Any], let sha = plan["sha256"] as? String, let u = URL(string: path, relativeTo: url)?.absoluteURL { pins[u] = sha }
        }
        if let metadata = revision["metadata"] as? [String: String] {
            for (name, sha) in metadata where name.hasSuffix(".json") {
                if let u = URL(string: name, relativeTo: url)?.absoluteURL, u.absoluteString.hasPrefix(base.absoluteString) { pins[u] = sha }
            }
        }
        return Launch(kind: .hosted, id: title.id, title: title.name, game: game, url: url, renderer: title.renderer,
                      scope: .hosted(base: base), pins: pins, resolution: 0)
    }

    // ---- GitHub projects --------------------------------------------------------------------

    private static var projectsFile: URL { Paths.support.appendingPathComponent("projects.json") }
    private static func filesCopy(_ p: Project) -> URL {
        Paths.support.appendingPathComponent("packages", isDirectory: true).appendingPathComponent(p.repo.replacingOccurrences(of: "/", with: "__") + ".files.json")
    }

    private func loadProjects() {
        var list = (try? JSONDecoder().decode([Project].self, from: Data(contentsOf: Library.projectsFile))) ?? []
        if let i = list.firstIndex(where: { $0.id.lowercased() == Project.edinburgh.id.lowercased() }) {
            list[i].featured = true
            if list[i].input == nil { list[i].input = Project.edinburgh.input }
        }
        else { list.insert(Project.edinburgh, at: 0) }
        projects = list
        if let url = Bundle.main.url(forResource: "edinburghrt", withExtension: "webp", subdirectory: "featured"), let image = PlatformImage(contentsOfFile: url.path) {
            covers[Project.edinburgh.id] = image
        }
        for p in list where covers[p.id] == nil { loadPoster(p) }
    }

    private func saveProjects() {
        try? FileManager.default.createDirectory(at: Paths.support, withIntermediateDirectories: true)
        if let data = try? JSONEncoder().encode(projects) { try? data.write(to: Library.projectsFile, options: .atomic) }
    }

    func project(_ id: String) -> Project? { projects.first { $0.id.lowercased() == id.lowercased() } }

    /// A title's or project's `input` (android/INPUT.md), for InputDevice.admit; nil when it declares none.
    func input(_ id: String) -> Any? {
        if let entry = entries[id] { return entry["input"] }
        return project(id)?.input?.json
    }

    /// "owner/repo", "github.com/owner/repo", an https://github.com address or a threert:// link → "owner/repo".
    nonisolated static func repo(from text: String) -> String? {
        var s = text.trimmingCharacters(in: .whitespacesAndNewlines)
        for prefix in ["threert://", "threerts://", "https://", "http://"] where s.lowercased().hasPrefix(prefix) { s = String(s.dropFirst(prefix.count)) }
        if s.lowercased().hasPrefix("www.") { s = String(s.dropFirst(4)) }
        if s.lowercased().hasPrefix("github.com/") { s = String(s.dropFirst("github.com/".count)) }
        let parts = s.split(separator: "/").prefix(2).map { String($0) }
        guard parts.count == 2 else { return nil }
        let name = parts[1].hasSuffix(".git") ? String(parts[1].dropLast(4)) : parts[1]
        let ok = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-_."))
        guard !parts[0].isEmpty, !name.isEmpty, parts[0].unicodeScalars.allSatisfy(ok.contains), name.unicodeScalars.allSatisfy(ok.contains) else { return nil }
        return parts[0] + "/" + name
    }

    /// Reads a repository's threert.json and adds (or updates) the project.
    @discardableResult
    func add(repo: String) async throws -> Project {
        let manifest = try await fetchManifest(repo)
        var p = project("github.com/" + repo) ?? Project(repo: repo, name: repo.components(separatedBy: "/").last ?? repo, summary: "", renderer: "webgpu")
        apply(manifest, to: &p)
        if let i = projects.firstIndex(where: { $0.id.lowercased() == p.id.lowercased() }) { projects[i] = p } else { projects.append(p) }
        saveProjects()
        if covers[p.id] == nil { loadPoster(p) }
        return p
    }

    private func apply(_ m: Manifest, to p: inout Project) {
        if let v = m.name, !v.isEmpty { p.name = v }
        if let v = m.description { p.summary = v }
        if let v = m.renderer { p.renderer = v }
        if let v = m.package { p.package = v }
        if let v = m.web { p.web = v }
        if let v = m.version { p.version = v }
        if let v = m.resolution { p.resolution = v }
        if let v = m.input { p.input = v }
        if let v = m.poster {
            p.poster = v.hasPrefix("https://") ? v : "https://raw.githubusercontent.com/\(p.repo)/HEAD/" + v.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        }
    }

    private func fetchManifest(_ repo: String) async throws -> Manifest {
        let url = URL(string: "https://raw.githubusercontent.com/\(repo)/HEAD/threert.json")!
        var request = URLRequest(url: url)
        request.cachePolicy = .reloadRevalidatingCacheData
        let (data, response) = try await URLSession.shared.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if status == 404 { throw Failure("github.com/\(repo) has no threert.json at its root") }
        guard status == 200 else { throw Failure("GitHub answered HTTP \(status) for \(repo)") }
        do { return try JSONDecoder().decode(Manifest.self, from: data) } catch { throw Failure("\(repo)'s threert.json is not valid: \(error.localizedDescription)") }
    }

    /// Fresh manifests for every project (quietly: the library works offline).
    func refresh() async {
        for p in projects {
            guard let m = try? await fetchManifest(p.repo), let i = projects.firstIndex(where: { $0.id == p.id }) else { continue }
            var q = projects[i]
            apply(m, to: &q)
            projects[i] = q
            if covers[q.id] == nil { loadPoster(q) }
        }
        saveProjects()
    }

    func remove(_ p: Project) {
        guard !p.featured else { return }
        projects.removeAll { $0.id == p.id }
        try? FileManager.default.removeItem(at: Library.filesCopy(p))
        saveProjects()
    }

    private func loadPoster(_ p: Project) {
        guard let poster = p.poster, let url = URL(string: poster) else { return }
        Task {
            guard let (data, _) = try? await URLSession.shared.data(from: url), let image = PlatformImage(data: data) else { return }
            covers[p.id] = image
        }
    }

    func installed(_ p: Project) -> Bool { p.installed != nil && FileManager.default.fileExists(atPath: Library.filesCopy(p).path) }

    /// Downloads the project's package: files.json, then every file it lists (checked against its digest).
    func install(_ id: String) async throws {
        guard let p = project(id), let filesURL = p.filesURL else { throw Failure("This project has not published a ThreeRT package yet") }
        installs[id] = Install()
        do {
            var request = URLRequest(url: filesURL)
            request.cachePolicy = .reloadIgnoringLocalCacheData
            let (data, response) = try await URLSession.shared.data(for: request)
            guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw Failure("No package at \(filesURL.absoluteString)") }
            let files = try PackageFiles.parse(data)
            installs[id]?.total = files.total
            let missing = files.files.filter { !Blobs.has($0.value.sha256) }
            var done = files.total - missing.values.reduce(0) { $0 + $1.bytes }
            installs[id]?.done = done
            try await withThrowingTaskGroup(of: Int64.self) { group in
                var queue = Array(missing)
                func next() {
                    guard let (path, file) = queue.popLast() else { return }
                    guard let url = URL(string: path, relativeTo: filesURL)?.absoluteURL, url.host == filesURL.host else { return }
                    group.addTask { try await Library.fetch(url, sha: file.sha256); return file.bytes }
                }
                for _ in 0..<4 { next() }
                while let bytes = try await group.next() {
                    done += bytes
                    installs[id]?.done = done
                    next()
                }
            }
            for file in files.files.values where !Blobs.has(file.sha256) { throw Failure("The package lists a file outside its own site") }
            let copy = Library.filesCopy(p)
            try FileManager.default.createDirectory(at: copy.deletingLastPathComponent(), withIntermediateDirectories: true)
            try data.write(to: copy, options: .atomic)
            if let i = projects.firstIndex(where: { $0.id == id }) {
                projects[i].installed = sha256Hex(data)
                projects[i].bytes = files.total
                if let v = files.version { projects[i].version = v }
            }
            saveProjects()
            installs[id] = nil
        } catch {
            installs[id]?.failure = error.localizedDescription
            throw error
        }
    }

    nonisolated private static func fetch(_ url: URL, sha: String) async throws {
        try await withCheckedThrowingContinuation { (go: CheckedContinuation<Void, Error>) in
            _ = HTTP.shared.download(url) { file, _, error in
                guard let file else { return go.resume(throwing: error ?? Failure("Download failed: \(url.lastPathComponent)")) }
                if Blobs.adopt(file, sha: sha) { go.resume() }
                else {
                    try? FileManager.default.removeItem(at: file)
                    go.resume(throwing: Failure("\(url.lastPathComponent) does not match the package's digest"))
                }
            }
        }
    }

    /// Brings an installed project up to its published package: reads files.json (briefly; offline,
    /// the installed copy plays) and, when it changed, downloads the files the new one adds.
    func updateIfNeeded(_ id: String) async {
        guard let p = project(id), installed(p), let filesURL = p.filesURL else { return }
        let request = URLRequest(url: filesURL, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 6)
        guard let (data, response) = try? await URLSession.shared.data(for: request),
              (response as? HTTPURLResponse)?.statusCode == 200, sha256Hex(data) != p.installed,
              (try? PackageFiles.parse(data)) != nil else { return }
        try? await install(id)
    }

    /// Removes a project's downloaded files (blobs no other package lists stay until the cache is cleared).
    func uninstall(_ id: String) {
        guard let i = projects.firstIndex(where: { $0.id == id }) else { return }
        try? FileManager.default.removeItem(at: Library.filesCopy(projects[i]))
        projects[i].installed = nil
        projects[i].bytes = nil
        saveProjects()
    }

    /// What the page needs to open an installed project.
    func launch(_ p: Project) throws -> Launch {
        guard let filesURL = p.filesURL, let data = try? Data(contentsOf: Library.filesCopy(p)) else { throw Failure("\(p.name) is not installed") }
        let files = try PackageFiles.parse(data)
        guard let index = URL(string: files.html ?? "index.html", relativeTo: filesURL)?.absoluteURL else { throw Failure("Invalid package") }
        var pins: [URL: String] = [:]
        for (path, file) in files.files {
            if let u = URL(string: path, relativeTo: filesURL)?.absoluteURL, u.host == filesURL.host { pins[u] = file.sha256 }
        }
        for (path, plan) in files.modules {
            if let plan = plan as? [String: Any], let sha = plan["sha256"] as? String, let u = URL(string: path, relativeTo: index)?.absoluteURL { pins[u] = sha }
        }
        var game: [String: Any] = [
            "slug": p.id, "id": p.id, "title": p.name, "author": p.owner, "entry": files.entry,
            "renderer": files.renderer ?? p.renderer,
            "revision": ["modules": files.modules],
        ]
        if let input = p.input { game["input"] = input.json }
        if let hybrid = files.hybrid { game["hybrid"] = hybrid }
        var origin = URLComponents()
        origin.scheme = "https"
        origin.host = filesURL.host
        origin.path = "/"
        return Launch(kind: .package, id: p.id, title: p.name, game: game, url: index, renderer: files.renderer ?? p.renderer,
                      scope: .package(origin: origin.url!, root: filesURL.deletingLastPathComponent()), pins: pins, resolution: files.resolution ?? p.resolution ?? 0)
    }

    /// Bytes the downloaded packages and pinned files take.
    func cacheSize() -> Int64 { Blobs.size() }

    func clearCache() {
        Blobs.clear()
        URLCache.shared.removeAllCachedResponses()
        for i in projects.indices { projects[i].installed = nil; projects[i].bytes = nil }
        try? FileManager.default.removeItem(at: Paths.support.appendingPathComponent("packages"))
        saveProjects()
    }
}
