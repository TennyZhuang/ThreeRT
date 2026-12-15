package dev.threert.play.menu;

import android.content.Context;
import android.graphics.*;
import android.text.TextPaint;
import android.view.View;
import java.util.Locale;

/**
 * Live readings of the render loop: frame rate, frame time, guest CPU and GPU
 * time, the backing height the frame budget chose, the display target and
 * the thermal state, plus ten seconds of frame times as an area chart.
 * Redrawn four times a second while visible; the samples cost nothing else.
 */
final class PerfView extends View {
    private final Stats stats;
    private final Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final TextPaint big, unit, name, axis;
    private final float d;
    String preset = "";

    PerfView(Context c, Stats stats) {
        super(c);
        this.stats = stats;
        d = Theme.dp(c, 1);
        big = Theme.ink(c, Theme.BOLD, 26, Theme.IVORY);
        unit = Theme.ink(c, Theme.MEDIUM, 12.5f, Theme.MUTED);
        name = Theme.ink(c, Theme.BOLD, 11, Theme.FAINT);
        name.setLetterSpacing(.08f);
        axis = Theme.ink(c, Theme.MEDIUM, 10.5f, Theme.GHOST);
    }

    static String thermal(int t) {
        return switch (t) {
            case 0 -> "Cool";
            case 1 -> "Light";
            case 2 -> "Moderate";
            case 3 -> "Severe";
            case 4, 5, 6 -> "Critical";
            default -> "—";
        };
    }

    static int health(float fps, int target) {
        if (fps <= 0) return Theme.GHOST;
        float goal = target > 0 ? target : 60;
        return fps >= goal * .95f ? Theme.GOOD : fps >= goal * .75f ? Theme.WARN : Theme.BAD;
    }

    private void tile(Canvas c, float x, float y, float w, float h, String label, String value, String suffix, int color) {
        fill.setColor(Theme.SURFACE);
        c.drawRoundRect(x, y, x + w, y + h, 14 * d, 14 * d, fill);
        c.drawText(label, x + 14 * d, y + 22 * d, name);
        big.setColor(color);
        float vw = big.measureText(value);
        c.drawText(value, x + 14 * d, y + h - 16 * d, big);
        if (suffix != null) c.drawText(suffix, x + 18 * d + vw, y + h - 16 * d, unit);
    }

    @Override protected void onDraw(Canvas c) {
        float w = getWidth(), h = getHeight();
        float[] s = stats.summary();
        int target = stats.target, height = stats.height;
        // Four tiles in a row on a second screen, two by two in the narrower side sheet.
        int cols = w < 470 * d ? 2 : 4;
        float gap = 10 * d, tw = (w - (cols - 1) * gap) / cols, th = cols == 2 ? 68 * d : 76 * d;
        String[] labels = {"FRAME RATE", "FRAME TIME", "SCRIPT CPU", "GPU"};
        String[] values = {s[0] > 0 ? String.valueOf(Math.round(s[0])) : "—", s[1] > 0 ? fmt(s[1]) : "—",
            s[2] > 0 ? fmt(s[2]) : "—", s[3] > 0 ? fmt(s[3]) : "—"};
        for (int i = 0; i < 4; i++)
            tile(c, (i % cols) * (tw + gap), (i / cols) * (th + gap), tw, th, labels[i], values[i], i == 0 ? "fps" : "ms",
                i == 0 ? health(s[0], target) : Theme.IVORY);
        float y2 = (4 / cols) * (th + gap), th2 = 58 * d, tw2 = (w - 2 * 10 * d) / 3;
        small(c, 0, y2, tw2, th2, "RENDER HEIGHT", height > 0 ? height + "p" + (preset.isEmpty() ? "" : "  ·  " + preset) : preset);
        small(c, tw2 + 10 * d, y2, tw2, th2, "DISPLAY TARGET", target > 0 ? target + " Hz" : "Every vsync");
        small(c, 2 * (tw2 + 10 * d), y2, tw2, th2, "THERMAL", thermal(stats.thermal));
        // Graph: one bar per presented frame, newest on the right.
        float gy = y2 + th2 + 12 * d, gh = h - gy;
        if (gh < 60 * d) return;
        fill.setColor(Theme.SURFACE);
        c.drawRoundRect(0, gy, w, h, 14 * d, 14 * d, fill);
        float left = 40 * d, right = w - 14 * d, top = gy + 30 * d, bottom = h - 14 * d;
        c.drawText("FRAME TIME · LAST 10 S", 14 * d, gy + 22 * d, name);
        float max = 50; // ms at the top of the graph
        for (float ms : new float[]{16.7f, 33.3f}) {
            float yy = bottom - (bottom - top) * ms / max;
            fill.setColor(Theme.LINE_STRONG);
            c.drawRect(left, yy, right, yy + d, fill);
            c.drawText(ms < 20 ? "16.7" : "33.3", 12 * d, yy + 4 * d, axis);
        }
        int n = stats.count();
        long newest = n > 0 ? stats.vsync[stats.at(0)] : 0, prev = 0;
        float span = 10_000;
        // Late means later than the frame budget's own target, not 60 Hz.
        float budget = 1000f / (target > 0 ? target : 60) * 1.06f;
        Path area = new Path(), edge = new Path();
        boolean open = false;
        float lastX = right;
        for (int i = 0; i < n; i++) {
            int k = stats.at(i);
            if (!stats.presented[k]) continue;
            long t = stats.vsync[k];
            if (prev != 0) {
                float ms = (prev - t) / 1e6f, age = (newest - prev) / 1e6f;
                if (age > span) break;
                float x = right - (right - left) * age / span;
                float yy = bottom - (bottom - top) * Math.min(ms, max) / max;
                if (!open) { area.moveTo(x, bottom); area.lineTo(x, yy); edge.moveTo(x, yy); open = true; }
                else { area.lineTo(x, yy); edge.lineTo(x, yy); }
                lastX = x;
                if (ms > budget * 1.5f) {
                    // A hitch: a marker the eye finds without reading numbers.
                    fill.setColor(ms > budget * 2.5f ? Theme.BAD : Theme.WARN);
                    c.drawCircle(x, yy, 2.6f * d, fill);
                }
            }
            prev = t;
        }
        if (open) {
            area.lineTo(lastX, bottom);
            area.close();
            fill.setShader(new LinearGradient(0, top, 0, bottom, Theme.alpha(Theme.IVORY, .22f), Theme.alpha(Theme.IVORY, .03f), Shader.TileMode.CLAMP));
            c.drawPath(area, fill);
            fill.setShader(null);
            fill.setStyle(Paint.Style.STROKE);
            fill.setStrokeWidth(1.4f * d);
            fill.setStrokeJoin(Paint.Join.ROUND);
            fill.setColor(Theme.alpha(Theme.IVORY, .8f));
            c.drawPath(edge, fill);
            fill.setStyle(Paint.Style.FILL);
        }
        // GPU line on the same scale, where the timer reported.
        fill.setStyle(Paint.Style.STROKE);
        fill.setStrokeWidth(1.6f * d);
        fill.setColor(Theme.ACCENT);
        Path p = new Path();
        boolean started = false;
        for (int i = 0; i < n; i++) {
            int k = stats.at(i);
            if (stats.gpu[k] <= 0) continue;
            float age = (newest - stats.vsync[k]) / 1e6f;
            if (age > span) break;
            float x = right - (right - left) * age / span;
            float yy = bottom - (bottom - top) * Math.min(stats.gpu[k] / 1e6f, max) / max;
            if (!started) { p.moveTo(x, yy); started = true; } else p.lineTo(x, yy);
        }
        c.drawPath(p, fill);
        fill.setStyle(Paint.Style.FILL);
        axis.setColor(Theme.ACCENT);
        float lw = axis.measureText("GPU");
        c.drawText("GPU", right - lw, gy + 22 * d, axis);
        axis.setColor(Theme.MUTED);
        c.drawText("Frame", right - lw - axis.measureText("Frame") - 12 * d, gy + 22 * d, axis);
        axis.setColor(Theme.GHOST);
    }

    private void small(Canvas c, float x, float y, float w, float h, String label, String value) {
        fill.setColor(Theme.SURFACE);
        c.drawRoundRect(x, y, x + w, y + h, 14 * d, 14 * d, fill);
        c.drawText(label, x + 14 * d, y + 21 * d, name);
        unit.setColor(Theme.IVORY);
        unit.setTextSize(15 * d);
        Theme.line(c, unit, value, x + 14 * d, y + h - 13 * d, w - 28 * d);
        unit.setTextSize(12.5f * d);
        unit.setColor(Theme.MUTED);
    }

    private static String fmt(float v) { return String.format(Locale.ROOT, v < 10 ? "%.1f" : "%.0f", v); }
}
