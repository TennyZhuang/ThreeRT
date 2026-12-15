package dev.threert.play.menu;

import java.util.ArrayDeque;

/** The newest console lines of the running realm. UI thread only. */
final class Console {
    static final class Line {
        final String level, text;
        final long time;
        Line(String level, String text, long time) { this.level = level; this.text = text; this.time = time; }
    }
    private final ArrayDeque<Line> lines = new ArrayDeque<>();
    private final int capacity;
    int revision, errors, warnings;

    Console(int capacity) { this.capacity = capacity; }

    void add(String level, String text) {
        if (text == null) return;
        String l = switch (level) { case "error", "warn", "info", "debug" -> level; default -> "log"; };
        if (l.equals("error")) errors++;
        else if (l.equals("warn")) warnings++;
        String t = text.length() > 600 ? text.substring(0, 600) + "…" : text;
        lines.addLast(new Line(l, t, System.currentTimeMillis()));
        while (lines.size() > capacity) lines.removeFirst();
        revision++;
    }

    void clear() { lines.clear(); errors = warnings = 0; revision++; }
    Iterable<Line> all() { return lines; }
    int size() { return lines.size(); }
}
