package dev.threert.play.menu;

import android.content.Context;
import android.graphics.*;
import android.text.TextPaint;
import android.view.MotionEvent;
import android.view.VelocityTracker;
import android.view.View;
import android.view.ViewConfiguration;
import android.widget.EdgeEffect;
import android.widget.OverScroller;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONObject;

/**
 * The library feed: titles grouped under their source, in one vertical list
 * that flings like any Android list. Featured titles lead the full list under
 * their own heading. Only visible rows are drawn, so a source can list
 * thousands of titles; the current section's heading stays pinned.
 *
 * Tap a title to select it on the main screen, tap it again to play. Keys:
 * up and down select, A plays. In the library on a dual-screen handheld the
 * main screen's D-pad drives it too (Menu.libraryStep).
 */
final class Feed extends View implements Nav.Target {
    interface Listener {
        void select(int game);
        void play(int game);
    }

    private static final int HEADER = 0, ROW = 1, FEATURED = -1;
    // {HEADER, source index or FEATURED, titles in the section} or {ROW, game index}
    private final List<int[]> entries = new ArrayList<>();
    private float[] tops = new float[0];
    private float total;
    private Catalog catalog;
    private String filter; // a source id, or null for every source
    int selected = -1;
    Listener listener;

    private final OverScroller scroller;
    private final EdgeEffect topEdge, bottomEdge;
    private VelocityTracker velocity;
    private final int slop, minFling, maxFling;
    private float downY, lastY;
    private boolean dragging;
    private int pressed = -1;

    private final Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final TextPaint titleInk, metaInk, headInk, headMeta, badgeInk;
    private final float d;

    Feed(Context c) {
        super(c);
        d = Theme.dp(c, 1);
        scroller = new OverScroller(c);
        topEdge = new EdgeEffect(c);
        bottomEdge = new EdgeEffect(c);
        topEdge.setColor(Theme.ACCENT);
        bottomEdge.setColor(Theme.ACCENT);
        ViewConfiguration vc = ViewConfiguration.get(c);
        slop = vc.getScaledTouchSlop();
        minFling = vc.getScaledMinimumFlingVelocity();
        maxFling = vc.getScaledMaximumFlingVelocity();
        titleInk = Theme.ink(c, Theme.MEDIUM, 15.5f, Theme.IVORY);
        metaInk = Theme.ink(c, Theme.REGULAR, 12.5f, Theme.FAINT);
        headInk = Theme.ink(c, Theme.BOLD, 13, Theme.IVORY);
        headMeta = Theme.ink(c, Theme.REGULAR, 12.5f, Theme.FAINT);
        badgeInk = Theme.ink(c, Theme.MEDIUM, 11.5f, Theme.MUTED);
        setVerticalFadingEdgeEnabled(false);
        setWillNotDraw(false);
    }

    private float headerH() { return 40 * d; }
    private float rowH() { return 72 * d; }

    void set(Catalog catalog, String filter) {
        this.catalog = catalog;
        this.filter = filter;
        entries.clear();
        if (catalog != null) {
            // The full list starts with the featured titles; a source's own list has them in place.
            if (filter == null) section(FEATURED, g -> catalog.featured(catalog.game(g)));
            for (int s = 0; s < catalog.sources.size(); s++) {
                String id = catalog.sources.get(s).id();
                if (filter != null && !filter.equals(id)) continue;
                section(s, g -> catalog.sourceId(catalog.game(g)).equals(id) && (filter != null || !catalog.featured(catalog.game(g))));
            }
        }
        tops = new float[entries.size()];
        float y = 0;
        for (int i = 0; i < entries.size(); i++) {
            tops[i] = y;
            y += entries.get(i)[0] == HEADER ? headerH() : rowH();
        }
        total = y + 8 * d;
        pressed = -1;
        scrollTo(0, clamp(getScrollY()));
        invalidate();
    }

    /** A heading and the titles under it, or nothing when none are. */
    private void section(int source, java.util.function.IntPredicate lists) {
        int[] head = {HEADER, source, 0};
        for (int g = 0; g < catalog.size(); g++) {
            if (!lists.test(g)) continue;
            if (head[2]++ == 0) entries.add(head);
            entries.add(new int[]{ROW, g});
        }
    }

    String filter() { return filter; }

    boolean lists(int game) { return entryOf(game) >= 0; }

    /** The first title listed, or -1. */
    int first() {
        for (int[] e : entries) if (e[0] == ROW) return e[1];
        return -1;
    }

    void select(int game, boolean reveal) {
        selected = game;
        if (reveal) reveal(entryOf(game), true);
        invalidate();
    }

    private int entryOf(int game) {
        for (int i = 0; i < entries.size(); i++) if (entries.get(i)[0] == ROW && entries.get(i)[1] == game) return i;
        return -1;
    }

    private int maxScroll() { return Math.max(0, Math.round(total - getHeight())); }
    private int clamp(int y) { return Math.max(0, Math.min(maxScroll(), y)); }

    private void reveal(int entry, boolean smooth) {
        if (entry < 0 || getHeight() == 0) return;
        float top = tops[entry] - headerH(), bottom = tops[entry] + rowH() + 6 * d;
        int y = getScrollY(), want = y;
        if (top < y) want = Math.round(top);
        else if (bottom > y + getHeight()) want = Math.round(bottom - getHeight());
        want = clamp(want);
        if (want == y) return;
        scroller.forceFinished(true);
        if (smooth) {
            scroller.startScroll(0, y, 0, want - y, 240);
            postInvalidateOnAnimation();
        } else scrollTo(0, want);
    }

    @Override protected void onSizeChanged(int w, int h, int ow, int oh) {
        super.onSizeChanged(w, h, ow, oh);
        topEdge.setSize(w, h);
        bottomEdge.setSize(w, h);
        scrollTo(0, clamp(getScrollY()));
        if (selected >= 0) reveal(entryOf(selected), false);
    }

    private int entryAt(float y) {
        float at = y + getScrollY();
        for (int i = 0; i < entries.size(); i++) {
            float h = entries.get(i)[0] == HEADER ? headerH() : rowH();
            if (at >= tops[i] && at < tops[i] + h) return i;
        }
        return -1;
    }

    // ---- Touch ---------------------------------------------------------------

    @Override public boolean onTouchEvent(MotionEvent e) {
        if (velocity == null) velocity = VelocityTracker.obtain();
        velocity.addMovement(e);
        float y = e.getY();
        switch (e.getActionMasked()) {
            case MotionEvent.ACTION_DOWN -> {
                boolean flinging = !scroller.isFinished();
                scroller.forceFinished(true);
                downY = lastY = y;
                dragging = flinging;
                int i = entryAt(y);
                pressed = !flinging && i >= 0 && entries.get(i)[0] == ROW ? i : -1;
                if (flinging) getParent().requestDisallowInterceptTouchEvent(true);
            }
            case MotionEvent.ACTION_MOVE -> {
                if (!dragging && Math.abs(y - downY) > slop) {
                    dragging = true;
                    pressed = -1;
                    getParent().requestDisallowInterceptTouchEvent(true);
                }
                if (dragging) {
                    int want = Math.round(getScrollY() - (y - lastY));
                    if (want < 0) topEdge.onPull(-want / (float) getHeight(), e.getX() / getWidth());
                    else if (want > maxScroll()) bottomEdge.onPull((want - maxScroll()) / (float) getHeight(), 1 - e.getX() / getWidth());
                    scrollTo(0, clamp(want));
                }
                lastY = y;
            }
            case MotionEvent.ACTION_UP -> {
                if (dragging) {
                    velocity.computeCurrentVelocity(1000, maxFling);
                    float v = -velocity.getYVelocity();
                    if (Math.abs(v) > minFling) {
                        scroller.fling(0, getScrollY(), 0, Math.round(v), 0, 0, 0, maxScroll(), 0, Math.round(40 * d));
                    }
                } else if (pressed >= 0 && pressed == entryAt(y)) {
                    int game = entries.get(pressed)[1];
                    Theme.tick(this);
                    if (listener != null) {
                        if (game == selected) listener.play(game); else listener.select(game);
                    }
                }
                end();
            }
            case MotionEvent.ACTION_CANCEL -> end();
            default -> {}
        }
        postInvalidateOnAnimation();
        return true;
    }

    private void end() {
        dragging = false;
        pressed = -1;
        topEdge.onRelease();
        bottomEdge.onRelease();
        if (velocity != null) { velocity.recycle(); velocity = null; }
    }

    @Override public void computeScroll() {
        if (scroller.computeScrollOffset()) {
            int y = scroller.getCurrY();
            if (y < 0 && topEdge.isFinished()) topEdge.onAbsorb(Math.round(scroller.getCurrVelocity()));
            if (y > maxScroll() && bottomEdge.isFinished()) bottomEdge.onAbsorb(Math.round(scroller.getCurrVelocity()));
            scrollTo(0, clamp(y));
            postInvalidateOnAnimation();
        }
    }

    // ---- Keys ------------------------------------------------------------------

    @Override public void press() { if (listener != null && selected >= 0) listener.play(selected); }

    @Override public boolean step(int dx, int dy) {
        if (dx != 0 || dy == 0) return false;
        int at = entryOf(selected);
        for (int i = at + dy; i >= 0 && i < entries.size(); i += dy) {
            if (entries.get(i)[0] != ROW) continue;
            int game = entries.get(i)[1];
            Theme.tick(this);
            select(game, true);
            if (listener != null) listener.select(game);
            return true;
        }
        if (dy < 0 && getScrollY() > 0) reveal(0, true);
        return false;
    }

    @Override public void enter(int dx, int dy, RectF from) {
        if (entryOf(selected) >= 0) { reveal(entryOf(selected), true); return; }
        for (int[] e : entries) {
            if (e[0] != ROW) continue;
            select(e[1], true);
            if (listener != null) listener.select(e[1]);
            return;
        }
    }

    @Override public void part(RectF out) {
        int i = entryOf(selected);
        if (i < 0) { out.set(0, 0, getWidth(), getHeight()); return; }
        float y = tops[i] - getScrollY();
        out.set(0, y + 3 * d, getWidth(), y + rowH() - 3 * d);
    }

    @Override public float radius(Context c) { return 14 * d; }

    // ---- Drawing -----------------------------------------------------------------

    @Override protected void onDraw(Canvas c) {
        if (catalog == null) return;
        float w = getWidth(), top = getScrollY(), bottom = top + getHeight();
        if (entries.isEmpty()) {
            metaInk.setColor(Theme.FAINT);
            c.drawText("No titles from this source yet.", 4 * d, top + 28 * d, metaInk);
            return;
        }
        int pinned = -1;
        for (int i = 0; i < entries.size(); i++) {
            int[] e = entries.get(i);
            float y = tops[i], h = e[0] == HEADER ? headerH() : rowH();
            if (e[0] == HEADER && y <= top) pinned = i;
            if (y + h < top || y > bottom) continue;
            if (e[0] == HEADER) header(c, e, y, w);
            else row(c, e[1], y, w, i == pressed);
        }
        // The current section's heading stays at the top while its titles scroll under it.
        if (pinned >= 0) {
            float y = top;
            int next = nextHeader(pinned);
            if (next >= 0) y = Math.min(top, tops[next] - headerH());
            fill.setColor(Theme.BG);
            c.drawRect(0, y, w, y + headerH(), fill);
            header(c, entries.get(pinned), y, w);
        }
        edges(c, w, top);
    }

    private int nextHeader(int from) {
        for (int i = from + 1; i < entries.size(); i++) if (entries.get(i)[0] == HEADER) return i;
        return -1;
    }

    private void header(Canvas c, int[] entry, float y, float w) {
        float base = y + 25 * d;
        Catalog.Source s = entry[1] == FEATURED ? null : catalog.sources.get(entry[1]);
        String name = s == null ? "Featured" : s.name();
        c.drawText(name, 4 * d, base, headInk);
        float x = 4 * d + headInk.measureText(name) + 8 * d;
        int n = entry[2];
        String count = n + (n == 1 ? " title" : " titles");
        float cw = headMeta.measureText(count);
        headMeta.setColor(Theme.FAINT);
        c.drawText(count, w - 4 * d - cw, base, headMeta);
        if (s == null) return;
        // The default source says so once, in its heading, and stays out of the way otherwise.
        String detail = s.collection().isEmpty() ? s.kindLabel() : s.isDefault() ? "Default source  ·  " + s.collection() : s.collection();
        Theme.line(c, headMeta, detail, x, base, w - cw - x - 16 * d);
    }

    private void row(Canvas c, int index, float y, float w, boolean down) {
        JSONObject g = catalog.game(index);
        if (g == null) return;
        boolean on = index == selected;
        float t = y + 3 * d, b = y + rowH() - 3 * d, cy = (t + b) / 2, r = 14 * d;
        if (on || down) {
            fill.setColor(down ? Theme.PRESSED : Theme.SURFACE);
            c.drawRoundRect(0, t, w, b, r, r, fill);
        }
        if (on) {
            fill.setStyle(Paint.Style.STROKE);
            fill.setStrokeWidth(1.6f * d);
            fill.setColor(Theme.ACCENT);
            c.drawRoundRect(.8f * d, t + .8f * d, w - .8f * d, b - .8f * d, r, r, fill);
            fill.setStyle(Paint.Style.FILL);
        }
        // Concentric with the row: a 6 dp inset under a 14 dp corner leaves 8 dp.
        float ch = b - t - 12 * d;
        // What this device cannot play is dimmed, as its tile is on the main screen, and says why
        // in a badge before the title's own; what it plays another way only says so.
        dev.threert.play.Admission admission = catalog.admission(g);
        int layer = admission.ok ? -1 : c.saveLayerAlpha(6 * d, cy - ch / 2, 6 * d + ch * 2, cy + ch / 2, 128);
        cover(c, g, 6 * d, cy - ch / 2, ch * 2, ch);
        if (layer >= 0) c.restoreToCount(layer);
        float x = 6 * d + ch * 2 + 14 * d, right = w - 12 * d;
        String badge = admission.badge().isEmpty() ? g.optString("badge") : admission.badge();
        if (!badge.isEmpty()) {
            float bw = badgeInk.measureText(badge) + 18 * d;
            fill.setColor(admission.ok ? Theme.WELL : Theme.alpha(Theme.ACCENT, .16f));
            c.drawRoundRect(right - bw, cy - 12 * d, right, cy + 12 * d, 12 * d, 12 * d, fill);
            badgeInk.setColor(admission.ok ? Theme.MUTED : Theme.ACCENT);
            c.drawText(badge, right - bw + 9 * d, Theme.centerBaseline(badgeInk, cy), badgeInk);
            right -= bw + 10 * d;
        }
        titleInk.setColor(on ? Theme.ACCENT : admission.ok ? Theme.IVORY : Theme.FAINT);
        Theme.line(c, titleInk, g.optString("title"), x, cy - 3 * d, right - x);
        Theme.line(c, metaInk, meta(g), x, cy + 16 * d, right - x);
    }

    private static String meta(JSONObject g) {
        StringBuilder b = new StringBuilder();
        String author = g.optString("author"), genre = g.optString("genre");
        if (!author.isEmpty()) b.append(author);
        if (!genre.isEmpty()) {
            if (b.length() > 0) b.append("  ·  ");
            b.append(Character.toUpperCase(genre.charAt(0))).append(genre.substring(1));
        }
        if (g.has("players")) b.append("  ·  ").append(g.optInt("players")).append(" players this week");
        String hint = g.optString("hint");
        if (b.length() == 0 && !hint.isEmpty()) b.append(hint);
        return b.toString();
    }

    /**
     * A title's cover: the print its tile shows on the main screen, which the
     * library guest paints once (Catalog.cover).
     */
    private void cover(Canvas c, JSONObject g, float x, float y, float w, float h) {
        Theme.cover(c, fill, catalog.cover(g.optString("slug")), Theme.genreColor(g.optString("genre")), x, y, w, h, 8 * d);
    }

    private void edges(Canvas c, float w, float top) {
        boolean more = false;
        if (!topEdge.isFinished()) {
            c.save();
            c.translate(0, top);
            more = topEdge.draw(c);
            c.restore();
        }
        if (!bottomEdge.isFinished()) {
            c.save();
            c.translate(w, top + getHeight());
            c.rotate(180);
            more |= bottomEdge.draw(c);
            c.restore();
        }
        if (more) postInvalidateOnAnimation();
    }
}
