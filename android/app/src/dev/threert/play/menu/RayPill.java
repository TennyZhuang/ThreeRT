package dev.threert.play.menu;

import android.animation.ValueAnimator;
import android.content.Context;
import android.graphics.*;
import android.text.TextPaint;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewConfiguration;
import android.view.animation.AnimationUtils;

/**
 * The player's ray tracing pill (docs/RAY-TRACING-SWITCH.md): a lamp, lit tungsten while the light is traced, and
 * RT On, RT Off or Raster. One tap or A toggles; a long press (or a tap while it cannot switch) explains. It sits over
 * the picture beside the menu button on a phone, and in the menu's header on handhelds.
 */
final class RayPill extends View implements Nav.Target {
    private final Menu menu;
    /** Over the game's picture: a dark translucent backing that reads on any frame. */
    private final boolean overlay;
    private final float heightDp;
    private final Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final TextPaint ink;
    private Menu.Ray state = Menu.Ray.NONE;
    private String label = "";
    private float lit;
    private ValueAnimator anim;
    private boolean pressed, held;
    private final Runnable hold;

    RayPill(Context c, Menu menu, boolean overlay) {
        super(c);
        this.menu = menu;
        this.overlay = overlay;
        hold = () -> { held = true; pressed = false; invalidate(); Theme.tick(this); menu.explain(this); };
        heightDp = overlay ? 36 : 32;
        ink = Theme.ink(c, Theme.MEDIUM, overlay ? 14 : 13.5f, Theme.IVORY);
        setVisibility(GONE);
    }

    /** Follows the menu's state: called whenever the page reports or the person switches. */
    void sync() {
        Menu.Ray next = menu.ray();
        String text = switch (next) {
            case NO_HARDWARE -> HudCorner.RASTER;
            case NONE -> "";
            default -> menu.rayShownOn() ? HudCorner.ON : HudCorner.OFF;
        };
        if (!text.equals(label) || (state == Menu.Ray.LOCKED) != (next == Menu.Ray.LOCKED)) {
            label = text;
            requestLayout();
        }
        state = next;
        setContentDescription(next == Menu.Ray.NONE ? null : "Ray tracing: " + text);
        setVisibility(next == Menu.Ray.NONE ? GONE : VISIBLE);
        float target = next == Menu.Ray.NO_HARDWARE || !menu.rayShownOn() ? 0 : 1;
        if (anim != null) anim.cancel();
        if (isAttachedToWindow() && isShown() && target != lit) {
            // The lamp eases between lit and dark.
            anim = ValueAnimator.ofFloat(lit, target).setDuration(260);
            anim.setInterpolator(Theme.EASE);
            anim.addUpdateListener(a -> { lit = (float) a.getAnimatedValue(); invalidate(); });
            anim.start();
        } else lit = target;
        invalidate();
    }

    private boolean enabled() { return state == Menu.Ray.ON || state == Menu.Ray.OFF || state == Menu.Ray.PENDING; }

    @Override public void press() { menu.toggleRayTracing(this); }
    @Override public boolean focusable() { return state != Menu.Ray.NONE; }
    @Override public float radius(Context c) { return heightDp * Theme.dp(c, 1) / 2; }

    int hudInset(int margin, boolean hybrid) {
        return HudCorner.inset(margin, Theme.dp(getContext(), 1), hybrid, ink::measureText);
    }

    @Override protected void onMeasure(int w, int h) {
        float d = Theme.dp(getContext(), 1);
        boolean mark = state == Menu.Ray.LOCKED || state == Menu.Ray.NO_HARDWARE;
        setMeasuredDimension(HudCorner.pillWidth(d, overlay, ink.measureText(label), mark), Math.round(heightDp * d));
    }

    @Override public boolean onTouchEvent(MotionEvent e) {
        switch (e.getActionMasked()) {
            case MotionEvent.ACTION_DOWN -> {
                pressed = true; held = false;
                postDelayed(hold, ViewConfiguration.getLongPressTimeout());
                invalidate();
            }
            case MotionEvent.ACTION_UP -> {
                removeCallbacks(hold);
                boolean inside = e.getX() >= 0 && e.getY() >= 0 && e.getX() <= getWidth() && e.getY() <= getHeight();
                if (pressed && inside && !held) { Theme.tick(this); press(); }
                pressed = false; invalidate();
            }
            case MotionEvent.ACTION_CANCEL -> { removeCallbacks(hold); pressed = false; invalidate(); }
            default -> {}
        }
        return true;
    }

    @Override protected void onDraw(Canvas c) {
        float d = Theme.dp(getContext(), 1), w = getWidth(), h = getHeight(), r = h / 2;
        boolean muted = !enabled();
        // Before the page's first report: the preference, dimmed.
        float alpha = state == Menu.Ray.PENDING ? .6f : 1;
        int base = overlay ? Theme.alpha(pressed ? Theme.PRESSED : Theme.BG, .78f) : pressed ? Theme.PRESSED : muted ? Theme.SURFACE : Theme.RAISED;
        fill.setStyle(Paint.Style.FILL);
        fill.setColor(base);
        c.drawRoundRect(0, 0, w, h, r, r, fill);
        if (lit > 0) {
            fill.setColor(Theme.alpha(Theme.TUNGSTEN, .12f * lit * alpha));
            c.drawRoundRect(0, 0, w, h, r, r, fill);
        }
        fill.setStyle(Paint.Style.STROKE);
        fill.setStrokeWidth(d);
        fill.setColor(lit > .5f ? Theme.alpha(Theme.TUNGSTEN, .35f * alpha) : overlay ? Theme.alpha(Theme.IVORY, .16f) : Theme.LINE);
        c.drawRoundRect(d / 2, d / 2, w - d / 2, h - d / 2, r - d / 2, r - d / 2, fill);
        fill.setStyle(Paint.Style.FILL);

        // The lamp. While switching it pulses until the page reports.
        float pad = (overlay ? 14 : 12) * d, cx = pad + 4 * d, cy = h / 2;
        float pulse = 1;
        if (state == Menu.Ray.SWITCHING) {
            float t = (AnimationUtils.currentAnimationTimeMillis() % 900) / 900f;
            pulse = .35f + .65f * (float) (0.5 + 0.5 * Math.cos(t * 2 * Math.PI));
            if (ValueAnimator.areAnimatorsEnabled()) postInvalidateOnAnimation();
        }
        int dark = muted ? Theme.GHOST : Theme.FAINT;
        if (lit > 0) {
            fill.setColor(Theme.alpha(Theme.TUNGSTEN, .28f * lit * pulse * alpha));
            c.drawCircle(cx, cy, 7.5f * d, fill);
        }
        fill.setColor(Theme.alpha(Theme.mix(dark, Theme.TUNGSTEN, lit), pulse * alpha));
        c.drawCircle(cx, cy, 4 * d, fill);

        float x = cx + 4 * d + 8 * d;
        ink.setColor(Theme.alpha(muted && state != Menu.Ray.SWITCHING && state != Menu.Ray.LOCKED ? Theme.MUTED : Theme.IVORY, alpha));
        c.drawText(label, x, Theme.centerBaseline(ink, cy), ink);
        x += ink.measureText(label) + 6 * d;
        if (state == Menu.Ray.LOCKED) Theme.icon(c, fill, "lock", x + 7 * d, cy, 14 * d, Theme.alpha(Theme.MUTED, alpha));
        else if (state == Menu.Ray.NO_HARDWARE) Theme.icon(c, fill, "info", x + 7 * d, cy, 15 * d, Theme.MUTED);
    }
}
