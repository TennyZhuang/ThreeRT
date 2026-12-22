// One session's compatibility report (docs/DIAGNOSTICS.md) as the Mac and iPhone clients keep it: what the page said, and
// what only the app knows. Foundation only, so macos/tests/reports.swift runs it. Reports.swift keeps and shows them.
import Foundation

/// One session's report, as kept in reports/<id>.json.
struct Report: Identifiable, Equatable {
    struct Row: Identifiable { let id: Int; let label: String; let value: String; let level: String?; let detail: String? }
    struct Section: Identifiable { let id: Int; let title: String; let rows: [Row] }

    /// Milliseconds since 1970 when the session started: the file's name, and the order.
    let id: Int64
    let title: String
    /// What the page was opened with (`client`, `package`, `game`): enough for a report when the page never wrote one.
    let given: [String: Any]
    /// The page's last {type:"compatibility"}.
    var page: [String: Any]?
    /// Why the session stopped, from the app or the page.
    var failure: String?
    /// The session ended as it should: false while it runs, and for ever when the app went away under it.
    var closed = false

    init(title: String, given: [String: Any], id: Int64 = Int64(Date().timeIntervalSince1970 * 1000)) {
        self.id = id
        self.title = title
        self.given = given
    }

    init?(data: Data) {
        guard let m = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any], let id = (m["id"] as? NSNumber)?.int64Value, let title = m["title"] as? String else { return nil }
        self.id = id
        self.title = title
        given = m["given"] as? [String: Any] ?? [:]
        page = m["page"] as? [String: Any]
        failure = m["failure"] as? String
        closed = m["closed"] as? Bool ?? false
    }

    /// The kept file, and the machine-readable half of an exported one.
    var json: [String: Any] {
        var out: [String: Any] = ["schema": 1, "id": id, "title": title, "given": given, "closed": closed]
        if let page { out["page"] = page }
        if let failure { out["failure"] = failure }
        return out
    }

    static func == (a: Report, b: Report) -> Bool {
        a.id == b.id && a.failure == b.failure && a.closed == b.closed && (a.page?["text"] as? String) == (b.page?["text"] as? String)
    }

    var started: Date { Date(timeIntervalSince1970: Double(id) / 1000) }

    // ---- What it says -----------------------------------------------------------------

    static let gone = "ThreeRT went away during this session: it crashed, or the system stopped it."

    /// The page's verdict, unless the app knows better: a failure outside the page, or a session that never ended.
    /// `running`: this is the session in the player.
    func verdict(running: Bool = false) -> (level: String, title: String, reasons: [String]) {
        let v = page?["verdict"] as? [String: Any]
        let level = v?["level"] as? String ?? "checking", title = v?["title"] as? String ?? (running ? "Starting" : "No report"), reasons = v?["reasons"] as? [String] ?? []
        if let failure, level != "blocked", level != "failed" {
            return ("failed", page == nil ? "Could not start" : "Stopped by an error", [failure] + reasons.filter { $0 != failure })
        }
        if failure == nil, !closed, !running { return ("failed", "Ended unexpectedly", [Report.gone] + reasons) }
        return (level, title, reasons)
    }

    var sections: [Section] {
        if let page = page?["sections"] as? [[String: Any]] {
            return page.enumerated().map { i, s in
                Section(id: i, title: s["title"] as? String ?? "", rows: (s["rows"] as? [[String: Any]] ?? []).enumerated().map { j, r in
                    Row(id: j, label: r["label"] as? String ?? "", value: r["value"] as? String ?? "", level: r["level"] as? String, detail: r["detail"] as? String)
                })
            }
        }
        // The page never started: what it was given.
        func rows(_ m: [String: Any], _ keys: [(String, String)]) -> [Row] {
            keys.compactMap { key, label in m[key].map { (label, "\($0)") } }.enumerated().map { Row(id: $0, label: $1.0, value: $1.1, level: nil, detail: nil) }
        }
        let client = given["client"] as? [String: Any] ?? [:], package = given["package"] as? [String: Any] ?? [:]
        return [
            Section(id: 0, title: "Project", rows: rows(["title": title], [("title", "Project")]) + rows(package, [("source", "From"), ("version", "Version"), ("format", "Package format"), ("renderer", "Renderer"), ("files", "Package")]).map { Row(id: $0.id + 1, label: $0.label, value: $0.value, level: nil, detail: nil) }),
            Section(id: 1, title: "Client", rows: rows(client, [("name", "Client"), ("version", "Version"), ("build", "Build"), ("os", "System"), ("device", "Device")])),
        ]
    }

    /// What Copy puts on the clipboard: the page's own text, with the app's verdict first when that differs.
    func text(running: Bool = false) -> String {
        let v = verdict(running: running), own = (page?["verdict"] as? [String: Any])?["title"] as? String
        guard let text = page?["text"] as? String else {
            let head = ["ThreeRT compatibility report · \(started.formatted(.iso8601))", "", "\(v.title): \(title)"] + v.reasons.map { "- " + $0 }
            return (head + sections.flatMap { s in ["", s.title] + s.rows.map { "       \($0.label): \($0.value)" } }).joined(separator: "\n") + "\n"
        }
        return own == v.title ? text : ([v.title] + v.reasons.prefix(1).map { "- " + $0 }).joined(separator: "\n") + "\n\n" + text
    }

    /// What Save and Share write: the text to read, then everything as JSON.
    func file(running: Bool = false) -> Data {
        let data = (try? JSONSerialization.data(withJSONObject: json, options: [.sortedKeys])) ?? Data()
        return Data(text(running: running).utf8) + Data("\n--- data (JSON) ---\n".utf8) + data + Data("\n".utf8)
    }

    var fileName: String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyyMMdd-HHmm"
        let name = title.map { $0.isASCII && ($0.isLetter || $0.isNumber) ? $0 : "-" }
        return "ThreeRT-report-\(String(name).split(separator: "-").joined(separator: "-"))-\(f.string(from: started)).txt"
    }
}

extension Report {
    /// A failure from the app can name a file: without the person's folder, as the page's own report (scrubText).
    static func tidy(_ reason: String) -> String { reason.replacingOccurrences(of: NSHomeDirectory(), with: "~") }
}
