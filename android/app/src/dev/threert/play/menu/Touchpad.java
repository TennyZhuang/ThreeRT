package dev.threert.play.menu;

import android.content.Context;
import android.graphics.*;
import android.text.TextPaint;
import android.util.SparseArray;
import android.view.MotionEvent;
import android.view.View;

/**
 * A laptop-style touchpad for desktop pages: the pad moves the main screen's
 * pointer, the two keys below it are the mouse buttons, and the key at the
 * end of that row opens or closes the keyboard (Keyboard) above the pad.
 *
 * One finger moves (hover), a tap clicks, tap-and-slide drags. Two fingers
 * scroll, pinch zooms (a ctrl+wheel, as browsers report trackpad pinches) and
 * a two-finger tap is a right click. A thumb can hold a button while another
 * finger moves. While the page holds pointer lock the pad steers the camera.
 */
final class Touchpad extends View {
    interface Sink {
        void move(float dx, float dy, boolean locked);
        void button(int button, boolean down);
        void wheel(float dx, float dy, boolean zoom);
        /** Leave pointer lock, as Escape does in a browser. */
        void escape();
        /** Open or close the keyboard. */
        void keyboard();
    }

    private static final int TAP_MS = 220, TAP_DRAG_MS = 300, KEYBOARD = -2;
    private final Sink sink;
    private final Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final TextPaint hintInk, buttonInk, captionInk, keyInk;
    private final float d;

    private static final class Finger {
        float x, y, startX, startY, speed;
        long down, t;
        boolean pad; // false: on a mouse button
        int button = -1;
        float glow = 1;
    }
    private final SparseArray<Finger> fingers = new SparseArray<>();
    private final boolean[] held = new boolean[3];
    private int padCount, maxPad;
    private long lastTapUp = -10_000, gestureStart;
    private boolean tapDrag, dragging, scrolling, pinching, moved;
    private float lastSpan, lastCx, lastCy, travel;
    boolean locked;
    boolean used;
    /** The keyboard is open above the pad: its key is lit. */
    boolean typing;
    private boolean keyboardHeld;

    Touchpad(Context c, Sink sink) {
        super(c);
        this.sink = sink;
        d = Theme.dp(c, 1);
        hintInk = Theme.ink(c, Theme.REGULAR, 13, Theme.FAINT);
        captionInk = Theme.ink(c, Theme.BOLD, 11, Theme.GHOST);
        captionInk.setLetterSpacing(.1f);
        buttonInk = Theme.ink(c, Theme.MEDIUM, 13.5f, Theme.MUTED);
        keyInk = Theme.ink(c, Theme.MEDIUM, 11.5f, Theme.IVORY);
        setContentDescription("Touchpad");
    }

    private float buttonsTop() { return getHeight() - 58 * d; }
    /** Where the keyboard key starts: the mouse buttons share the rest of the row. */
    private float keyboardLeft() { return getWidth() - 76 * d; }

    // The release chip shown at the top right while the page holds pointer lock.
    private final RectF release = new RectF();
    private boolean releasing;

    private void layoutRelease() {
        float tw = buttonInk.measureText("Release"), gw = keyInk.measureText("Esc") + 12 * d;
        float w = 10 * d + gw + 8 * d + tw + 14 * d, h = 34 * d;
        release.set(getWidth() - 10 * d - w, 10 * d, getWidth() - 10 * d, 10 * d + h);
    }

    private boolean hitRelease(float x, float y) {
        layoutRelease();
        return x >= release.left - 8 * d && x <= release.right + 8 * d && y >= release.top - 8 * d && y <= release.bottom + 8 * d;
    }

    @Override public boolean onTouchEvent(MotionEvent e) {
        int action = e.getActionMasked();
        long now = e.getEventTime();
        if (releasing) {
            // The chip owns this touch until the finger lifts.
            if (action == MotionEvent.ACTION_UP) {
                releasing = false;
                if (hitRelease(e.getX(), e.getY())) sink.escape();
                invalidate();
            } else if (action == MotionEvent.ACTION_CANCEL) {
                releasing = false;
                invalidate();
            }
            return true;
        }
        switch (action) {
            case MotionEvent.ACTION_DOWN, MotionEvent.ACTION_POINTER_DOWN -> {
                int i = e.getActionIndex();
                Finger f = new Finger();
                f.x = f.startX = e.getX(i);
                f.y = f.startY = e.getY(i);
                f.down = f.t = now;
                f.pad = f.y < buttonsTop();
                if (locked && e.getPointerCount() == 1 && hitRelease(f.x, f.y)) {
                    releasing = true;
                    Theme.tick(this);
                    invalidate();
                    return true;
                }
                fingers.put(e.getPointerId(i), f);
                used = true;
                if (!f.pad && f.x >= keyboardLeft()) {
                    f.button = KEYBOARD;
                    keyboardHeld = true;
                    Theme.tick(this);
                } else if (!f.pad) {
                    f.button = f.x < keyboardLeft() / 2f ? 0 : 2;
                    press(f.button, true);
                } else {
                    padCount++;
                    maxPad = Math.max(maxPad, padCount);
                    if (padCount == 1) {
                        gestureStart = now;
                        travel = 0;
                        moved = false;
                        tapDrag = now - lastTapUp < TAP_DRAG_MS;
                    } else if (padCount == 2) {
                        // A second finger turns a move into a scroll or pinch.
                        if (dragging) { dragging = false; press(0, false); }
                        tapDrag = false;
                        resetPair();
                    }
                }
            }
            case MotionEvent.ACTION_MOVE -> {
                if (padCount == 1) {
                    for (int i = 0; i < e.getPointerCount(); i++) {
                        Finger f = fingers.get(e.getPointerId(i));
                        if (f == null || !f.pad) continue;
                        // Historical samples keep slow, precise motion intact.
                        float px = f.x, py = f.y;
                        float nx = e.getX(i), ny = e.getY(i);
                        float dx = (nx - px) / d, dy = (ny - py) / d;
                        f.x = nx; f.y = ny;
                        travel += Math.abs(dx) + Math.abs(dy);
                        if (!moved && travel < 3) continue;
                        if (!moved) {
                            moved = true;
                            if (tapDrag && !held[0]) { dragging = true; press(0, true); }
                        }
                        // Pointer acceleration from a smoothed speed in dp per ms:
                        // slow motion is precise, a flick crosses the screen.
                        long t = e.getEventTime();
                        float instant = (float) Math.hypot(dx, dy) / Math.max(4, t - f.t);
                        f.t = t;
                        f.speed = f.speed * .6f + instant * .4f;
                        float gain = locked ? 2.2f + Math.min(3.4f, f.speed * 2.4f) : 1.1f + Math.min(2.6f, f.speed * 1.8f);
                        sink.move(dx * gain, dy * gain, locked);
                    }
                } else if (padCount >= 2) pair(e);
                for (int i = 0; i < e.getPointerCount(); i++) {
                    Finger f = fingers.get(e.getPointerId(i));
                    if (f != null && padCount != 1) { f.x = e.getX(i); f.y = e.getY(i); }
                }
                invalidate();
            }
            case MotionEvent.ACTION_UP, MotionEvent.ACTION_POINTER_UP, MotionEvent.ACTION_CANCEL -> {
                boolean cancel = action == MotionEvent.ACTION_CANCEL;
                int from = cancel ? 0 : e.getActionIndex(), to = cancel ? e.getPointerCount() : from + 1;
                for (int i = from; i < to; i++) {
                    int id = e.getPointerId(i);
                    Finger f = fingers.get(id);
                    if (f == null) continue;
                    fingers.remove(id);
                    if (f.button == KEYBOARD) {
                        keyboardHeld = false;
                        if (!cancel && e.getX(i) >= keyboardLeft() - 8 * d && e.getY(i) >= buttonsTop() - 8 * d) sink.keyboard();
                        continue;
                    }
                    if (!f.pad) { press(f.button, false); continue; }
                    padCount--;
                    if (padCount == 0) endGesture(now, cancel);
                    else if (padCount == 1) resetPair();
                }
            }
            default -> {}
        }
        invalidate();
        return true;
    }

    private void endGesture(long now, boolean cancel) {
        boolean quick = now - gestureStart < TAP_MS + (maxPad > 1 ? 80 : 0);
        if (dragging) { dragging = false; press(0, false); }
        else if (!cancel && quick && !scrolling && !pinching && travel < 6) {
            int b = maxPad >= 2 ? 2 : 0;
            press(b, true);
            press(b, false);
            lastTapUp = b == 0 ? now : -10_000;
        }
        scrolling = pinching = false;
        maxPad = 0;
    }

    private void resetPair() {
        lastSpan = -1;
    }

    private void pair(MotionEvent e) {
        float sx = 0, sy = 0;
        int n = 0;
        float[] xs = new float[2], ys = new float[2];
        for (int i = 0; i < e.getPointerCount() && n < 2; i++) {
            Finger f = fingers.get(e.getPointerId(i));
            if (f == null || !f.pad) continue;
            xs[n] = e.getX(i); ys[n] = e.getY(i);
            sx += xs[n]; sy += ys[n]; n++;
        }
        if (n < 2) return;
        float cx = sx / 2, cy = sy / 2, span = (float) Math.hypot(xs[0] - xs[1], ys[0] - ys[1]);
        if (lastSpan < 0) { lastSpan = span; lastCx = cx; lastCy = cy; return; }
        float dx = (cx - lastCx) / d, dy = (cy - lastCy) / d, ds = (span - lastSpan) / d;
        travel += Math.abs(dx) + Math.abs(dy) + Math.abs(ds);
        if (!scrolling && !pinching && travel > 8) {
            if (Math.abs(ds) > Math.hypot(dx, dy) * 1.2f) pinching = true; else scrolling = true;
        }
        if (pinching && lastSpan > 0) {
            float ratio = span / lastSpan;
            if (ratio != 1) sink.wheel(0, -(ratio - 1) * 60f, true);
        } else if (scrolling) {
            // Natural scrolling: content follows the fingers, as on a trackpad.
            sink.wheel(-dx * 2.2f, -dy * 2.2f, false);
        }
        lastSpan = span; lastCx = cx; lastCy = cy;
    }

    private void press(int button, boolean down) {
        if (button < 0 || button > 2 || held[button] == down) return;
        held[button] = down;
        if (down) Theme.tick(this);
        sink.button(button, down);
        invalidate();
    }

    void releaseAll() {
        for (int b = 0; b < held.length; b++) if (held[b]) press(b, false);
        fingers.clear();
        keyboardHeld = false;
        padCount = maxPad = 0;
        dragging = scrolling = pinching = false;
        invalidate();
    }

    @Override protected void onDraw(Canvas c) {
        float w = getWidth(), h = getHeight(), top = buttonsTop(), r = 20 * d;
        // Pad well with a fine dot grid: a surface that reads as touchable.
        fill.setColor(Theme.WELL);
        c.drawRoundRect(0, 0, w, h, r, r, fill);
        fill.setColor(Theme.LINE);
        float step = 22 * d;
        for (float y = step; y < top - step / 2; y += step)
            for (float x = step; x < w - step / 2; x += step) c.drawCircle(x, y, 1.1f * d, fill);
        // Divider and buttons: Click, Right click, then the keyboard key.
        float kb = keyboardLeft();
        fill.setColor(Theme.LINE);
        c.drawRect(12 * d, top, w - 12 * d, top + d, fill);
        c.drawRect(kb / 2 - d / 2, top + 12 * d, kb / 2 + d / 2, h - 12 * d, fill);
        c.drawRect(kb - d / 2, top + 12 * d, kb + d / 2, h - 12 * d, fill);
        if (keyboardHeld || typing) {
            fill.setColor(Theme.alpha(Theme.ACCENT, keyboardHeld ? .24f : .12f));
            c.save();
            c.clipRect(kb + d, top + d, w, h);
            c.drawRoundRect(0, 0, w, h, r, r, fill);
            c.restore();
        }
        Theme.icon(c, fill, "keys", (kb + w) / 2, (top + h) / 2, 26 * d, typing || keyboardHeld ? Theme.ACCENT : Theme.MUTED);
        fill.setStyle(Paint.Style.FILL);
        for (int b = 0; b < 2; b++) {
            int btn = b == 0 ? 0 : 2;
            float l = b == 0 ? 0 : kb / 2, rr = b == 0 ? kb / 2 : kb;
            if (held[btn]) {
                fill.setColor(Theme.alpha(Theme.ACCENT, .18f));
                c.save();
                c.clipRect(l + (b == 1 ? d : 0), top + d, rr - d, h);
                c.drawRoundRect(0, 0, w, h, r, r, fill);
                c.restore();
            }
            buttonInk.setColor(held[btn] ? Theme.ACCENT : Theme.MUTED);
            String s = b == 0 ? "Click" : "Right click";
            float tw = buttonInk.measureText(s);
            c.drawText(s, (l + rr - tw) / 2, Theme.centerBaseline(buttonInk, (top + h) / 2), buttonInk);
        }
        // Caption and hint.
        captionInk.setColor(locked ? Theme.ACCENT : Theme.GHOST);
        c.drawText(locked ? "LOOK" : "TOUCHPAD", 16 * d, 24 * d, captionInk);
        if (!used || locked) {
            String hint = locked ? "Slide to look around · Tap to click"
                : "Slide to point · Tap to click · Two fingers scroll or pinch";
            float tw = Math.min(hintInk.measureText(hint), w - 32 * d);
            Theme.line(c, hintInk, hint, (w - tw) / 2, top / 2 + 5 * d, w - 32 * d);
            if (locked) {
                fill.setStyle(Paint.Style.STROKE);
                fill.setStrokeWidth(1.6f * d);
                fill.setColor(Theme.alpha(Theme.ACCENT, .7f));
                float cx = w / 2, cy = top / 2 - 34 * d;
                c.drawCircle(cx, cy, 13 * d, fill);
                c.drawLine(cx - 20 * d, cy, cx - 7 * d, cy, fill);
                c.drawLine(cx + 7 * d, cy, cx + 20 * d, cy, fill);
                c.drawLine(cx, cy - 20 * d, cx, cy - 7 * d, fill);
                c.drawLine(cx, cy + 7 * d, cx, cy + 20 * d, fill);
                fill.setStyle(Paint.Style.FILL);
            }
        }
        if (locked) {
            layoutRelease();
            fill.setColor(releasing ? Theme.PRESSED : Theme.RAISED);
            c.drawRoundRect(release, release.height() / 2, release.height() / 2, fill);
            // A small keycap, then the verb.
            float gx = release.left + 10 * d, gw = keyInk.measureText("Esc") + 12 * d, cy = release.centerY();
            fill.setColor(releasing ? Theme.LINE_STRONG : Theme.PRESSED);
            c.drawRoundRect(gx, cy - 10 * d, gx + gw, cy + 10 * d, 5 * d, 5 * d, fill);
            c.drawText("Esc", gx + 6 * d, Theme.centerBaseline(keyInk, cy), keyInk);
            buttonInk.setColor(Theme.IVORY);
            c.drawText("Release", gx + gw + 8 * d, Theme.centerBaseline(buttonInk, release.centerY()), buttonInk);
        }
        // Contacts: a soft disc under each finger.
        for (int i = 0; i < fingers.size(); i++) {
            Finger f = fingers.valueAt(i);
            if (!f.pad) continue;
            fill.setShader(new RadialGradient(f.x, f.y, 34 * d,
                Theme.alpha(Theme.ACCENT, dragging ? .5f : .3f), Theme.alpha(Theme.ACCENT, 0), Shader.TileMode.CLAMP));
            c.drawCircle(f.x, f.y, 34 * d, fill);
            fill.setShader(null);
        }
    }
}
