// The kept compatibility reports' own words (macos/ThreeRT/Report.swift): macos/build.ts and iphone/build.ts run this.
import Foundation

@main
struct ReportTest {
    static func expect(_ ok: Bool, _ what: String) {
        if !ok { fatalError("reports: \(what)") }
    }

    static func page(_ level: String, _ title: String, _ text: String, _ reasons: [String] = []) -> [String: Any] {
        ["schema": 1, "verdict": ["level": level, "title": title, "reasons": reasons], "text": text,
         "sections": [["title": "Project and client", "rows": [["label": "Renderer", "value": "three.js", "level": "ok"]]]]]
    }

    static func main() {
        var r = Report(title: "Edinburgh RT · 2", given: ["client": ["name": "ThreeRT for Mac", "version": "0.6.8"], "package": ["version": "2.0.0", "format": 1]])
        expect(r.verdict(running: true).title == "Starting", "a session starts without a verdict")
        r.page = page("ok", "Compatible", "Compatible: Edinburgh RT")
        expect(r.verdict(running: true).title == "Compatible", "the page's verdict")

        // The app went away under it: what the next start reads from the disk.
        let gone = Report(data: try! JSONSerialization.data(withJSONObject: r.json))!
        expect(gone == r && gone.verdict().title == "Ended unexpectedly" && gone.verdict().reasons == [Report.gone], "a session that never closed")
        expect(gone.text().hasPrefix("Ended unexpectedly\n- ") && gone.text().hasSuffix("\n\nCompatible: Edinburgh RT"), "its text says so first")
        r.closed = true
        expect(r.verdict().title == "Compatible" && r.text() == "Compatible: Edinburgh RT", "a session that ended well keeps the page's words")
        expect(r.sections.count == 1 && r.sections[0].rows[0].level == "ok", "rows")

        let saved = String(decoding: r.file(), as: UTF8.self).components(separatedBy: "\n--- data (JSON) ---\n")
        expect(saved.count == 2 && Report(data: Data(saved[1].utf8)) == r, "a saved file has the data")
        expect(r.fileName.hasPrefix("ThreeRT-report-Edinburgh-RT-2-") && r.fileName.hasSuffix(".txt"), "the file name")

        r.failure = "GPU device lost"
        expect(r.verdict().title == "Stopped by an error" && r.verdict().reasons == ["GPU device lost"], "a failure the page could not report")
        r.page = page("blocked", "Not compatible", "Not compatible: Edinburgh RT", ["No ray queries"])
        expect(r.verdict().title == "Not compatible" && r.verdict().reasons == ["No ray queries"], "the page's refusal")

        var early = Report(title: "Broken", given: ["package": ["source": "GitHub", "version": "1.2.0"]])
        early.failure = Report.tidy("Cannot read \(NSHomeDirectory())/x")
        early.closed = true
        expect(early.verdict().title == "Could not start" && early.verdict().reasons == ["Cannot read ~/x"], "a failure before the page, without the person's folder")
        expect(early.text().contains("Could not start: Broken") && early.sections[0].rows.contains { $0.label == "Version" && $0.value == "1.2.0" }, "a report without the page")
        expect(Report(data: Data("{".utf8)) == nil, "a broken file is left out")
        print("reports: ok")
    }
}
