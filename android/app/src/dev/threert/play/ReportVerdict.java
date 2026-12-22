package dev.threert.play;

import java.util.ArrayList;
import java.util.List;

/**
 * What a kept compatibility report says (docs/DIAGNOSTICS.md): the page's verdict, unless the app knows better: a
 * failure outside the page, or a session that never ended. The same rules as macos/ThreeRT/Reports.swift and
 * windows/app/Reports.cs. No Android here: tests/jvm.sh runs it.
 */
public record ReportVerdict(String level, String title, List<String> reasons) {
    static final String GONE = "ThreeRT went away during this session: it crashed, or the system stopped it.";

    /**
     * @param level   the page's verdict, or null when it never reported
     * @param failure why the session stopped, from the app or the page
     * @param exit    what Android says ended the app during this session, when it does
     * @param closed  the session ended as it should
     * @param running this is the session in the player
     */
    static ReportVerdict of(String level, String title, List<String> reasons, String failure, String exit, boolean closed, boolean running) {
        if (failure != null && !"blocked".equals(level) && !"failed".equals(level))
            return new ReportVerdict("failed", level == null ? "Could not start" : "Stopped by an error", first(failure, reasons));
        if (failure == null && !closed && !running) return new ReportVerdict("failed", "Ended unexpectedly", first(exit == null ? GONE : exit, reasons));
        if (level == null) return new ReportVerdict("checking", running ? "Starting" : "No report", List.of());
        return new ReportVerdict(level, title, List.copyOf(reasons));
    }

    private static List<String> first(String reason, List<String> rest) {
        List<String> out = new ArrayList<>();
        out.add(reason);
        for (String s : rest) if (!s.equals(reason)) out.add(s);
        return out;
    }

    /** A saved report's name: ThreeRT-report-Edinburgh-RT-20261222-0930.txt. */
    static String fileName(String title, String stamp) {
        String name = title.replaceAll("[^A-Za-z0-9]+", "-").replaceAll("^-|-$", "");
        return "ThreeRT-report-" + (name.isEmpty() ? "project" : name) + "-" + stamp + ".txt";
    }

    /** A failure from the app can name one of its own files: without the folder, as the page's report (scrubText). */
    static String tidy(String reason) {
        return reason.replaceAll("/(?:data/(?:user/\\d+|data)|storage/emulated/\\d+/Android/data)/[\\w.]+", "<app>");
    }
}
