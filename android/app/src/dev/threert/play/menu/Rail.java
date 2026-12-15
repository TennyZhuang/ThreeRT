package dev.threert.play.menu;

import android.animation.ValueAnimator;
import android.content.Context;
import android.graphics.*;
import android.text.TextPaint;
import android.view.MotionEvent;
import android.view.View;
import java.util.ArrayList;
import java.util.List;
import java.util.function.IntConsumer;

/**
 * The menu's navigation rail: the ThreeRT mark, then one item per page with a
 * line icon and a label, as Android's navigation rail. Pages come and go with
 * the session (Keys appears once keys are found), so the rail scales to the
 * tools added later without a redesign.
 *
 * Keys: up and down switch pages immediately; A or right moves into the page.
 */
final class Rail extends View implements Nav.Target {
    record Item(String id, String icon, String label) {}

    final List<Item> items = new ArrayList<>();
    final List<Integer> badges = new ArrayList<>();
    int selected;
    IntConsumer onSelect;
    Runnable onPress;
    private float pill; // animated selection, in items
    private int pressed = -1;
    private boolean keyed;
    private ValueAnimator slide;
    private final Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final TextPaint ink;
    private final float d;

    Rail(Context c) {
        super(c);
        d = Theme.dp(c, 1);
        ink = Theme.ink(c, Theme.MEDIUM, 11.5f, Theme.FAINT);
    }

    void set(List<Item> next, int select) {
        items.clear();
        items.addAll(next);
        badges.clear();
        for (int i = 0; i < next.size(); i++) badges.add(0);
        selected = Math.max(0, Math.min(select, next.size() - 1));
        pill = selected;
        invalidate();
    }

    int indexOf(String id) {
        for (int i = 0; i < items.size(); i++) if (items.get(i).id().equals(id)) return i;
        return -1;
    }

    String selectedId() { return items.isEmpty() ? "" : items.get(selected).id(); }

    void badge(String id, int color) {
        int i = indexOf(id);
        if (i < 0 || badges.get(i) == color) return;
        badges.set(i, color);
        invalidate();
    }

    void select(int i, boolean animate) {
        if (i < 0 || i >= items.size()) return;
        selected = i;
        if (slide != null) slide.cancel();
        if (!animate || !ValueAnimator.areAnimatorsEnabled()) { pill = i; invalidate(); return; }
        slide = ValueAnimator.ofFloat(pill, i);
        slide.setDuration(220);
        slide.setInterpolator(Theme.EMPHASIZED);
        slide.addUpdateListener(a -> { pill = (float) a.getAnimatedValue(); invalidate(); });
        slide.start();
    }

    private void choose(int i) {
        if (i == selected) return;
        Theme.tick(this);
        select(i, true);
        if (onSelect != null) onSelect.accept(i);
    }

    private float top() { return 72 * d; }
    private float itemH() { return 64 * d; }

    @Override protected void onMeasure(int w, int h) {
        setMeasuredDimension(Theme.px(getContext(), 80), MeasureSpec.getSize(h));
    }

    private int itemAt(float y) {
        int i = (int) Math.floor((y - top()) / itemH());
        return y >= top() && i < items.size() ? i : -1;
    }

    @Override public boolean onTouchEvent(MotionEvent e) {
        int i = itemAt(e.getY());
        switch (e.getActionMasked()) {
            case MotionEvent.ACTION_DOWN -> { pressed = i; invalidate(); }
            case MotionEvent.ACTION_UP -> {
                if (pressed >= 0 && pressed == i) choose(i);
                pressed = -1;
                invalidate();
            }
            case MotionEvent.ACTION_CANCEL -> { pressed = -1; invalidate(); }
            default -> {}
        }
        return true;
    }

    // ---- Keys -----------------------------------------------------------------

    @Override public void press() { if (onPress != null) onPress.run(); }

    @Override public boolean step(int dx, int dy) {
        if (dx != 0 || dy == 0) return false;
        int next = selected + dy;
        if (next < 0 || next >= items.size()) return false;
        choose(next);
        return true;
    }

    @Override public void part(RectF out) {
        float y = top() + selected * itemH();
        out.set(8 * d, y, getWidth() - 8 * d, y + itemH() - 4 * d);
    }

    @Override public float radius(Context c) { return 16 * d; }
    @Override public void focused(boolean on) { keyed = on; invalidate(); }

    // ---- Drawing -----------------------------------------------------------------

    @Override protected void onDraw(Canvas c) {
        float w = getWidth(), cx = w / 2;
        Theme.mark(c, fill, cx - 17 * d, 18 * d, 34 * d);
        fill.setColor(Theme.LINE);
        c.drawRect(w - d, 0, w, getHeight(), fill);
        c.drawRect(22 * d, 62 * d, w - 22 * d, 63 * d, fill);
        // The selection pill glides between items, as Material's indicator does.
        float py = top() + pill * itemH() + 6 * d;
        fill.setColor(Theme.alpha(Theme.ACCENT, .18f));
        c.drawRoundRect(cx - 28 * d, py, cx + 28 * d, py + 32 * d, 16 * d, 16 * d, fill);
        for (int i = 0; i < items.size(); i++) {
            Item it = items.get(i);
            float y = top() + i * itemH();
            float near = Math.max(0, 1 - Math.abs(pill - i));
            if (pressed == i && i != selected) {
                fill.setColor(Theme.RAISED);
                c.drawRoundRect(cx - 28 * d, y + 6 * d, cx + 28 * d, y + 38 * d, 16 * d, 16 * d, fill);
            }
            Theme.icon(c, fill, it.icon(), cx, y + 22 * d, 22 * d, Theme.mix(Theme.MUTED, Theme.ACCENT, near));
            int badge = badges.get(i);
            if (badge != 0) {
                fill.setColor(badge);
                c.drawCircle(cx + 15 * d, y + 11 * d, 4 * d, fill);
            }
            ink.setColor(Theme.mix(Theme.FAINT, Theme.IVORY, near));
            ink.setTypeface(near > .5f ? Theme.BOLD : Theme.MEDIUM);
            float tw = Math.min(ink.measureText(it.label()), w - 8 * d);
            Theme.line(c, ink, it.label(), cx - tw / 2, y + 54 * d, w - 8 * d);
        }
    }
}
