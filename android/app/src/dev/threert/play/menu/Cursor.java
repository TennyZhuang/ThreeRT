package dev.threert.play.menu;

import android.content.Context;
import android.graphics.*;
import android.view.View;

/**
 * The pointer the second screen's touchpad moves, drawn above the game on the
 * main display. Positions are in the game's 960 × 540 logical viewport, the
 * same space touches and HUD boxes use. It never takes input, fades after a
 * short idle and redraws only the rectangle it occupies.
 */
final class Cursor extends View {
    static final float W = 960, H = 540;
    float x = W / 2, y = H / 2;
    private boolean shown, pressed;
    private final Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG), edge = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Path arrow = new Path();
    private final Runnable fade = () -> hide(false);

    Cursor(Context c) {
        super(c);
        setFocusable(false);
        setClickable(false);
        setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
        setWillNotDraw(false);
        setAlpha(0);
        fill.setColor(Theme.IVORY);
        edge.setColor(0xff0a0b0d);
        edge.setStyle(Paint.Style.STROKE);
        edge.setStrokeJoin(Paint.Join.ROUND);
        // A classic arrow, tip at the origin, 1 unit = 1 dp.
        arrow.moveTo(0, 0);
        arrow.lineTo(0, 17);
        arrow.lineTo(4.2f, 13.2f);
        arrow.lineTo(7.4f, 20.2f);
        arrow.lineTo(10.2f, 19f);
        arrow.lineTo(7f, 12.2f);
        arrow.lineTo(12.4f, 12.2f);
        arrow.close();
    }

    @Override public boolean onTouchEvent(android.view.MotionEvent e) { return false; }

    void reset() { x = W / 2; y = H / 2; pressed = false; hide(true); }

    /** Moves by a logical delta, clamped to the viewport. */
    void move(float dx, float dy) {
        invalidateArea();
        x = Math.max(0, Math.min(W - 1, x + dx));
        y = Math.max(0, Math.min(H - 1, y + dy));
        show();
    }

    void press(boolean down) { pressed = down; invalidateArea(); show(); }

    void show() {
        removeCallbacks(fade);
        if (!shown) {
            shown = true;
            animate().cancel();
            animate().alpha(1).setDuration(90).start();
        }
        invalidateArea();
        if (!pressed) postDelayed(fade, 2600);
    }

    void hide(boolean now) {
        removeCallbacks(fade);
        if (!shown && !now) return;
        shown = false;
        animate().cancel();
        if (now) setAlpha(0);
        else animate().alpha(0).setDuration(280).start();
    }

    private float sx() { return getWidth() / W; }
    private float sy() { return getHeight() / H; }

    private void invalidateArea() {
        float px = x * sx(), py = y * sy(), r = Theme.dp(getContext(), 40);
        invalidate((int) (px - r), (int) (py - r), (int) (px + r), (int) (py + r));
    }

    @Override protected void onDraw(Canvas c) {
        float px = x * sx(), py = y * sy();
        float s = Theme.dp(getContext(), 1.25f);
        if (pressed) {
            fill.setColor(Theme.alpha(Theme.ACCENT, .35f));
            c.drawCircle(px, py, 16 * s, fill);
        }
        c.save();
        c.translate(px, py);
        c.scale(s, s);
        edge.setStrokeWidth(2.4f);
        c.drawPath(arrow, edge);
        fill.setColor(pressed ? Theme.ACCENT : Theme.IVORY);
        c.drawPath(arrow, fill);
        c.restore();
    }
}
