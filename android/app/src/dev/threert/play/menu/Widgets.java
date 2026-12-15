package dev.threert.play.menu;

import android.animation.ValueAnimator;
import android.content.Context;
import android.graphics.*;
import android.text.TextPaint;
import android.view.MotionEvent;
import android.view.View;
import android.view.animation.AnimationUtils;
import android.util.TypedValue;
import android.widget.ScrollView;
import android.widget.TextView;
import java.util.function.IntConsumer;

/** Small native controls shared by the menu's pages. All drawn, all in dp, and all reachable by keys. */
final class Widgets {
    private Widgets() {}

    static void spinner(Canvas c, Paint p, float cx, float cy, float r, float stroke, View owner) {
        p.setStyle(Paint.Style.STROKE);
        p.setStrokeWidth(stroke);
        p.setStrokeCap(Paint.Cap.ROUND);
        p.setColor(Theme.LINE_STRONG);
        c.drawCircle(cx, cy, r, p);
        p.setColor(Theme.ACCENT);
        float start = (AnimationUtils.currentAnimationTimeMillis() % 1100) * 360f / 1100;
        c.drawArc(cx - r, cy - r, cx + r, cy + r, start, 100, false, p);
        p.setStyle(Paint.Style.FILL);
        if (ValueAnimator.areAnimatorsEnabled()) owner.postInvalidateOnAnimation();
    }

    /** A rounded button: filled accent for the primary action, tone otherwise. */
    static final class Pill extends View implements Nav.Target {
        String label, glyph;
        boolean armed; // a two-step action waiting for its second press
        boolean primary, enabled = true;
        Runnable onClick;
        private boolean pressed;
        private final Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final TextPaint ink, glyphInk;
        private final float height;

        Pill(Context c, String label, String glyph, boolean primary, float heightDp, Runnable click) {
            super(c);
            this.label = label;
            this.glyph = glyph;
            this.primary = primary;
            this.onClick = click;
            height = heightDp;
            ink = Theme.ink(c, primary ? Theme.BOLD : Theme.MEDIUM, primary ? 17 : 15, Theme.IVORY);
            glyphInk = Theme.ink(c, Theme.BOLD, 12.5f, Theme.IVORY);
            setContentDescription(label);
        }

        void set(String label, boolean enabled) {
            // A new label can need a new width: "Library" grows into "Leave game?".
            if (!label.equals(this.label)) requestLayout();
            this.label = label;
            this.enabled = enabled;
            setContentDescription(label);
            invalidate();
        }

        @Override public void press() { if (enabled && onClick != null) { Theme.tick(this); onClick.run(); } }
        @Override public boolean focusable() { return enabled; }
        @Override public float radius(Context c) { return height * Theme.dp(c, 1) / 2; }

        @Override protected void onMeasure(int w, int h) {
            float d = Theme.dp(getContext(), 1);
            int want = (int) (ink.measureText(label) + (glyph != null ? 64 : 40) * d);
            int width = MeasureSpec.getMode(w) == MeasureSpec.EXACTLY ? MeasureSpec.getSize(w) : want;
            setMeasuredDimension(width, Math.round(height * d));
        }

        @Override public boolean onTouchEvent(MotionEvent e) {
            if (!enabled) return true;
            switch (e.getActionMasked()) {
                case MotionEvent.ACTION_DOWN -> { pressed = true; invalidate(); }
                case MotionEvent.ACTION_UP -> {
                    boolean inside = e.getX() >= 0 && e.getY() >= 0 && e.getX() <= getWidth() && e.getY() <= getHeight();
                    if (pressed && inside && onClick != null) { Theme.tick(this); onClick.run(); }
                    pressed = false; invalidate();
                }
                case MotionEvent.ACTION_CANCEL -> { pressed = false; invalidate(); }
                default -> {}
            }
            return true;
        }

        @Override protected void onDraw(Canvas c) {
            float d = Theme.dp(getContext(), 1), w = getWidth(), h = getHeight(), r = h / 2;
            int bg = primary || armed ? (pressed ? Theme.mix(Theme.ACCENT, 0xff000000, .18f) : Theme.ACCENT)
                : pressed ? Theme.PRESSED : Theme.RAISED;
            if (!enabled) bg = Theme.SURFACE;
            fill.setColor(bg);
            float inset = pressed ? d : 0;
            c.drawRoundRect(inset, inset, w - inset, h - inset, r, r, fill);
            int fg = !enabled ? Theme.GHOST : primary || armed ? Theme.ACCENT_INK : Theme.IVORY;
            ink.setColor(fg);
            float tw = ink.measureText(label);
            float gw = glyph != null ? 26 * d : 0;
            float x = (w - tw - gw) / 2;
            if (glyph != null) {
                fill.setColor(primary ? Theme.alpha(Theme.ACCENT_INK, .9f) : Theme.PRESSED);
                c.drawCircle(x + 10 * d, h / 2, 10 * d, fill);
                glyphInk.setColor(primary ? Theme.ACCENT : Theme.IVORY);
                glyphInk.setTextAlign(Paint.Align.CENTER);
                c.drawText(glyph, x + 10 * d, Theme.centerBaseline(glyphInk, h / 2), glyphInk);
                x += gw;
            }
            Theme.line(c, ink, label, x, Theme.centerBaseline(ink, h / 2), w - x - 12 * d);
        }
    }

    /** An on/off switch in the Material shape: a track with a thumb that grows when on. */
    static final class Toggle extends View implements Nav.Target {
        boolean on, enabled = true;
        /** False when a composite owner (a source card) moves the ring onto it instead. */
        boolean navigable = true;
        /** Called with the new state after a tap or A. */
        java.util.function.Consumer<Boolean> onChange;
        private float t; // 0 off … 1 on, animated
        private boolean pressed;
        private ValueAnimator anim;
        private final Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);

        Toggle(Context c, String description) {
            super(c);
            setContentDescription(description);
        }

        /** Sets the state without calling onChange. */
        void set(boolean value, boolean enabled, boolean animate) {
            this.enabled = enabled;
            if (value != on) {
                on = value;
                if (anim != null) anim.cancel();
                if (animate && isAttachedToWindow()) {
                    anim = ValueAnimator.ofFloat(t, on ? 1 : 0).setDuration(180);
                    anim.setInterpolator(Theme.EASE);
                    anim.addUpdateListener(a -> { t = (float) a.getAnimatedValue(); invalidate(); });
                    anim.start();
                } else t = on ? 1 : 0;
            }
            invalidate();
        }

        private void flip() {
            if (!enabled) return;
            Theme.tick(this);
            set(!on, true, true);
            if (onChange != null) onChange.accept(on);
        }

        @Override public void press() { flip(); }
        @Override public boolean focusable() { return enabled && navigable; }
        @Override public float radius(Context c) { return Theme.dp(c, 16); }
        @Override public void part(RectF out) { track(out); }

        void track(RectF out) {
            float d = Theme.dp(getContext(), 1), w = 52 * d, h = 32 * d;
            float x = (getWidth() - w) / 2, y = (getHeight() - h) / 2;
            out.set(x, y, x + w, y + h);
        }

        @Override protected void onMeasure(int w, int h) {
            setMeasuredDimension(Theme.px(getContext(), 64), Theme.px(getContext(), 48));
        }

        @Override public boolean onTouchEvent(MotionEvent e) {
            switch (e.getActionMasked()) {
                case MotionEvent.ACTION_DOWN -> { pressed = enabled; invalidate(); }
                case MotionEvent.ACTION_UP -> {
                    boolean inside = e.getX() >= 0 && e.getY() >= 0 && e.getX() <= getWidth() && e.getY() <= getHeight();
                    if (pressed && inside) flip();
                    pressed = false; invalidate();
                }
                case MotionEvent.ACTION_CANCEL -> { pressed = false; invalidate(); }
                default -> {}
            }
            return true;
        }

        private final RectF r = new RectF();

        @Override protected void onDraw(Canvas c) {
            float d = Theme.dp(getContext(), 1);
            track(r);
            float rad = r.height() / 2;
            int onTrack = enabled ? Theme.ACCENT : Theme.alpha(Theme.ACCENT, .4f);
            fill.setStyle(Paint.Style.FILL);
            fill.setColor(Theme.mix(enabled ? Theme.RAISED : Theme.SURFACE, onTrack, t));
            c.drawRoundRect(r, rad, rad, fill);
            if (t < 1) {
                fill.setStyle(Paint.Style.STROKE);
                fill.setStrokeWidth(2 * d);
                fill.setColor(Theme.alpha(enabled ? Theme.FAINT : Theme.GHOST, 1 - t));
                c.drawRoundRect(r.left + d, r.top + d, r.right - d, r.bottom - d, rad - d, rad - d, fill);
                fill.setStyle(Paint.Style.FILL);
            }
            // The thumb travels and grows from 16 dp off to 24 dp on (28 dp while pressed).
            float size = pressed ? 28 * d : (16 + 8 * t) * d;
            float cx = r.left + rad + (r.width() - 2 * rad) * t, cy = r.centerY();
            fill.setColor(t > .5f ? (enabled ? Theme.ACCENT_INK : Theme.alpha(Theme.ACCENT_INK, .6f)) : enabled ? Theme.MUTED : Theme.GHOST);
            c.drawCircle(cx, cy, size / 2, fill);
        }
    }

    /** One choice out of a few, like Android's segmented button. */
    static final class Segmented extends View implements Nav.Target {
        final String[] labels;
        int selected;
        IntConsumer onSelect;
        private final Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final TextPaint ink;

        Segmented(Context c, String... labels) {
            super(c);
            this.labels = labels;
            ink = Theme.ink(c, Theme.MEDIUM, 13.5f, Theme.MUTED);
        }

        @Override protected void onMeasure(int w, int h) {
            setMeasuredDimension(MeasureSpec.getSize(w), Theme.px(getContext(), 40));
        }

        void select(int i) { if (i != selected) { selected = i; invalidate(); } }

        // Keys: left and right change the choice, as a console settings row does.
        @Override public void press() {}
        @Override public boolean step(int dx, int dy) {
            int next = selected + dx;
            if (dy != 0 || dx == 0 || next < 0 || next >= labels.length) return false;
            Theme.tick(this);
            selected = next;
            invalidate();
            if (onSelect != null) onSelect.accept(next);
            return true;
        }
        @Override public float radius(Context c) { return getHeight() / 2f; }

        @Override public boolean onTouchEvent(MotionEvent e) {
            if (e.getActionMasked() == MotionEvent.ACTION_UP) {
                int i = (int) (e.getX() / (getWidth() / (float) labels.length));
                if (i >= 0 && i < labels.length && i != selected) {
                    Theme.tick(this);
                    selected = i;
                    invalidate();
                    if (onSelect != null) onSelect.accept(i);
                }
            }
            return true;
        }

        @Override protected void onDraw(Canvas c) {
            float d = Theme.dp(getContext(), 1), w = getWidth(), h = getHeight(), cw = w / labels.length;
            fill.setStyle(Paint.Style.STROKE);
            fill.setStrokeWidth(d);
            fill.setColor(Theme.LINE_STRONG);
            c.drawRoundRect(d / 2, d / 2, w - d / 2, h - d / 2, h / 2, h / 2, fill);
            fill.setStyle(Paint.Style.FILL);
            for (int i = 1; i < labels.length; i++) {
                if (i == selected || i == selected + 1) continue;
                c.drawRect(i * cw - d / 2, 8 * d, i * cw + d / 2, h - 8 * d, fill);
            }
            float x = selected * cw;
            fill.setColor(Theme.alpha(Theme.ACCENT, .16f));
            c.drawRoundRect(x + 3 * d, 3 * d, x + cw - 3 * d, h - 3 * d, h / 2 - 3 * d, h / 2 - 3 * d, fill);
            for (int i = 0; i < labels.length; i++) {
                ink.setColor(i == selected ? Theme.ACCENT : Theme.MUTED);
                ink.setTypeface(i == selected ? Theme.BOLD : Theme.MEDIUM);
                float tw = ink.measureText(labels[i]);
                c.drawText(labels[i], i * cw + (cw - tw) / 2, Theme.centerBaseline(ink, h / 2), ink);
            }
        }
    }

    /** ‹ value › with two halves to step down and up. */
    static final class Stepper extends View implements Nav.Target {
        String value = "";
        IntConsumer onStep;
        private int pressed;
        private final Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final TextPaint ink, arrow;

        Stepper(Context c) {
            super(c);
            ink = Theme.ink(c, Theme.BOLD, 15, Theme.IVORY);
            arrow = Theme.ink(c, Theme.MEDIUM, 20, Theme.MUTED);
        }

        @Override protected void onMeasure(int w, int h) {
            setMeasuredDimension(MeasureSpec.getSize(w), Theme.px(getContext(), 40));
        }

        void set(String v) { value = v; invalidate(); }

        @Override public void press() { if (onStep != null) { Theme.tick(this); onStep.accept(1); } }
        @Override public boolean step(int dx, int dy) {
            if (dx == 0 || dy != 0 || onStep == null) return false;
            Theme.tick(this);
            onStep.accept(dx);
            return true;
        }
        @Override public float radius(Context c) { return getHeight() / 2f; }

        @Override public boolean onTouchEvent(MotionEvent e) {
            int side = e.getX() < getWidth() / 2f ? -1 : 1;
            switch (e.getActionMasked()) {
                case MotionEvent.ACTION_DOWN -> { pressed = side; invalidate(); }
                case MotionEvent.ACTION_UP -> {
                    if (pressed == side && onStep != null) { Theme.tick(this); onStep.accept(side); }
                    pressed = 0; invalidate();
                }
                case MotionEvent.ACTION_CANCEL -> { pressed = 0; invalidate(); }
                default -> {}
            }
            return true;
        }

        @Override protected void onDraw(Canvas c) {
            float d = Theme.dp(getContext(), 1), w = getWidth(), h = getHeight();
            fill.setColor(Theme.RAISED);
            c.drawRoundRect(0, 0, w, h, h / 2, h / 2, fill);
            if (pressed != 0) {
                fill.setColor(Theme.PRESSED);
                c.save();
                c.clipRect(pressed < 0 ? 0 : w / 2, 0, pressed < 0 ? w / 2 : w, h);
                c.drawRoundRect(0, 0, w, h, h / 2, h / 2, fill);
                c.restore();
            }
            float base = Theme.centerBaseline(arrow, h / 2);
            c.drawText("‹", 16 * d, base, arrow);
            c.drawText("›", w - 16 * d - arrow.measureText("›"), base, arrow);
            float tw = ink.measureText(value);
            c.drawText(value, (w - tw) / 2, Theme.centerBaseline(ink, h / 2), ink);
        }
    }

    /** A section caption in small caps. */
    static final class Caption extends View {
        String text;
        private final TextPaint ink;
        Caption(Context c, String text) {
            super(c);
            this.text = text;
            ink = Theme.ink(c, Theme.BOLD, 11.5f, Theme.FAINT);
            ink.setLetterSpacing(.08f);
        }
        @Override protected void onMeasure(int w, int h) {
            setMeasuredDimension(MeasureSpec.getSize(w), Theme.px(getContext(), 30));
        }
        @Override protected void onDraw(Canvas c) {
            float d = Theme.dp(getContext(), 1);
            Theme.line(c, ink, text.toUpperCase(java.util.Locale.ROOT), 2 * d, getHeight() - 10 * d, getWidth());
        }
    }

    /** The page title: heading, a quieter line under it and a spinner while busy. */
    static final class Title extends View {
        String title = "", subtitle = "";
        boolean busy;
        private final Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final TextPaint titleInk, subInk;

        Title(Context c) {
            super(c);
            titleInk = Theme.ink(c, Theme.MEDIUM, 17, Theme.IVORY);
            subInk = Theme.ink(c, Theme.REGULAR, 12.5f, Theme.FAINT);
        }

        void set(String title, String subtitle) {
            this.title = title == null ? "" : title;
            this.subtitle = subtitle == null ? "" : subtitle;
            invalidate();
        }

        @Override protected void onDraw(Canvas c) {
            float d = Theme.dp(getContext(), 1), w = getWidth(), cy = getHeight() / 2f, left = 0;
            if (busy) {
                spinner(c, fill, 9 * d, cy, 7 * d, 2.2f * d, this);
                left = 26 * d;
            }
            Theme.line(c, titleInk, title, left, cy - 2 * d, w - left);
            Theme.line(c, subInk, subtitle, left, cy + 16 * d, w - left);
        }
    }

    /** Live status chips: frame rate, render height, the clock, the battery. */
    static final class Chips extends View {
        String[] labels = new String[0];
        int[] dots = new int[0];
        private final Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final TextPaint ink;

        Chips(Context c) {
            super(c);
            ink = Theme.ink(c, Theme.MEDIUM, 13, Theme.IVORY);
        }

        void set(String[] labels, int[] dots) {
            this.labels = labels;
            this.dots = dots;
            requestLayout();
            invalidate();
        }

        private float chip(int i) {
            String s = labels[i];
            if (s == null || s.isEmpty()) return 0;
            float d = Theme.dp(getContext(), 1);
            return ink.measureText(s) + ((i < dots.length && dots[i] != 0) ? 34 : 24) * d;
        }

        @Override protected void onMeasure(int w, int h) {
            float d = Theme.dp(getContext(), 1), sum = 0;
            for (int i = 0; i < labels.length; i++) { float cw = chip(i); if (cw > 0) sum += cw + 6 * d; }
            setMeasuredDimension(Math.round(sum), Theme.px(getContext(), 30));
        }

        @Override protected void onDraw(Canvas c) {
            float d = Theme.dp(getContext(), 1), x = 0, h = getHeight(), cy = h / 2;
            for (int i = 0; i < labels.length; i++) {
                float cw = chip(i);
                if (cw == 0) continue;
                fill.setColor(Theme.SURFACE);
                c.drawRoundRect(x, 0, x + cw, h, h / 2, h / 2, fill);
                float tx = x + 12 * d;
                int dot = i < dots.length ? dots[i] : 0;
                if (dot != 0) {
                    fill.setColor(dot);
                    c.drawCircle(tx + 3 * d, cy, 4 * d, fill);
                    tx += 12 * d;
                }
                c.drawText(labels[i], tx, Theme.centerBaseline(ink, cy), ink);
                x += cw + 6 * d;
            }
        }
    }

    /** A round tonal button with a line icon: pause, restart, close. */
    static final class IconButton extends View implements Nav.Target {
        String icon;
        Runnable onClick;
        private boolean pressed;
        private final Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);

        IconButton(Context c, String icon, String description, Runnable click) {
            super(c);
            this.icon = icon;
            onClick = click;
            setContentDescription(description);
        }

        void set(String icon, String description) {
            this.icon = icon;
            setContentDescription(description);
            invalidate();
        }

        @Override public void press() { if (onClick != null) { Theme.tick(this); onClick.run(); } }
        @Override public float radius(Context c) { return getHeight() / 2f; }

        @Override protected void onMeasure(int w, int h) {
            int s = Theme.px(getContext(), 40);
            setMeasuredDimension(s, s);
        }

        @Override public boolean onTouchEvent(MotionEvent e) {
            switch (e.getActionMasked()) {
                case MotionEvent.ACTION_DOWN -> { pressed = true; invalidate(); }
                case MotionEvent.ACTION_UP -> {
                    boolean inside = e.getX() >= 0 && e.getY() >= 0 && e.getX() <= getWidth() && e.getY() <= getHeight();
                    if (pressed && inside) press();
                    pressed = false; invalidate();
                }
                case MotionEvent.ACTION_CANCEL -> { pressed = false; invalidate(); }
                default -> {}
            }
            return true;
        }

        @Override protected void onDraw(Canvas c) {
            float w = getWidth(), h = getHeight();
            fill.setColor(pressed ? Theme.PRESSED : Theme.RAISED);
            c.drawCircle(w / 2, h / 2, Math.min(w, h) / 2, fill);
            Theme.icon(c, fill, icon, w / 2, h / 2, h * .5f, Theme.IVORY);
        }
    }

    /** A scrolling page that keys can scroll: up and down move a third of a page, then focus moves on. */
    static class ScrollPane extends ScrollView implements Nav.Target {
        ScrollPane(Context c) {
            super(c);
            setVerticalScrollBarEnabled(false);
            setOverScrollMode(OVER_SCROLL_IF_CONTENT_SCROLLS);
            setClipToPadding(false);
        }

        @Override public void press() {}
        @Override public boolean focusable() { return canScrollVertically(1) || canScrollVertically(-1); }
        @Override public boolean step(int dx, int dy) {
            if (dy == 0 || !canScrollVertically(dy)) return false;
            smoothScrollBy(0, Math.round(dy * getHeight() * .34f));
            return true;
        }
        @Override public void part(RectF out) { out.set(0, 0, getWidth(), getHeight()); }
    }

    static TextView text(Context c, String s, float sp, android.graphics.Typeface face, int color) {
        TextView t = new TextView(c);
        t.setText(s);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        t.setTypeface(face);
        t.setTextColor(color);
        t.setIncludeFontPadding(false);
        t.setLineSpacing(Theme.dp(c, 3), 1);
        return t;
    }
}
