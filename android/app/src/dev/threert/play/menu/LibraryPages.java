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
import dev.threert.play.GraphicsMode;
import java.util.ArrayList;
import java.util.List;
import java.util.function.IntConsumer;
import org.json.JSONObject;

/**
 * The menu's library pages: the feed of titles by source (second screen only),
 * the sources themselves and the launch settings. On a dual-screen handheld
 * the feed is the only list of titles: the main screen shows the selected
 * one, touches and the D-pad move through the feed, and the main screen keeps
 * A, Y, Select and the shoulders. On a single screen the sheet offers Sources
 * and Settings beside the main screen's library.
 */
final class LibraryPages {
    private LibraryPages() {}

    private static final GraphicsMode[] MODES = GraphicsMode.values();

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
        /** The last title selected in each source, to return to when its filter comes back. */
        private final java.util.Map<String, String> last = new java.util.HashMap<>();

        Library(Context c, Menu menu, MenuView view) {
            super(c);
            this.menu = menu;
            this.view = view;
            setOrientation(VERTICAL);
            filter = new Filter(c);
            filter.onSelect = i -> showSource(i == 0 ? null : catalog.active().get(i - 1).id(), true);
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
            settings = new Widgets.Pill(c, "Auto", null, false, 40, () -> view.show("settings"));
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
            showSource(feed.filter(), false);
        }

        /**
         * Shows one source's titles, or all of them for null. With follow, a
         * selection the source does not list moves to its first title, so the
         * main screen shows a title the list shows.
         */
        void showSource(String id, boolean follow) {
            if (catalog == null) return;
            List<Catalog.Source> active = catalog.active();
            int at = 0;
            for (int i = 0; i < active.size(); i++) if (active.get(i).id().equals(id)) at = i + 1;
            if (at == 0) id = null;
            filter.select(at);
            feed.set(catalog, id);
            if (follow && !feed.lists(feed.selected) && feed.first() >= 0) {
                int back = id == null ? -1 : catalog.indexOf(last.getOrDefault(id, ""));
                feed.select(back >= 0 && feed.lists(back) ? back : feed.first(), true);
                menu.librarySet("selected", feed.selected);
            } else feed.select(feed.selected, true);
        }

        /** The D-pad from the main screen: up and down move through the list, left and right through the sources above it. */
        void step(int dx, int dy) {
            if (dy != 0) feed.step(0, dy);
            else filter.step(dx, 0);
        }

        void focus(JSONObject state) {
            if (catalog == null) return;
            int index = state.optInt("index", -1);
            // A selection made on the main screen outside the shown source shows every source again.
            if (index >= 0 && !feed.lists(index) && feed.filter() != null) showSource(null, false);
            feed.select(index, true);
            game = catalog.game(index);
            String slug = game == null ? "" : game.optString("slug");
            if (game != null) last.put(catalog.sourceId(game), slug);
            boolean busy = state.optBoolean("busy");
            boolean room = game != null && game.optBoolean("roomRequired"), open = slug.equals("open");
            // A title this device cannot play keeps its place in the list, with the reason under it.
            dev.threert.play.Admission admission = game == null ? null : catalog.admission(game);
            boolean playable = admission == null || admission.ok;
            String message = state.optString("message");
            // The row's badge and the disabled Play already say it is unavailable; this says why.
            if (message.isEmpty() && admission != null) message = admission.reason();
            now.set(game == null ? "" : game.optString("title"), message, catalog.byline(game), busy);
            settings.set(GraphicsMode.restore(state.optString("quality")).label, true);
            // A GitHub project's package is not a benchmark title (its frame budget is its own).
            boolean project = game != null && "github".equals(catalog.sourceId(game));
            bench.set("Benchmark", game != null && !room && !open && !busy && playable && !project);
            play.set(open ? "Choose file" : room ? "Lobby" : "Play", game != null && !busy && playable);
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

    /**
     * Where titles come from, as a package manager lists its sources. The
     * default source ships with ThreeRT and needs nothing set up; the page is
     * here for the curious and for choosing what the library lists, never a
     * step before playing. Each source can be hidden; one always stays.
     */
    static final class Sources extends Widgets.ScrollPane {
        private final LinearLayout list;
        private final Menu menu;
        private final MenuView view;
        private final List<SourceCard> cards = new ArrayList<>();
        private Widgets.Pill restore;
        private Catalog catalog;

        Sources(Context c, Menu menu, MenuView view) {
            super(c);
            this.menu = menu;
            this.view = view;
            list = new LinearLayout(c);
            list.setOrientation(LinearLayout.VERTICAL);
            addView(list);
        }

        void catalog(Catalog catalog) {
            if (catalog == this.catalog) { refresh(); return; }
            this.catalog = catalog;
            Context c = getContext();
            list.removeAllViews();
            cards.clear();
            for (Catalog.Source s : catalog.sources) {
                // On the second screen a tap opens the source's titles; in the sheet the main screen is the list.
                Runnable open = view.docked ? () -> view.showSource(s.id()) : null;
                SourceCard card = new SourceCard(c, catalog, s, open, on -> menu.showSource(s.id(), on));
                LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, -2);
                lp.bottomMargin = Theme.px(c, 10);
                list.addView(card, lp);
                cards.add(card);
            }
            LinearLayout.LayoutParams ap = new LinearLayout.LayoutParams(-1, -2);
            ap.bottomMargin = Theme.px(c, 10);
            list.addView(new AddSource(c), ap);
            Catalog.Source home = catalog.defaultSource();
            // Off handhelds, Meshy Land starts off: say so, and that it is one switch away.
            String off = "";
            for (Catalog.Source s : catalog.sources)
                if (menu.offByDefault(s.id())) off += " On phones and tablets " + s.name() + " starts off: turn it on to list its titles.";
            TextView note = Widgets.text(c, "ThreeRT is a player. Sources list the titles it plays, as package sources do for a "
                + "package manager. " + home.name() + " comes with ThreeRT; GitHub lists projects that publish a ThreeRT "
                + "package, EdinburghRT first. Turn a source off to hide its titles." + off, 13, Theme.REGULAR, Theme.FAINT);
            note.setPadding(Theme.px(c, 4), Theme.px(c, 6), Theme.px(c, 4), Theme.px(c, 12));
            list.addView(note);
            restore = new Widgets.Pill(c, "Show every source", null, false, 40, menu::restoreSources);
            LinearLayout.LayoutParams rp = new LinearLayout.LayoutParams(-2, -2);
            rp.bottomMargin = Theme.px(c, 16);
            list.addView(restore, rp);
            refresh();
        }

        /** Shown sources and covers changed: redraw in place, so key focus stays where it was. */
        void refresh() {
            if (catalog == null) return;
            int shown = catalog.active().size();
            for (SourceCard card : cards) card.refresh(shown);
            restore.setVisibility(catalog.hidden.isEmpty() ? GONE : VISIBLE);
        }
    }

    /** A source: a fan of its first covers, its name and kind, host and size, and a switch to list it. */
    static final class SourceCard extends android.widget.FrameLayout {
        private final Catalog catalog;
        private final Catalog.Source source;
        private final Body body;
        private final Widgets.Toggle toggle;

        SourceCard(Context c, Catalog catalog, Catalog.Source source, Runnable open, java.util.function.Consumer<Boolean> show) {
            super(c);
            this.catalog = catalog;
            this.source = source;
            body = new Body(c, open);
            addView(body, new LayoutParams(-1, -2));
            toggle = new Widgets.Toggle(c, "Show " + source.name() + " in the library");
            toggle.onChange = show;
            toggle.navigable = false; // the card's second part: right from the card reaches it
            LayoutParams tp = new LayoutParams(-2, -2, Gravity.END | Gravity.TOP);
            tp.topMargin = Theme.px(c, 10);
            tp.rightMargin = Theme.px(c, 6);
            addView(toggle, tp);
            setContentDescription(source.name());
        }

        /** shownSources: how many sources the library lists; the last one cannot be turned off. */
        void refresh(int shownSources) {
            boolean on = catalog.shows(source.id());
            boolean empty = catalog.count(source.id()) == 0;
            toggle.set(on, !empty && !(on && shownSources <= 1), true);
            body.invalidate();
        }

        /** The card, and with keys a composite of two parts: the card (0) and its switch (1). */
        private final class Body extends View implements Nav.Target {
            private final Runnable open;
            private boolean pressed;
            private int part;
            private final Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
            private final TextPaint name, meta, about, badge;

            Body(Context c, Runnable open) {
                super(c);
                this.open = open;
                name = Theme.ink(c, Theme.MEDIUM, 16, Theme.IVORY);
                meta = Theme.ink(c, Theme.REGULAR, 12.5f, Theme.FAINT);
                about = Theme.ink(c, Theme.REGULAR, 13, Theme.MUTED);
                badge = Theme.ink(c, Theme.BOLD, 11.5f, Theme.ACCENT);
            }

            @Override protected void onMeasure(int w, int h) {
                setMeasuredDimension(MeasureSpec.getSize(w), Theme.px(getContext(), source.description().isEmpty() ? 68 : 88));
            }

            @Override public void press() {
                if (part == 1 || open == null) toggle.press();
                else { Theme.tick(this); open.run(); }
            }
            @Override public boolean step(int dx, int dy) {
                int next = part + dx;
                if (dy != 0 || dx == 0 || next < 0 || next > 1 || (next == 1 && !toggle.enabled)) return false;
                part = next;
                return true;
            }
            @Override public void enter(int dx, int dy, RectF from) { part = 0; }
            @Override public void focused(boolean on) { if (!on) part = 0; }
            @Override public void part(RectF out) {
                if (part == 0) { out.set(0, 0, getWidth(), getHeight()); return; }
                toggle.track(out);
                out.offset(toggle.getLeft() - getLeft(), toggle.getTop() - getTop());
            }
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
                boolean shown = catalog.shows(source.id());
                int count = catalog.count(source.id());
                fill.setColor(pressed ? Theme.PRESSED : Theme.SURFACE);
                c.drawRoundRect(0, 0, w, h, 16 * d, 16 * d, fill);
                // Up to three covers fanned back to front: the source's own titles stand for it.
                List<JSONObject> first = catalog.first(source.id(), 3);
                float cw = 76 * d, ch = 38 * d, step = 5 * d, x = 14 * d;
                float y = (h - ch + step * Math.max(0, first.size() - 1)) / 2;
                int save = shown ? -1 : c.saveLayerAlpha(0, 0, w, h, 110);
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
                if (save >= 0) c.restoreToCount(save);
                // The switch sits at the top right; text keeps clear of it.
                float tx = x + cw + 14 * d, right = w - 76 * d;
                name.setColor(shown ? Theme.IVORY : Theme.MUTED);
                String kind = source.kindLabel();
                float bw = badge.measureText(kind) + 18 * d;
                float nw = Math.min(name.measureText(source.name()), right - tx - bw - 10 * d);
                Theme.line(c, name, source.name(), tx, 32 * d, nw);
                // Its kind beside the name: the default source in the accent, the others in tone.
                float bx = tx + nw + 10 * d;
                boolean home = source.isDefault();
                fill.setColor(home ? Theme.alpha(Theme.ACCENT, .14f) : Theme.RAISED);
                c.drawRoundRect(bx, 16 * d, bx + bw, 40 * d, 12 * d, 12 * d, fill);
                badge.setColor(home ? Theme.ACCENT : Theme.MUTED);
                c.drawText(kind, bx + 9 * d, Theme.centerBaseline(badge, 28 * d), badge);
                List<String> parts = new ArrayList<>();
                if (!source.host().isEmpty()) parts.add(source.host());
                parts.add(count + (count == 1 ? " title" : " titles"));
                if (!shown) parts.add("hidden from the library");
                else if (!source.updated().isEmpty()) parts.add("updated " + source.updated());
                Theme.line(c, meta, String.join("  ·  ", parts), tx, 51 * d, right - tx);
                if (!source.description().isEmpty()) Theme.line(c, about, source.description(), tx, 72 * d, w - 14 * d - tx);
            }
        }
    }

    /**
     * Adding a source: a feed address ThreeRT would follow for new titles, as
     * an RSS reader follows a feed or a package manager its sources. Not built
     * yet, so pressing the card says so instead of asking for an address.
     */
    static final class AddSource extends View implements Nav.Target {
        private static final String NOTE = "You can't add your own sources yet. A source will be a feed address: "
            + "ThreeRT follows it and lists new titles as they appear, as an RSS reader or a package manager does.";
        private final Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG), edge = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final TextPaint name, meta, badge, body;
        private final float d;
        private boolean pressed, open;
        private android.text.StaticLayout note;

        AddSource(Context c) {
            super(c);
            d = Theme.dp(c, 1);
            name = Theme.ink(c, Theme.MEDIUM, 16, Theme.IVORY);
            meta = Theme.ink(c, Theme.REGULAR, 12.5f, Theme.FAINT);
            badge = Theme.ink(c, Theme.BOLD, 11.5f, Theme.ACCENT);
            badge.setLetterSpacing(.08f);
            body = Theme.ink(c, Theme.REGULAR, 13, Theme.MUTED);
            edge.setStyle(Paint.Style.STROKE);
            edge.setStrokeWidth(1.5f * d);
            edge.setColor(Theme.GHOST);
            edge.setPathEffect(new DashPathEffect(new float[]{6 * d, 5 * d}, 0));
            setContentDescription("Add a source");
        }

        private android.text.StaticLayout note(int width) {
            if (note == null || note.getWidth() != width)
                note = android.text.StaticLayout.Builder.obtain(NOTE, 0, NOTE.length(), body, Math.max(1, width))
                    .setLineSpacing(3 * d, 1).setIncludePad(false).build();
            return note;
        }

        @Override protected void onMeasure(int w, int h) {
            int width = MeasureSpec.getSize(w);
            float extra = open ? note(Math.round(width - 28 * d)).getHeight() + 46 * d : 0;
            setMeasuredDimension(width, Math.round(68 * d + extra));
        }

        @Override public void press() {
            Theme.tick(this);
            open = !open;
            requestLayout();
            invalidate();
        }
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
            float w = getWidth(), h = getHeight(), r = 16 * d;
            if (pressed || open) {
                fill.setColor(pressed ? Theme.PRESSED : Theme.SURFACE);
                c.drawRoundRect(0, 0, w, h, r, r, fill);
            }
            c.drawRoundRect(d, d, w - d, h - d, r, r, edge);
            // A dashed tile where a source's covers would be, with a plus in it.
            float x = 14 * d, cw = 76 * d, ch = 38 * d, y = 15 * d;
            c.drawRoundRect(x, y, x + cw, y + ch, 8 * d, 8 * d, edge);
            Theme.icon(c, fill, "add", x + cw / 2, y + ch / 2, 22 * d, Theme.MUTED);
            float tx = x + cw + 14 * d;
            Theme.line(c, name, "Add a source", tx, 32 * d, w - 14 * d - tx);
            Theme.line(c, meta, "A feed of titles, as RSS or a package source", tx, 51 * d, w - 14 * d - tx);
            if (!open) return;
            fill.setColor(Theme.LINE);
            c.drawRect(14 * d, 68 * d, w - 14 * d, 69 * d, fill);
            c.drawText("IN DEVELOPMENT", 14 * d, 92 * d, badge);
            c.save();
            c.translate(14 * d, 102 * d);
            note(Math.round(w - 28 * d)).draw(c);
            c.restore();
        }
    }

    // ---- Settings --------------------------------------------------------------

    /** Graphics preferences mirror the main screen. */
    static final class Settings extends Widgets.ScrollPane {
        private final Menu menu;
        final Widgets.Segmented mode, quality;
        private final Widgets.Toggle diagnostics, rays;
        private final TextView qualityNote, modeNote, raysCapability;
        private final MenuView view;
        private final LinearLayout reports;
        private final Widgets.Pill clearReports;

        Settings(Context c, Menu menu, MenuView view, boolean docked) {
            super(c);
            this.menu = menu;
            this.view = view;
            LinearLayout list = new LinearLayout(c);
            list.setOrientation(LinearLayout.VERTICAL);
            // Controller or touch (android/INPUT.md). Offered only where the device has both.
            list.addView(new Widgets.Caption(c, "Controls"));
            mode = new Widgets.Segmented(c, new String[]{"Controller", "Touch"});
            mode.onSelect = i -> menu.setInputPreference(i == 0 ? "gamepad" : "touch");
            list.addView(mode, new LinearLayout.LayoutParams(-1, -2));
            modeNote = note(c, "");
            list.addView(modeNote);
            list.addView(new Widgets.Caption(c, "Graphics"));
            String[] labels = new String[MODES.length];
            for (int i = 0; i < MODES.length; i++) labels[i] = MODES[i].label;
            quality = new Widgets.Segmented(c, labels);
            quality.onSelect = i -> menu.librarySet("quality", MODES[i].key);
            list.addView(quality, new LinearLayout.LayoutParams(-1, -2));
            qualityNote = note(c, "");
            list.addView(qualityNote);
            list.addView(note(c, "Play and Benchmark use the same mode. Local projects and the sample use their own settings."));
            // Settings › Graphics › Ray tracing (docs/RAY-TRACING-SWITCH.md): the default for every hybrid project; the
            // switch in the player writes the same preference.
            LinearLayout ray = new LinearLayout(c);
            ray.setOrientation(LinearLayout.HORIZONTAL);
            ray.setGravity(android.view.Gravity.CENTER_VERTICAL);
            ray.addView(Widgets.text(c, "Ray tracing", 15, Theme.MEDIUM, Theme.IVORY), new LinearLayout.LayoutParams(0, -2, 1));
            rays = new Widgets.Toggle(c, "Ray tracing");
            rays.onChange = on -> menu.rays.prefer(on);
            rays.set(menu.rays.preferred(), true, false);
            ray.addView(rays, new LinearLayout.LayoutParams(-2, -2));
            ray.setPadding(Theme.px(c, 4), Theme.px(c, 10), Theme.px(c, 4), 0);
            list.addView(ray, new LinearLayout.LayoutParams(-1, -2));
            list.addView(note(c, "Traced shadows, reflections and bounce light in projects that support it. Off draws them the ordinary way: faster, flatter."));
            raysCapability = note(c, menu.rayCapability());
            raysCapability.setTextColor(Theme.MUTED);
            list.addView(raysCapability);
            // As on the iPhone (Settings → Diagnostics): a hybrid project's GPU, ray queries and why a view is not
            // ray traced, on the game menu's Stats page.
            list.addView(new Widgets.Caption(c, "Diagnostics"));
            LinearLayout diag = new LinearLayout(c);
            diag.setOrientation(LinearLayout.HORIZONTAL);
            diag.setGravity(android.view.Gravity.CENTER_VERTICAL);
            diag.addView(Widgets.text(c, "Show ray tracing diagnostics", 15, Theme.MEDIUM, Theme.IVORY), new LinearLayout.LayoutParams(0, -2, 1));
            diagnostics = new Widgets.Toggle(c, "Show ray tracing diagnostics");
            diagnostics.onChange = menu::setDiagnostics;
            diagnostics.set(menu.diagnosticsOn(), true, false);
            diag.addView(diagnostics, new LinearLayout.LayoutParams(-2, -2));
            diag.setPadding(Theme.px(c, 4), Theme.px(c, 4), Theme.px(c, 4), 0);
            list.addView(diag, new LinearLayout.LayoutParams(-1, -2));
            list.addView(note(c, "The game menu's Stats page then lists the GPU, whether it has ray queries and, when a view is not ray traced, why. From the next title opened."));
            // docs/DIAGNOSTICS.md: what to hand over when a title does not work.
            list.addView(new Widgets.Caption(c, "Reports"));
            reports = new LinearLayout(c);
            reports.setOrientation(LinearLayout.VERTICAL);
            list.addView(reports, new LinearLayout.LayoutParams(-1, -2));
            list.addView(note(c, "How the last titles opened here and this client matched, and what went wrong. Reports stay on this device; to get help with a title, open its report and copy, share or save it."));
            clearReports = new Widgets.Pill(c, "Clear reports", null, false, 40, menu.reports::clear);
            LinearLayout.LayoutParams cp = new LinearLayout.LayoutParams(-2, -2);
            cp.topMargin = Theme.px(c, 4);
            list.addView(clearReports, cp);
            reports();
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

        /** The kept reports, newest first. */
        void reports() {
            Context c = getContext();
            reports.removeAllViews();
            List<dev.threert.play.Reports.Report> kept = menu.reports.list();
            for (dev.threert.play.Reports.Report r : kept)
                reports.addView(new ReportPage.Item(c, menu, r, () -> view.report(r)), new LinearLayout.LayoutParams(-1, -2));
            if (kept.isEmpty()) reports.addView(note(c, "None yet: open a title first."));
            clearReports.setVisibility(kept.isEmpty() ? GONE : VISIBLE);
        }

        /** The device's input modes: a choice where it has both, a statement where it has one. */
        void input() {
            List<String> modes = menu.inputModes();
            // The switch offers the controller and touch. A keyboard and a mouse play the titles that declare them
            // (android/INPUT.md), whichever of the two is chosen.
            boolean both = modes.contains("gamepad") && modes.contains("touch"), touch = menu.touchMode();
            mode.setVisibility(both ? VISIBLE : GONE);
            if (both) mode.select(touch ? 1 : 0);
            modeNote.setText(both
                ? touch ? "Games show their touch controls, and the menu button stays in view. The controller still works."
                        : "Games show controller and keyboard hints. Touch still reaches them."
                : modes.contains("touch") ? "Touch. No controller is connected: titles that need one say so in the library."
                : modes.contains("gamepad") ? "Controller. This device has no touchscreen: titles that need touch say so in the library."
                : "Keyboard and mouse. Titles that need a controller or touch say so in the library.");
        }

        void focus(JSONObject state) {
            input();
            rays.set(menu.rays.preferred(), true, false);
            raysCapability.setText(menu.rayCapability());
            GraphicsMode graphics = GraphicsMode.restore(state.optString("quality"));
            quality.select(graphics.ordinal());
            qualityNote.setText(graphics.description);
        }
    }
}
