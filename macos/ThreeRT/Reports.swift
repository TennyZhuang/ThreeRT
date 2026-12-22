// Compatibility reports (docs/DIAGNOSTICS.md), shared by ThreeRT for macOS and for iPhone (iphone/). The page writes the
// report itself (android/runtime/report.ts): how the open project and this client match, what the GPU has, and what
// went wrong. The app keeps the last few sessions' on the device, adds what only it knows (a failure the page could not
// report, a session that never ended), and shows, copies and exports them. It never sends one. Report.swift is the model.
//
//   page → shell   {type:"compatibility", schema, verdict, sections, text, data} at the start, on changes, before an error
//   shell → page   {type:"compatibility"} asks for a fresh one
import Foundation
import SwiftUI
import UniformTypeIdentifiers

/// This app and device, as the page's report names them (`boot.client`).
enum ClientFacts {
    static var json: [String: Any] {
        let info = Bundle.main.infoDictionary
        let version = info?["CFBundleShortVersionString"] as? String ?? "?", build = info?["CFBundleVersion"] as? String ?? ""
        #if os(macOS)
        let name = "ThreeRT for Mac", system = "macOS", model = "hw.model"
        #else
        let name = "ThreeRT for iPhone", system = "iOS", model = "hw.machine"
        #endif
        var out: [String: Any] = [
            "name": name, "version": version, "os": system + " " + ProcessInfo.processInfo.operatingSystemVersionString.replacingOccurrences(of: "Version ", with: ""),
            "device": sysctl(model), "arch": "arm64", "memoryMb": Int(ProcessInfo.processInfo.physicalMemory >> 20),
        ]
        if !build.isEmpty, build != version { out["build"] = build }
        return out
    }

    private static func sysctl(_ name: String) -> String {
        var size = 0
        guard sysctlbyname(name, nil, &size, nil, 0) == 0, size > 0 else { return "?" }
        var value = [CChar](repeating: 0, count: size)
        return sysctlbyname(name, &value, &size, nil, 0) == 0 ? String(cString: value) : "?"
    }
}

/// The sessions kept on this device, newest first. On the main thread.
final class Reports: ObservableObject {
    static let shared = Reports(folder: Paths.support.appendingPathComponent("reports", isDirectory: true))
    static let kept = 8

    @Published private(set) var list: [Report] = []
    /// The session in the player.
    @Published private(set) var current: Int64?
    private let folder: URL
    private let disk = DispatchQueue(label: "ThreeRT reports", qos: .utility)

    init(folder: URL) {
        self.folder = folder
        let files = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
        list = files.filter { $0.pathExtension == "json" }.compactMap { (try? Data(contentsOf: $0)).flatMap(Report.init(data:)) }.sorted { $0.id > $1.id }
    }

    func report(_ id: Int64?) -> Report? { id.flatMap { id in list.first { $0.id == id } } }

    /// A title is about to open in the player.
    func begin(_ launch: Launch) {
        let report = Report(title: launch.title, given: ["client": ClientFacts.json, "package": launch.package.merging(["renderer": launch.renderer]) { $1 }])
        current = report.id
        insert(report)
    }

    func page(_ message: [String: Any]) {
        var m = message
        m["type"] = nil
        m["asked"] = nil
        change { $0.page = m }
    }

    func failed(_ reason: String) { change { $0.failure = Report.tidy(reason) } }

    /// The session ended, or (`paused`) the system may end it from here on without that being a crash.
    func end(paused: Bool = false) {
        change { $0.closed = true }
        if !paused { current = nil }
    }
    func resumed() { change { $0.closed = false } }

    /// A project that never reached the player: its package could not be read or downloaded.
    func refused(title: String, package: [String: Any], reason: String) {
        var report = Report(title: title, given: ["client": ClientFacts.json, "package": package])
        report.failure = Report.tidy(reason)
        report.closed = true
        insert(report)
    }

    func removeAll() {
        list.removeAll { $0.id != current }
        let keep = Set(list.map { "\($0.id).json" })
        disk.async { [folder] in
            for f in (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? [] where !keep.contains(f.lastPathComponent) { try? FileManager.default.removeItem(at: f) }
        }
    }

    private func insert(_ report: Report) {
        list.insert(report, at: 0)
        let old = list.dropFirst(Reports.kept).map(\.id)
        list = Array(list.prefix(Reports.kept))
        write(report)
        disk.async { [folder] in for id in old { try? FileManager.default.removeItem(at: folder.appendingPathComponent("\(id).json")) } }
    }

    private func change(_ edit: (inout Report) -> Void) {
        guard let i = list.firstIndex(where: { $0.id == current }) else { return }
        var report = list[i]
        edit(&report)
        guard report != list[i] else { return }
        list[i] = report
        write(report)
    }

    private func write(_ report: Report) {
        guard let data = try? JSONSerialization.data(withJSONObject: report.json) else { return }
        disk.async { [folder] in
            try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try? data.write(to: folder.appendingPathComponent("\(report.id).json"), options: .atomic)
        }
    }

    /// Before the app exits: what was written last reaches the disk.
    func flush() { disk.sync {} }
}

// ---------------------------------------------------------------------------------------------- the view

/// A verdict's or a row's signal.
struct ReportLamp: View {
    let level: String?
    var body: some View {
        let color: Color = switch level {
        case "ok": Ink.live
        case "note": Ink.bone2
        case "warn", "limited": Ink.warn
        case "fail", "blocked", "failed": Ink.fault
        case "wait", "checking": Ink.faint
        default: .clear
        }
        Circle().fill(color).frame(width: 7, height: 7)
    }
}

/// A report file for Save and Share.
struct ReportFile: FileDocument, Transferable {
    static let readableContentTypes: [UTType] = [.plainText]
    let name: String
    let data: Data
    init(_ report: Report, running: Bool) { name = report.fileName; data = report.file(running: running) }
    init(configuration: ReadConfiguration) throws { name = "report.txt"; data = configuration.file.regularFileContents ?? Data() }
    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper { FileWrapper(regularFileWithContents: data) }
    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(exportedContentType: .plainText) { file in
            let url = FileManager.default.temporaryDirectory.appendingPathComponent(file.name)
            try file.data.write(to: url, options: .atomic)
            return SentTransferredFile(url)
        }
    }
}

/// One session's report. While it is the one in the player, it follows the page.
struct ReportView: View {
    let id: Int64
    @ObservedObject private var reports = Reports.shared
    @State private var copied = false
    @State private var saving = false
    private let refresh = Timer.publish(every: 3, on: .main, in: .common).autoconnect()

    private var running: Bool { reports.current == id && reports.report(id)?.failure == nil }

    var body: some View {
        if let report = reports.report(id) {
            VStack(spacing: 0) {
                ScrollView {
                    VStack(alignment: .leading, spacing: 18) {
                        head(report)
                        ForEach(report.sections) { section($0) }
                    }
                    .padding(20)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                Rectangle().fill(Ink.hairline).frame(height: 1)
                actions(report)
            }
            .background(Ink.bg)
            .onAppear(perform: ask)
            .onReceive(refresh) { _ in ask() }
        } else {
            Text("This report is no longer kept.").font(.body).foregroundStyle(Ink.mute).padding(40)
        }
    }

    private func ask() { if running { Page.shared.send(["type": "compatibility"]) } }

    private func head(_ report: Report) -> some View {
        let v = report.verdict(running: running)
        return VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 9) {
                ReportLamp(level: v.level)
                Text(v.title).font(.section).foregroundStyle(Ink.bone)
            }
            Text("\(report.title) · \(report.started.formatted(date: .abbreviated, time: .shortened))").font(.caption).foregroundStyle(Ink.mute)
            ForEach(Array(v.reasons.enumerated()), id: \.offset) { Text($0.element).font(.body).foregroundStyle(Ink.bone2).fixedSize(horizontal: false, vertical: true) }
        }
        .textSelection(.enabled)
    }

    private func section(_ s: Report.Section) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(s.title).font(.title).foregroundStyle(Ink.bone).padding(.bottom, 6)
            ForEach(s.rows) { r in
                Rectangle().fill(Ink.hairline).frame(height: 1)
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    ReportLamp(level: r.level).alignmentGuide(.firstTextBaseline) { $0[.bottom] }
                    VStack(alignment: .leading, spacing: 3) {
                        HStack(alignment: .firstTextBaseline, spacing: 12) {
                            Text(r.label).font(.caption).foregroundStyle(Ink.bone2)
                            Spacer(minLength: 8)
                            Text(r.value).font(.mono(12)).foregroundStyle(Ink.bone).multilineTextAlignment(.trailing)
                        }
                        if let detail = r.detail { Text(detail).font(.caption).foregroundStyle(Ink.mute).fixedSize(horizontal: false, vertical: true) }
                    }
                }
                .padding(.vertical, 7)
                .accessibilityElement(children: .combine)
            }
        }
        .textSelection(.enabled)
    }

    private func actions(_ report: Report) -> some View {
        HStack(spacing: 10) {
            Text("Kept on this device. Nothing is sent.").font(.caption).foregroundStyle(Ink.mute).lineLimit(2)
            Spacer(minLength: 8)
            Button(copied ? "Copied" : "Copy") {
                Pasteboard.copy(report.text(running: running))
                copied = true
                DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { copied = false }
            }
            .buttonStyle(InkButtonStyle(kind: .secondary))
            #if os(macOS)
            Button("Save…") { saving = true }.buttonStyle(InkButtonStyle(kind: .primary))
                .fileExporter(isPresented: $saving, document: ReportFile(report, running: running), contentType: .plainText, defaultFilename: report.fileName) { _ in }
            #else
            let file = ReportFile(report, running: running)
            ShareLink(item: file, preview: SharePreview(file.name)) { Text("Share") }.buttonStyle(InkButtonStyle(kind: .primary))
            #endif
        }
        .padding(.horizontal, 20).padding(.vertical, 12)
    }
}

enum Pasteboard {
    static func copy(_ text: String) {
        #if os(macOS)
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
        #else
        UIPasteboard.general.string = text
        #endif
    }
}

/// A kept session in Settings' list.
struct ReportRow: View {
    let report: Report
    let running: Bool
    var body: some View {
        let v = report.verdict(running: running)
        HStack(spacing: 10) {
            ReportLamp(level: v.level)
            VStack(alignment: .leading, spacing: 2) {
                Text(report.title).lineLimit(1)
                Text("\(v.title) · \(report.started.formatted(date: .abbreviated, time: .shortened))").font(.footnote).foregroundStyle(.secondary).lineLimit(1)
            }
            Spacer(minLength: 0)
        }
        .contentShape(Rectangle())
    }
}
