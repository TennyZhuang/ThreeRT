// With Settings → Diagnostics on, the app keeps a log of each run for a tester to send back: the process's stderr
// (the native page's log: Rust panics, wgpu errors, the page's console warnings), the page's diagnostic reports, and
// the memory footprint every two seconds from a background queue, so the last lines before a crash or a memory kill
// are on disk. At launch the last run's log becomes previous-run.log, which Settings shows for a screenshot or Share.
import Foundation
import os

enum RunLog {
    static let folder = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
    static let current = folder.appendingPathComponent("run.log")
    static let previous = folder.appendingPathComponent("previous-run.log")
    private static var timer: DispatchSourceTimer?
    private static let clock: DateFormatter = {
        let f = DateFormatter()
        f.dateFormat = "HH:mm:ss.SSS"
        return f
    }()

    /// Keeps the last run's log and, with Diagnostics on, starts this run's.
    static func start() {
        let fm = FileManager.default
        if fm.fileExists(atPath: current.path) {
            try? fm.removeItem(at: previous)
            try? fm.moveItem(at: current, to: previous)
        }
        guard Preferences.shared.diagnostics else { return }
        fm.createFile(atPath: current.path, contents: nil)
        guard freopen(current.path, "a", stderr) != nil else { return }
        setvbuf(stderr, nil, _IONBF, 0)
        let info = Bundle.main.infoDictionary
        line("ThreeRT \(info?["CFBundleShortVersionString"] as? String ?? "?") (\(info?["CFBundleVersion"] as? String ?? "?")) · \(model()) · iOS \(ProcessInfo.processInfo.operatingSystemVersionString)")
        let t = DispatchSource.makeTimerSource(queue: .global(qos: .utility))
        t.schedule(deadline: .now() + 2, repeating: 2)
        t.setEventHandler { line(memory()) }
        t.resume()
        timer = t
    }

    static func line(_ text: String) {
        guard Preferences.shared.diagnostics else { return }
        fputs("\(clock.string(from: Date())) \(text)\n", stderr)
    }

    /// What the app uses (phys_footprint, what iOS counts against the app's limit) and what it may still take.
    static func memory() -> String {
        var info = task_vm_info_data_t()
        var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<natural_t>.size)
        let result = withUnsafeMutablePointer(to: &info) {
            $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count) }
        }
        let used = result == KERN_SUCCESS ? Double(info.phys_footprint) / 1e9 : -1
        return String(format: "memory %.2f GB used · %.2f GB left", used, Double(os_proc_available_memory()) / 1e9)
    }

    /// The last lines of the previous run's log, if there is one.
    static func previousTail(_ lines: Int = 120) -> String? {
        guard let data = try? Data(contentsOf: previous), !data.isEmpty else { return nil }
        return String(decoding: data, as: UTF8.self).split(separator: "\n", omittingEmptySubsequences: false).suffix(lines).joined(separator: "\n")
    }

    /// The hardware model (iPhone18,2), which names the chip.
    static func model() -> String {
        var info = utsname()
        uname(&info)
        return withUnsafeBytes(of: &info.machine) { String(decoding: $0.prefix(while: { $0 != 0 }), as: UTF8.self) }
    }
}
