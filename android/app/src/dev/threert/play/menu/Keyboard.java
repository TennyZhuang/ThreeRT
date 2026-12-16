package dev.threert.play.menu;

import android.content.Context;
import android.graphics.*;
import android.text.TextPaint;
import android.util.SparseArray;
import android.util.SparseIntArray;
import android.view.MotionEvent;
import android.view.View;
import java.util.*;
import java.util.function.BiConsumer;

/**
 * The full keyboard of a dual-screen handheld's second screen. It takes the
 * top half of that screen while it is open, with the touchpad below it
 * (MenuView): Esc and the number row, the letters, Tab, Ctrl, Shift, Alt,
 * Space, Enter, Backspace and arrows. Fn swaps in F1 to F12, punctuation and
 * the navigation keys. Keys the game reads are lit, and Fn carries a dot
 * when some of them are on its layer.
 *
 * Every key is held while touched, so keys chord across both thumbs. A quick
 * tap of Shift, Ctrl or Alt also applies it to the next key, as on a phone.
 * The D-pad moves between keys and A taps the focused one.
 */
final class Keyboard extends View implements Nav.Target {
    /** A key on the 11-unit grid: its code on each layer, its row, left edge and width in units. */
    private record Key(String code, String fn, int row, float x, float w) {
        String code(boolean layer) { return layer ? fn : code; }
    }

    private static final float UNITS = 11;
    private static final Set<String> MODIFIERS = Set.of("ShiftLeft", "ControlLeft", "AltLeft");
    private static final String FN = "Fn";
    /** Caps drawn a shade darker, as a keyboard's function keys are. */
    private static final Set<String> FUNCTION = Set.of("Escape", "Tab", "Backspace", "Enter", "ShiftLeft", "ControlLeft", "AltLeft", FN);
    private final List<Key> keys = new ArrayList<>();
    private final BiConsumer<String, Boolean> sink;
    private final Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final TextPaint ink, small, tiny;
    private final float d;

    private boolean layer;
    /** Keys the page reads (Menu.keys). */
    private final Set<String> lit = new HashSet<>();
    /** Pointer → key index and the code it sent (Fn may change layers under a held key), and how many touches hold each code. */
    private final SparseIntArray touching = new SparseIntArray();
    private final SparseArray<String> sent = new SparseArray<>();
    private final Map<String, Integer> holds = new HashMap<>();
    /** Modifiers tapped for the next key, and those sent down for a key that is still held. */
    private final Set<String> latched = new LinkedHashSet<>();
    private final Map<Integer, List<String>> applied = new HashMap<>();
    /** A modifier's touch: when it went down, and whether another key went down while it was held. */
    private final Map<Integer, Long> modifierDown = new HashMap<>();
    private final Set<Integer> chorded = new HashSet<>();
    private int focus = -1;

    Keyboard(Context c, BiConsumer<String, Boolean> sink) {
        super(c);
        this.sink = sink;
        d = Theme.dp(c, 1);
        ink = Theme.ink(c, Theme.MEDIUM, 17, Theme.IVORY);
        small = Theme.ink(c, Theme.MEDIUM, 13, Theme.IVORY);
        tiny = Theme.ink(c, Theme.MEDIUM, 11.5f, Theme.IVORY);
        setContentDescription("Keyboard");
        String[] digits = {"Digit1", "Digit2", "Digit3", "Digit4", "Digit5", "Digit6", "Digit7", "Digit8", "Digit9", "Digit0"};
        String[] f1 = {"F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8", "F9", "F10"};
        row(0, new String[]{"Escape"}, new String[]{"Escape"}, 1);
        row(0, digits, f1, 1);
        row(1, new String[]{"Tab"}, new String[]{"Tab"}, 1);
        row(1, letters("QWERTYUIOP"), new String[]{"F11", "F12", "Minus", "Equal", "BracketLeft", "BracketRight", "Backslash", "Semicolon", "Quote", "Backquote"}, 1);
        row(2, new String[]{"ControlLeft"}, new String[]{"ControlLeft"}, 1);
        row(2, letters("ASDFGHJKL"), new String[]{"Comma", "Period", "Slash", "Insert", "Delete", "Home", "End", "PageUp", "PageDown"}, 1);
        row(2, new String[]{"Backspace"}, new String[]{"Backspace"}, 1);
        row(3, new String[]{"ShiftLeft"}, new String[]{"ShiftLeft"}, 2);
        row(3, letters("ZXCVBNM"), letters("ZXCVBNM"), 1);
        row(3, new String[]{"ArrowUp", "Enter"}, new String[]{"ArrowUp", "Enter"}, 1);
        row(4, new String[]{FN, "AltLeft"}, new String[]{FN, "AltLeft"}, 1.25f);
        row(4, new String[]{"Space"}, new String[]{"Space"}, 5.5f);
        row(4, new String[]{"ArrowLeft", "ArrowDown", "ArrowRight"}, new String[]{"ArrowLeft", "ArrowDown", "ArrowRight"}, 1);
    }

    private static String[] letters(String s) {
        String[] out = new String[s.length()];
        for (int i = 0; i < s.length(); i++) out[i] = "Key" + s.charAt(i);
        return out;
    }

    private void row(int row, String[] codes, String[] fn, float w) {
        float x = 0;
        for (Key k : keys) if (k.row == row) x = Math.max(x, k.x + k.w);
        for (int i = 0; i < codes.length; i++) keys.add(new Key(codes[i], fn[i], row, x + i * w, w));
    }

    /** The keys the page reads: their caps are lit. */
    void lit(Collection<String> codes) {
        lit.clear();
        lit.addAll(codes);
        invalidate();
    }

    // ---- Geometry ------------------------------------------------------------------

    private float pad() { return 6 * d; }
    private float gap() { return 6 * d; }
    private float unit() { return (getWidth() - 2 * pad() + gap()) / UNITS; }
    private float rowH() { return (getHeight() - 2 * pad() + gap()) / 5; }

    private void bounds(Key k, RectF out) {
        float u = unit(), h = rowH(), x = pad() + k.x * u, y = pad() + k.row * h;
        out.set(x, y, x + k.w * u - gap(), y + h - gap());
    }

    /** The key under a touch; gaps belong to the nearest key in the row. */
    private int keyAt(float x, float y) {
        int row = Math.max(0, Math.min(4, (int) ((y - pad() + gap() / 2) / rowH())));
        float units = (x - pad() + gap() / 2) / unit();
        int best = -1;
        float distance = Float.MAX_VALUE;
        for (int i = 0; i < keys.size(); i++) {
            Key k = keys.get(i);
            if (k.row != row) continue;
            float dd = units < k.x ? k.x - units : units > k.x + k.w ? units - k.x - k.w : 0;
            if (dd < distance) { distance = dd; best = i; }
        }
        return best;
    }

    // ---- Keys ------------------------------------------------------------------------

    private void send(String code, boolean down) {
        int n = holds.getOrDefault(code, 0) + (down ? 1 : -1);
        if (n < 0) return;
        holds.put(code, n);
        if (down && n == 1) sink.accept(code, true);
        if (!down && n == 0) sink.accept(code, false);
    }

    private void down(int pointer, int index, long time) {
        Key k = keys.get(index);
        String code = k.code(layer);
        touching.put(pointer, index);
        sent.put(pointer, code);
        Theme.tick(this);
        if (code.equals(FN)) return;
        if (MODIFIERS.contains(code)) {
            modifierDown.put(pointer, time);
            send(code, true);
            return;
        }
        // Every held modifier now forms a chord; tapped ones apply to this key.
        for (int p : modifierDown.keySet()) chorded.add(p);
        List<String> with = new ArrayList<>();
        for (String m : latched) { send(m, true); with.add(m); }
        latched.clear();
        applied.put(pointer, with);
        send(code, true);
    }

    private void up(int pointer, long time, boolean cancel) {
        String code = sent.get(pointer);
        touching.delete(pointer);
        sent.remove(pointer);
        if (code == null) return;
        if (code.equals(FN)) {
            if (!cancel) setLayer(!layer);
            return;
        }
        if (MODIFIERS.contains(code)) {
            Long at = modifierDown.remove(pointer);
            boolean chord = chorded.remove(pointer);
            send(code, false);
            // A quick tap alone: the next key gets it. Tapping again takes it back.
            if (!cancel && !chord && at != null && time - at < 350) {
                if (!latched.remove(code)) latched.add(code);
            }
            return;
        }
        send(code, false);
        List<String> with = applied.remove(pointer);
        if (with != null) for (String m : with) send(m, false);
    }

    private void setLayer(boolean on) {
        layer = on;
        invalidate();
    }

    @Override public boolean onTouchEvent(MotionEvent e) {
        switch (e.getActionMasked()) {
            case MotionEvent.ACTION_DOWN, MotionEvent.ACTION_POINTER_DOWN -> {
                int i = e.getActionIndex(), key = keyAt(e.getX(i), e.getY(i));
                if (key >= 0) down(e.getPointerId(i), key, e.getEventTime());
                getParent().requestDisallowInterceptTouchEvent(true);
            }
            case MotionEvent.ACTION_UP, MotionEvent.ACTION_POINTER_UP -> up(e.getPointerId(e.getActionIndex()), e.getEventTime(), false);
            case MotionEvent.ACTION_CANCEL -> {
                for (int i = 0; i < e.getPointerCount(); i++) up(e.getPointerId(i), e.getEventTime(), true);
            }
            default -> {}
        }
        invalidate();
        return true;
    }

    /** Lets go of every key and forgets tapped modifiers, as when the keyboard closes. */
    void releaseAll() {
        for (Map.Entry<String, Integer> h : holds.entrySet()) if (h.getValue() > 0) sink.accept(h.getKey(), false);
        holds.clear();
        touching.clear();
        sent.clear();
        applied.clear();
        modifierDown.clear();
        chorded.clear();
        latched.clear();
        invalidate();
    }

    // ---- Controller: the D-pad moves between keys, A taps the focused one ------------

    @Override public void press() {
        if (focus < 0 || focus >= keys.size()) return;
        String code = keys.get(focus).code(layer);
        Theme.tick(this);
        if (code.equals(FN)) { setLayer(!layer); return; }
        if (MODIFIERS.contains(code)) {
            if (!latched.remove(code)) latched.add(code);
            invalidate();
            return;
        }
        List<String> with = new ArrayList<>(latched);
        latched.clear();
        for (String m : with) send(m, true);
        send(code, true);
        invalidate();
        // Long enough for a page polling keys once a frame at 30 Hz to see it.
        postDelayed(() -> {
            send(code, false);
            for (String m : with) send(m, false);
            invalidate();
        }, 90);
    }

    @Override public boolean step(int dx, int dy) {
        if (focus < 0) return false;
        Key from = keys.get(focus);
        if (dx != 0) {
            int next = focus + dx;
            if (next < 0 || next >= keys.size() || keys.get(next).row != from.row) return false;
            focus = next;
        } else {
            int row = from.row + dy;
            if (row < 0 || row > 4) return false;
            focus = nearest(row, from.x + from.w / 2);
        }
        invalidate();
        return true;
    }

    private int nearest(int row, float centre) {
        int best = 0;
        float distance = Float.MAX_VALUE;
        for (int i = 0; i < keys.size(); i++) {
            Key k = keys.get(i);
            if (k.row != row) continue;
            float dd = Math.abs(k.x + k.w / 2 - centre);
            if (dd < distance) { distance = dd; best = i; }
        }
        return best;
    }

    @Override public void enter(int dx, int dy, RectF from) {
        if (from == null) { focus = nearest(1, 1.5f); invalidate(); return; }
        int row = dy < 0 ? 4 : dy > 0 ? 0 : Math.max(0, Math.min(4, (int) ((from.centerY() - pad()) / rowH())));
        float centre = dx > 0 ? 0 : dx < 0 ? UNITS : (from.centerX() - pad()) / unit();
        focus = nearest(row, centre);
        invalidate();
    }

    private final RectF r = new RectF();

    @Override public void part(RectF out) {
        bounds(keys.get(Math.max(0, Math.min(focus, keys.size() - 1))), out);
    }

    @Override public float radius(Context c) { return 9 * d; }
    @Override public void focused(boolean on) { invalidate(); }

    // ---- Drawing -----------------------------------------------------------------------

    private static String label(String code) {
        return switch (code) {
            case "ShiftLeft" -> "Shift";
            case "ControlLeft" -> "Ctrl";
            case "AltLeft" -> "Alt";
            case "Escape" -> "Esc";
            case "Enter" -> "Enter";
            case "Backspace" -> "⌫";
            case "Space" -> "";
            case "Minus" -> "-";
            case "Equal" -> "=";
            case "BracketLeft" -> "[";
            case "BracketRight" -> "]";
            case "Backslash" -> "\\";
            case "Semicolon" -> ";";
            case "Quote" -> "'";
            case "Backquote" -> "`";
            case "Comma" -> ",";
            case "Period" -> ".";
            case "Slash" -> "/";
            case "Insert" -> "Ins";
            case "Delete" -> "Del";
            case "PageUp" -> "PgUp";
            case "PageDown" -> "PgDn";
            default -> Theme.action(code);
        };
    }

    /** Whether some key the page reads is only on the Fn layer (or only off it, while Fn is on). */
    private boolean litElsewhere() {
        for (Key k : keys) {
            String other = k.code(!layer);
            if (!other.equals(k.code(layer)) && lit.contains(other)) return true;
        }
        return false;
    }

    @Override protected void onDraw(Canvas c) {
        float edge = 2.5f * d, radius = 9 * d;
        boolean elsewhere = litElsewhere();
        for (int i = 0; i < keys.size(); i++) {
            Key k = keys.get(i);
            String code = k.code(layer);
            bounds(k, r);
            boolean down = holds.getOrDefault(code, 0) > 0 || touching.indexOfValue(i) >= 0;
            boolean on = latched.contains(code) || (code.equals(FN) && layer);
            boolean read = lit.contains(code);
            // A dark base under each cap: pressed caps drop onto it.
            fill.setColor(down ? Theme.alpha(Theme.ACCENT, .35f) : 0xff0b0c0f);
            c.drawRoundRect(r.left, r.top + edge, r.right, r.bottom, radius, radius, fill);
            float lift = down ? edge : 0;
            fill.setColor(down ? Theme.PRESSED : on ? Theme.mix(Theme.RAISED, Theme.ACCENT, .28f) : FUNCTION.contains(code) ? Theme.SURFACE : Theme.RAISED);
            c.drawRoundRect(r.left, r.top + lift, r.right, r.bottom - edge + lift, radius, radius, fill);
            if (read && !down) {
                // A key the game reads: a warm rim along the cap's lower edge.
                fill.setColor(Theme.alpha(Theme.ACCENT, .75f));
                c.drawRoundRect(r.left + radius, r.bottom - edge - 2.2f * d, r.right - radius, r.bottom - edge - .6f * d, d, d, fill);
            }
            String text = code.equals(FN) ? "Fn" : label(code);
            TextPaint p = text.length() > 3 ? tiny : text.length() > 1 ? small : ink;
            p.setColor(down || on || read ? Theme.ACCENT : FUNCTION.contains(code) ? Theme.MUTED : Theme.IVORY);
            float cy = (r.top + r.bottom - edge) / 2 + lift, tw = Math.min(p.measureText(text), r.width() - 6 * d);
            Theme.line(c, p, text, r.centerX() - tw / 2, Theme.centerBaseline(p, cy), r.width() - 6 * d);
            if (code.equals(FN) && elsewhere) {
                fill.setColor(Theme.ACCENT);
                c.drawCircle(r.right - 7 * d, r.top + 7 * d + lift, 2.6f * d, fill);
            }
        }
    }
}
