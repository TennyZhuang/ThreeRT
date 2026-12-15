package dev.threert.play.menu;

import android.animation.ValueAnimator;
import android.content.Context;
import android.graphics.*;
import android.view.View;
import android.view.ViewGroup;
import android.view.ViewParent;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Supplier;

/**
 * Key and controller navigation for the menu. Touch stays the main way in;
 * this adds a focus ring that the D-pad, arrows or stick move between
 * {@link Target}s by geometry, A or Enter presses, and composite controls
 * (the rail, the feed, segmented buttons) move inside themselves first.
 *
 * It does not use Android's view focus: the second screen's window is never
 * focusable (the game keeps the controller), and touch mode would swallow
 * the first tap. The menu routes keys here itself.
 */
final class Nav {
    /** A view that takes part in key navigation. */
    interface Target {
        /** A, Enter or Space. */
        void press();
        /** Move inside the target, e.g. between segments. False lets focus leave. */
        default boolean step(int dx, int dy) { return false; }
        /** Focus arrives travelling (dx, dy) from `from`, in this view's coordinates (null: no origin). */
        default void enter(int dx, int dy, RectF from) {}
        /** The focused part, in this view's coordinates. */
        default void part(RectF out) { View v = (View) this; out.set(0, 0, v.getWidth(), v.getHeight()); }
        default float radius(Context c) { return Theme.dp(c, 14); }
        default boolean focusable() { return true; }
        /** Focus arrived or left: redraw a highlighted part. */
        default void focused(boolean on) {}
    }

    private final ViewGroup root;
    final Ring ring;
    Target current;
    boolean active;
    /** Where focus goes when there is none: the rail's selected page. */
    Supplier<Target> fallback = () -> null;
    private final RectF a = new RectF(), b = new RectF();

    Nav(ViewGroup root) {
        this.root = root;
        ring = new Ring(root.getContext());
        root.addView(ring, new ViewGroup.LayoutParams(-1, -1));
        root.getViewTreeObserver().addOnScrollChangedListener(() -> ring.follow(false));
        root.getViewTreeObserver().addOnGlobalLayoutListener(() -> ring.follow(false));
    }

    void activate(boolean on) {
        if (active == on) return;
        active = on;
        if (on && !usable(current)) focus(fallback.get(), 0, 0, null);
        ring.show(on);
    }

    void move(int dx, int dy) {
        if (!active) return;
        if (!usable(current)) { focus(fallback.get(), dx, dy, null); return; }
        if (current.step(dx, dy)) { reveal(current); ring.follow(true); return; }
        rect(current, true, a);
        Target best = null;
        float score = Float.MAX_VALUE;
        for (Target t : targets()) {
            if (t == current) continue;
            rect(t, false, b);
            float s = score(a, b, dx, dy);
            if (s < score) { score = s; best = t; }
        }
        if (best != null) focus(best, dx, dy, a);
    }

    void press() {
        if (active && usable(current)) current.press();
    }

    /** Moves focus to a target, e.g. after a page change. */
    void focus(Target t, int dx, int dy, RectF fromRoot) {
        if (current != null && current != t) current.focused(false);
        current = t;
        if (t == null) { ring.invalidate(); return; }
        RectF from = null;
        if (fromRoot != null) {
            float[] o = origin((View) t);
            from = new RectF(fromRoot);
            from.offset(-o[0], -o[1]);
        }
        t.enter(dx, dy, from);
        t.focused(true);
        reveal(t);
        ring.follow(true);
    }

    /** Drops focus from targets that left the screen (a page change). */
    void validate() {
        if (current != null && !usable(current)) {
            current.focused(false);
            current = null;
            if (active) focus(fallback.get(), 0, 0, null);
        }
        ring.follow(false);
    }

    private static boolean usable(Target t) {
        if (t == null) return false;
        View v = (View) t;
        return v.isAttachedToWindow() && v.isShown() && v.isEnabled() && t.focusable();
    }

    private void reveal(Target t) {
        View v = (View) t;
        t.part(a);
        Rect r = new Rect(Math.round(a.left), Math.round(a.top), Math.round(a.right), Math.round(a.bottom));
        r.inset(0, -Theme.px(v.getContext(), 12));
        v.requestRectangleOnScreen(r, false);
    }

    private List<Target> targets() {
        List<Target> out = new ArrayList<>();
        collect(root, out);
        return out;
    }

    private void collect(View v, List<Target> out) {
        if (v.getVisibility() != View.VISIBLE || v == ring) return;
        if (v instanceof Target t && usable(t)) out.add(t);
        if (v instanceof ViewGroup g) for (int i = 0; i < g.getChildCount(); i++) collect(g.getChildAt(i), out);
    }

    /** A view's top-left corner in the root's coordinates, after scrolling and translation. */
    private float[] origin(View v) {
        float x = 0, y = 0;
        View c = v;
        while (c != null && c != root) {
            x += c.getLeft() + c.getTranslationX();
            y += c.getTop() + c.getTranslationY();
            ViewParent p = c.getParent();
            if (!(p instanceof View pv)) break;
            x -= pv.getScrollX();
            y -= pv.getScrollY();
            c = pv;
        }
        return new float[]{x, y};
    }

    private void rect(Target t, boolean part, RectF out) {
        View v = (View) t;
        if (part) t.part(out); else out.set(0, 0, v.getWidth(), v.getHeight());
        float[] o = origin(v);
        out.offset(o[0], o[1]);
    }

    /** Lower is better. Candidates must lie in the direction of travel; overlap on the cross axis wins. */
    static float score(RectF from, RectF to, int dx, int dy) {
        float major, minor, centre;
        if (dx != 0) {
            boolean ahead = dx > 0 ? to.centerX() > from.centerX() + 1 && to.right > from.right
                : to.centerX() < from.centerX() - 1 && to.left < from.left;
            if (!ahead) return Float.MAX_VALUE;
            major = Math.max(0, dx > 0 ? to.left - from.right : from.left - to.right);
            minor = gap(from.top, from.bottom, to.top, to.bottom);
            centre = Math.abs(to.centerY() - from.centerY());
        } else {
            boolean ahead = dy > 0 ? to.centerY() > from.centerY() + 1 && to.bottom > from.bottom
                : to.centerY() < from.centerY() - 1 && to.top < from.top;
            if (!ahead) return Float.MAX_VALUE;
            major = Math.max(0, dy > 0 ? to.top - from.bottom : from.top - to.bottom);
            minor = gap(from.left, from.right, to.left, to.right);
            centre = Math.abs(to.centerX() - from.centerX());
        }
        return major + minor * 4 + centre * .1f;
    }

    private static float gap(float a0, float a1, float b0, float b1) {
        return b1 < a0 ? a0 - b1 : b0 > a1 ? b0 - a1 : 0;
    }

    /** The focus ring: an accent outline that glides between targets. Never takes touches. */
    final class Ring extends View {
        private final Paint stroke = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final RectF shown = new RectF(), want = new RectF();
        private float radius, opacity;
        private ValueAnimator glide, fade;
        private final RectF from = new RectF();

        Ring(Context c) {
            super(c);
            stroke.setStyle(Paint.Style.STROKE);
            setWillNotDraw(false);
        }

        void show(boolean on) {
            if (fade != null) fade.cancel();
            fade = ValueAnimator.ofFloat(opacity, on ? 1 : 0);
            fade.setDuration(on ? 120 : 160);
            fade.addUpdateListener(v -> { opacity = (float) v.getAnimatedValue(); invalidate(); });
            fade.start();
            follow(false);
        }

        /** Re-aims at the current target, gliding there or jumping (scrolls, layout). */
        void follow(boolean animate) {
            if (current == null || !usable(current)) { invalidate(); return; }
            rect(current, true, want);
            float pad = Theme.dp(getContext(), 3);
            want.inset(-pad, -pad);
            radius = current.radius(getContext()) + pad;
            if (glide != null && glide.isRunning()) {
                if (!animate) return; // the running glide reads `want` each frame
                glide.cancel();
            }
            if (!animate || shown.isEmpty() || opacity == 0 || !ValueAnimator.areAnimatorsEnabled()) {
                shown.set(want);
                invalidate();
                return;
            }
            from.set(shown);
            glide = ValueAnimator.ofFloat(0, 1);
            glide.setDuration(150);
            glide.setInterpolator(Theme.EMPHASIZED);
            glide.addUpdateListener(v -> {
                float t = (float) v.getAnimatedValue();
                shown.set(from.left + (want.left - from.left) * t, from.top + (want.top - from.top) * t,
                    from.right + (want.right - from.right) * t, from.bottom + (want.bottom - from.bottom) * t);
                invalidate();
            });
            glide.start();
        }

        @Override protected void onDraw(Canvas c) {
            if (opacity <= 0 || current == null || shown.isEmpty()) return;
            float d = Theme.dp(getContext(), 1);
            stroke.setStrokeWidth(7 * d);
            stroke.setColor(Theme.alpha(Theme.ACCENT, .16f * opacity));
            c.drawRoundRect(shown, radius, radius, stroke);
            stroke.setStrokeWidth(2.4f * d);
            stroke.setColor(Theme.alpha(Theme.ACCENT, opacity));
            c.drawRoundRect(shown, radius, radius, stroke);
        }
    }
}
