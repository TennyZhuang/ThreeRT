package dev.threert.play.menu;

import android.content.Context;
import android.graphics.*;
import android.text.TextPaint;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewConfiguration;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.util.ArrayList;
import java.util.List;
import java.util.function.IntConsumer;
import org.json.JSONObject;

/**
 * The menu's library pages on a second screen: the feed of titles by source,
 * the sources themselves and the launch settings. The main screen's library
 * stays the controller's home; these pages are its touch companion and mirror
 * its selection both ways.
 */
final class LibraryPages {
    private LibraryPages() {}

    static final String[] QUALITY_KEYS = {"auto", "performance", "original"};
    static final String[] QUALITY_NAMES = {"Auto", "Performance", "Detail"};
    static final int[] HEIGHTS = {540, 720, 900, 1080};

    static String qualityName(String key) {
        for (int i = 0; i < QUALITY_KEYS.length; i++) if (QUALITY_KEYS[i].equals(key)) return QUALITY_NAMES[i];
        return "Auto";
    }

    // ---- Feed ------------------------------------------------------------------

    /** Source filter, feed and the selected title's actions. */
    static final class Library extends LinearLayout {
        private final Menu menu;
        private final MenuView view;
        final Filter filter;
        final Feed feed;
        private final Now now;
        private final Widgets.Pill settings, bench, play;
        private Catalog catalog;
        private JSONObject game;

        Library(Context c, Menu menu, MenuView view) {
            super(c);
            this.menu = menu;
            this.view = view;
            setOrientation(VERTICAL);
            filter = new Filter(c);
            filter.onSelect = i -> showSource(i == 0 ? null : catalog.active().get(i - 1).id());
            LayoutParams fp = new LayoutParams(-1, -2);
            fp.bottomMargin = Theme.px(c, 4);
            addView(filter, fp);
            feed = new Feed(c);
            feed.listener = new Feed.Listener() {
                @Override public void select(int g) { menu.librarySet("selected", g); }
                @Override public void play(int g) { menu.libraryButton("a"); }
            };
            addView(feed, new LayoutParams(-1, 0, 1));

            LinearLayout bar = new LinearLayout(c);
            bar.setOrientation(HORIZONTAL);
            bar.setGravity(Gravity.CENTER_VERTICAL);
            int p = Theme.px(c, 10);
            bar.setPadding(0, p, 0, 0);
            now = new Now(c);
            bar.addView(now, new LayoutParams(0, Theme.px(c, 44), 1));
            settings = new Widgets.Pill(c, "Auto · 720p", null, false, 40, () -> view.show("settings"));
            bar.addView(settings, gap(c));
            bench = new Widgets.Pill(c, "Benchmark", "Y", false, 44, () -> menu.libraryButton("y"));
            bar.addView(bench, gap(c));
            play = new Widgets.Pill(c, "Play", "A", true, 44, () -> menu.libraryButton("a"));
            bar.addView(play, gap(c));
            addView(bar, new LayoutParams(-1, -2));
        }

        private static LayoutParams gap(Context c) {
            LayoutParams lp = new LayoutParams(-2, -2);
            lp.leftMargin = Theme.px(c, 8);
            return lp;
        }

        void catalog(Catalog c) {
            catalog = c;
            List<String> labels = new ArrayList<>();
            labels.add("All  " + c.size());
            for (Catalog.Source s : c.active()) labels.add(s.name() + "  " + c.count(s.id()));
            filter.set(labels);
            showSource(feed.filter());
        }

        /** Shows one source's titles, or all of them for null. */
        void showSource(String id) {
            if (catalog == null) return;
            List<Catalog.Source> active = catalog.active();
            int at = 0;
            for (int i = 0; i < active.size(); i++) if (active.get(i).id().equals(id)) at = i + 1;
            if (at == 0) id = null;
            filter.select(at);
            feed.set(catalog, id);
            feed.select(feed.selected, true);
        }

        void focus(JSONObject state) {
            if (catalog == null) return;
            int index = state.optInt("index", -1);
            // A selection made on the main screen outside the shown source shows every source again.
            if (index >= 0 && !feed.lists(index) && feed.filter() != null) showSource(null);
            feed.select(index, true);
            game = catalog.game(index);
            String slug = game == null ? "" : game.optString("slug");
            boolean busy = state.optBoolean("busy");
            boolean room = game != null && game.optBoolean("roomRequired"), open = slug.equals("open");
            now.set(game == null ? "" : game.optString("title"), state.optString("message"), catalog.byline(game), busy);
            settings.set(qualityName(state.optString("quality")) + " · " + state.optInt("resolution", 720) + "p", true);
            bench.set("Benchmark", game != null && !room && !open && !busy);
            play.set(open ? "Choose file" : room ? "Lobby" : "Play", game != null && !busy);
            requestLayout();
        }
    }

    /** The selected title and a status line under it. */
    static final class Now extends View {
        private String title = "", message = "", byline = "";
        private boolean busy;
        private final Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final TextPaint titleInk, subInk;

        Now(Context c) {
            super(c);
            titleInk = Theme.ink(c, Theme.MEDIUM, 15.5f, Theme.IVORY);
            subInk = Theme.ink(c, Theme.REGULAR, 12.5f, Theme.FAINT);
        }

        void set(String title, String message, String byline, boolean busy) {
            this.title = title;
            this.message = message == null ? "" : message;
            this.byline = byline;
            this.busy = busy;
            invalidate();
        }

        @Override protected void onDraw(Canvas c) {
            float d = Theme.dp(getContext(), 1), w = getWidth(), cy = getHeight() / 2f, x = 2 * d;
            if (busy) {
                Widgets.spinner(c, fill, x + 8 * d, cy, 7 * d, 2.2f * d, this);
                x += 24 * d;
            }
            Theme.line(c, titleInk, title, x, cy - 3 * d, w - x);
            subInk.setColor(message.isEmpty() ? Theme.FAINT : Theme.ACCENT);
            Theme.line(c, subInk, message.isEmpty() ? byline : message, x, cy + 15 * d, w - x);
        }
    }

    /** Filter chips: All, then each source with its title count. Scrolls sideways when there are many. */
    static final class Filter extends View implements Nav.Target {
        final List<String> labels = new ArrayList<>();
        int selected;
        IntConsumer onSelect;
        private int pressed = -1;
        private float downX, lastX;
        private boolean dragging;
        private final int slop;
        private final Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final TextPaint ink;
        private final float d;

        Filter(Context c) {
            super(c);
            d = Theme.dp(c, 1);
            slop = ViewConfiguration.get(c).getScaledTouchSlop();
            ink = Theme.ink(c, Theme.MEDIUM, 13.5f, Theme.MUTED);
        }

        void set(List<String> next) { labels.clear(); labels.addAll(next); invalidate(); }

        void select(int i) {
            selected = Math.max(0, Math.min(i, labels.size() - 1));
            reveal(selected);
            invalidate();
        }

        @Override protected void onMeasure(int w, int h) {
            setMeasuredDimension(MeasureSpec.getSize(w), Theme.px(getContext(), 40));
        }

        private float chipW(int i) { return ink.measureText(labels.get(i)) + 30 * d; }
        private float chipX(int i) { float x = 0; for (int k = 0; k < i; k++) x += chipW(k) + 8 * d; return x; }
        private float width() { return labels.isEmpty() ? 0 : chipX(labels.size() - 1) + chipW(labels.size() - 1); }
        private int maxScroll() { return Math.max(0, Math.round(width() - getWidth())); }

        private void reveal(int i) {
            if (i < 0 || i >= labels.size() || getWidth() == 0) return;
            float x = chipX(i), w = chipW(i);
            int sx = getScrollX();
            if (x < sx) sx = Math.round(x);
            else if (x + w > sx + getWidth()) sx = Math.round(x + w - getWidth());
            scrollTo(Math.max(0, Math.min(maxScroll(), sx)), 0);
        }

        private int chipAt(float x) {
            float at = x + getScrollX();
            for (int i = 0; i < labels.size(); i++) {
                float cx = chipX(i);
                if (at >= cx && at < cx + chipW(i)) return i;
            }
            return -1;
        }

        private void choose(int i) {
            if (i == selected) return;
            Theme.tick(this);
            select(i);
            if (onSelect != null) onSelect.accept(i);
        }

        @Override public boolean onTouchEvent(MotionEvent e) {
            float x = e.getX();
            switch (e.getActionMasked()) {
                case MotionEvent.ACTION_DOWN -> { downX = lastX = x; dragging = false; pressed = chipAt(x); }
                case MotionEvent.ACTION_MOVE -> {
                    if (!dragging && Math.abs(x - downX) > slop && maxScroll() > 0) {
                        dragging = true;
                        pressed = -1;
                        getParent().requestDisallowInterceptTouchEvent(true);
                    }
                    if (dragging) scrollTo(Math.max(0, Math.min(maxScroll(), Math.round(getScrollX() - (x - lastX)))), 0);
                    lastX = x;
                }
                case MotionEvent.ACTION_UP -> {
                    if (!dragging && pressed >= 0 && pressed == chipAt(x)) choose(pressed);
                    pressed = -1;
                }
                case MotionEvent.ACTION_CANCEL -> pressed = -1;
                default -> {}
            }
            invalidate();
            return true;
        }

        @Override public void press() {}
        @Override public boolean step(int dx, int dy) {
            int next = selected + dx;
            if (dy != 0 || dx == 0 || next < 0 || next >= labels.size()) return false;
            choose(next);
            return true;
        }
        @Override public void part(RectF out) {
            float x = chipX(selected) - getScrollX();
            out.set(x, 2 * d, x + chipW(selected), getHeight() - 2 * d);
        }
        @Override public float radius(Context c) { return 18 * d; }

        @Override protected void onDraw(Canvas c) {
            float h = getHeight(), x = 0;
            for (int i = 0; i < labels.size(); i++) {
                float w = chipW(i);
                boolean on = i == selected;
                RectF r = new RectF(x, 2 * d, x + w, h - 2 * d);
                float rad = r.height() / 2;
                if (on) {
                    fill.setColor(Theme.alpha(Theme.ACCENT, .16f));
                    c.drawRoundRect(r, rad, rad, fill);
                } else {
                    fill.setColor(i == pressed ? Theme.PRESSED : Theme.SURFACE);
                    c.drawRoundRect(r, rad, rad, fill);
                }
                ink.setColor(on ? Theme.ACCENT : Theme.MUTED);
                ink.setTypeface(on ? Theme.BOLD : Theme.MEDIUM);
                c.drawText(labels.get(i), x + 15 * d, Theme.centerBaseline(ink, h / 2), ink);
                x += w + 8 * d;
            }
        }
    }

    // ---- Sources ---------------------------------------------------------------

    /** Where titles come from. Included sources ship with ThreeRT; nothing to set up. */
    static final class Sources extends Widgets.ScrollPane {
        private final LinearLayout list;
        private final MenuView view;

        Sources(Context c, MenuView view) {
            super(c);
            this.view = view;
            list = new LinearLayout(c);
            list.setOrientation(LinearLayout.VERTICAL);
            addView(list);
        }

        void catalog(Catalog catalog) {
            Context c = getContext();
            list.removeAllViews();
            for (Catalog.Source s : catalog.sources) {
                SourceCard card = new SourceCard(c, catalog, s, () -> view.showSource(s.id()));
                LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, -2);
                lp.bottomMargin = Theme.px(c, 10);
                list.addView(card, lp);
            }
            TextView note = Widgets.text(c, "Included sources come with ThreeRT and update with the app. "
                + "Each title shows the source it comes from.", 13, Theme.REGULAR, Theme.FAINT);
            note.setPadding(Theme.px(c, 4), Theme.px(c, 6), Theme.px(c, 4), Theme.px(c, 16));
            list.addView(note);
        }

        void coversChanged() { for (int i = 0; i < list.getChildCount(); i++) list.getChildAt(i).invalidate(); }
    }

    /** A source: a fan of its first covers, its name, host, size and kind. */
    static final class SourceCard extends View implements Nav.Target {
        private final Catalog catalog;
        private final Catalog.Source source;
        private final int count;
        private final Runnable open;
        private boolean pressed;
        private final Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final TextPaint name, meta, body, badge;

        SourceCard(Context c, Catalog catalog, Catalog.Source source, Runnable open) {
            super(c);
            this.catalog = catalog;
            this.source = source;
            this.count = catalog.count(source.id());
            this.open = open;
            name = Theme.ink(c, Theme.MEDIUM, 16, Theme.IVORY);
            meta = Theme.ink(c, Theme.REGULAR, 12.5f, Theme.FAINT);
            body = Theme.ink(c, Theme.REGULAR, 13, Theme.MUTED);
            badge = Theme.ink(c, Theme.BOLD, 11.5f, Theme.ACCENT);
            setContentDescription(source.name());
        }

        @Override protected void onMeasure(int w, int h) {
            setMeasuredDimension(MeasureSpec.getSize(w), Theme.px(getContext(), source.description().isEmpty() ? 68 : 88));
        }

        @Override public void press() { Theme.tick(this); open.run(); }
        @Override public float radius(Context c) { return Theme.dp(c, 16); }

        @Override public boolean onTouchEvent(MotionEvent e) {
            switch (e.getActionMasked()) {
                case MotionEvent.ACTION_DOWN -> { pressed = true; invalidate(); }
                case MotionEvent.ACTION_UP -> {
                    if (pressed && e.getY() >= 0 && e.getY() <= getHeight()) press();
                    pressed = false; invalidate();
                }
                case MotionEvent.ACTION_CANCEL -> { pressed = false; invalidate(); }
                default -> {}
            }
            return true;
        }

        @Override protected void onDraw(Canvas c) {
            float d = Theme.dp(getContext(), 1), w = getWidth(), h = getHeight();
            fill.setColor(pressed ? Theme.PRESSED : Theme.SURFACE);
            c.drawRoundRect(0, 0, w, h, 16 * d, 16 * d, fill);
            // Up to three covers fanned back to front: the source's own titles stand for it.
            List<JSONObject> first = catalog.first(source.id(), 3);
            float cw = 76 * d, ch = 38 * d, step = 5 * d, x = 14 * d;
            float y = (h - ch + step * Math.max(0, first.size() - 1)) / 2;
            for (int i = first.size() - 1; i >= 0; i--) {
                JSONObject g = first.get(i);
                float inset = 6 * d * i, lift = step * i;
                Theme.cover(c, fill, catalog.cover(g.optString("slug")), Theme.genreColor(g.optString("genre")),
                    x + inset, y - lift, cw - 2 * inset, ch, 8 * d);
                if (i > 0) {
                    fill.setColor(Theme.alpha(pressed ? Theme.PRESSED : Theme.SURFACE, i == 1 ? .3f : .5f));
                    c.drawRoundRect(x + inset, y - lift, x + cw - inset, y - lift + ch, 8 * d, 8 * d, fill);
                }
            }
            if (first.isEmpty()) Theme.cover(c, fill, null, Theme.MUTED, x, y, cw, ch, 8 * d);
            float s = cw;
            float tx = x + s + 14 * d;
            String kind = source.kindLabel();
            float bw = badge.measureText(kind) + 20 * d;
            badge.setColor(source.kind().equals("included") ? Theme.ACCENT : Theme.MUTED);
            fill.setColor(source.kind().equals("included") ? Theme.alpha(Theme.ACCENT, .14f) : Theme.RAISED);
            c.drawRoundRect(w - 14 * d - bw, 16 * d, w - 14 * d, 40 * d, 12 * d, 12 * d, fill);
            c.drawText(kind, w - 14 * d - bw + 10 * d, Theme.centerBaseline(badge, 28 * d), badge);
            float room = w - 14 * d - bw - 10 * d - tx;
            Theme.line(c, name, source.name(), tx, 32 * d, room);
            List<String> parts = new ArrayList<>();
            if (!source.host().isEmpty()) parts.add(source.host());
            parts.add(count + (count == 1 ? " title" : " titles"));
            if (!source.updated().isEmpty()) parts.add("updated " + source.updated());
            Theme.line(c, meta, String.join("  ·  ", parts), tx, 51 * d, w - 14 * d - tx);
            if (!source.description().isEmpty()) Theme.line(c, body, source.description(), tx, 72 * d, w - 14 * d - tx);
        }
    }

    // ---- Settings --------------------------------------------------------------

    /** Launch quality and render height, the same settings as the main screen's header. */
    static final class Settings extends Widgets.ScrollPane {
        final Widgets.Segmented quality;
        final Widgets.Stepper height;
        private final TextView qualityNote;

        Settings(Context c, Menu menu, boolean docked) {
            super(c);
            LinearLayout list = new LinearLayout(c);
            list.setOrientation(LinearLayout.VERTICAL);
            list.addView(new Widgets.Caption(c, "Launch quality"));
            quality = new Widgets.Segmented(c, QUALITY_NAMES);
            quality.onSelect = i -> menu.librarySet("quality", QUALITY_KEYS[i]);
            list.addView(quality, new LinearLayout.LayoutParams(-1, -2));
            qualityNote = note(c, "");
            list.addView(qualityNote);
            list.addView(new Widgets.Caption(c, "Render height"));
            height = new Widgets.Stepper(c);
            height.onStep = dir -> {
                int at = 1;
                for (int i = 0; i < HEIGHTS.length; i++) if (HEIGHTS[i] == menu.focus.optInt("resolution", 720)) at = i;
                menu.librarySet("resolution", HEIGHTS[Math.floorMod(at + dir, HEIGHTS.length)]);
            };
            list.addView(height, new LinearLayout.LayoutParams(Theme.px(c, 200), -2));
            list.addView(note(c, "Benchmark always measures at this height. Local projects and the sample use their own settings."));
            list.addView(new Widgets.Caption(c, "Game menu"));
            list.addView(note(c, docked
                ? "In a game, this screen is the game menu. Back, L3 or the menu button hands it the controller; B gives it back."
                : "In a game, Back, L3 or the menu button opens the game menu. B closes it."));
            addView(list);
        }

        private static TextView note(Context c, String s) {
            TextView t = Widgets.text(c, s, 13, Theme.REGULAR, Theme.FAINT);
            t.setPadding(Theme.px(c, 4), Theme.px(c, 8), Theme.px(c, 4), Theme.px(c, 4));
            return t;
        }

        void focus(JSONObject state) {
            String q = state.optString("quality", "auto");
            for (int i = 0; i < QUALITY_KEYS.length; i++) if (QUALITY_KEYS[i].equals(q)) quality.select(i);
            height.set(state.optInt("resolution", 720) + "p");
            qualityNote.setText(switch (q) {
                case "performance" -> "Performance uses the handheld presets at a fixed height.";
                case "original" -> "Detail keeps the source's effects at a fixed height.";
                default -> "Auto adapts the internal resolution up to the render height.";
            });
        }
    }
}
