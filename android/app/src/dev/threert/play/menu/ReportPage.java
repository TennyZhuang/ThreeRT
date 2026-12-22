package dev.threert.play.menu;

import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.RectF;
import android.graphics.drawable.GradientDrawable;
import android.text.format.DateUtils;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.widget.LinearLayout;
import android.widget.TextView;
import dev.threert.play.ReportVerdict;
import dev.threert.play.Reports;

/**
 * One session's compatibility report (docs/DIAGNOSTICS.md): how well the project and this client match, row by row,
 * and the ways to hand it to someone: Copy, Share, Save. A page of the game menu for the running title, and what a
 * line of Settings › Reports opens.
 */
final class ReportPage extends LinearLayout {
    private final Menu menu;
    private final Widgets.Pill back;
    private final LinearLayout list;
    private final Widgets.ScrollPane scroll;
    private long id;
    private String drawn = "";

    ReportPage(Context c, Menu menu, Runnable toSettings) {
        super(c);
        this.menu = menu;
        setOrientation(VERTICAL);
        LinearLayout bar = new LinearLayout(c);
        bar.setOrientation(HORIZONTAL);
        back = new Widgets.Pill(c, "Back", null, false, 40, toSettings);
        bar.addView(back, right(c));
        bar.addView(new Widgets.Pill(c, "Copy", null, false, 40, this::copy), right(c));
        bar.addView(new Widgets.Pill(c, "Share", null, false, 40, this::share), right(c));
        bar.addView(new Widgets.Pill(c, "Save", null, false, 40, this::save), right(c));
        addView(bar, new LayoutParams(-1, -2));
        scroll = new Widgets.ScrollPane(c);
        list = new LinearLayout(c);
        list.setOrientation(VERTICAL);
        list.setPadding(0, 0, 0, Theme.px(c, 20));
        scroll.addView(list);
        LayoutParams sp = new LayoutParams(-1, 0, 1);
        sp.topMargin = Theme.px(c, 10);
        addView(scroll, sp);
    }

    private static LayoutParams right(Context c) {
        LayoutParams lp = new LayoutParams(-2, -2);
        lp.rightMargin = Theme.px(c, 8);
        return lp;
    }

    /** Shows a kept report; `library`: opened from Settings, so there is a way back. */
    void open(Reports.Report r, boolean library) {
        id = r == null ? 0 : r.id;
        back.setVisibility(library ? VISIBLE : GONE);
        drawn = "";
        scroll.scrollTo(0, 0);
        refresh();
    }

    private Reports.Report report() { return menu.reports.find(id); }
    private boolean running(Reports.Report r) { return r == menu.reports.current() && menu.running(); }

    void refresh() {
        Reports.Report r = report();
        if (r == null) { list.removeAllViews(); drawn = ""; return; }
        ReportVerdict v = r.verdict(running(r));
        String now = v + r.text(running(r));
        // The page reports again while someone reads: only a different report is drawn again.
        if (now.equals(drawn)) return;
        drawn = now;
        list.removeAllViews();
        Context c = getContext();
        LinearLayout card = new LinearLayout(c);
        card.setOrientation(VERTICAL);
        int p = Theme.px(c, 14);
        card.setPadding(p, p, p, p);
        card.setBackground(Theme.panel(c, Theme.SURFACE, 0, 16));
        LinearLayout head = line(c, color(v.level()), 10);
        head.addView(Widgets.text(c, v.title(), 18, Theme.BOLD, Theme.IVORY));
        card.addView(head);
        for (String reason : v.reasons()) {
            TextView t = Widgets.text(c, reason, 13.5f, Theme.REGULAR, Theme.MUTED);
            t.setPadding(0, Theme.px(c, 8), 0, 0);
            card.addView(t);
        }
        TextView note = Widgets.text(c, "This report stays on this device until you copy, share or save it.", 12.5f, Theme.REGULAR, Theme.FAINT);
        note.setPadding(0, Theme.px(c, 10), 0, 0);
        card.addView(note);
        list.addView(card, new LayoutParams(-1, -2));
        for (Reports.Section s : r.sections()) {
            Widgets.Caption caption = new Widgets.Caption(c, s.title());
            LayoutParams cp = new LayoutParams(-1, -2);
            cp.topMargin = Theme.px(c, 8);
            list.addView(caption, cp);
            for (Reports.Row row : s.rows()) list.addView(row(c, row), new LayoutParams(-1, -2));
        }
    }

    private static View row(Context c, Reports.Row r) {
        LinearLayout out = line(c, color(r.level()), 8);
        out.setGravity(Gravity.TOP);
        out.setPadding(Theme.px(c, 2), Theme.px(c, 6), 0, Theme.px(c, 6));
        out.addView(Widgets.text(c, r.label(), 13.5f, Theme.REGULAR, Theme.MUTED), new LayoutParams(0, -2, 2));
        LinearLayout said = new LinearLayout(c);
        said.setOrientation(VERTICAL);
        said.addView(Widgets.text(c, r.value(), 13.5f, Theme.MEDIUM, Theme.IVORY));
        if (!r.detail().isEmpty()) {
            TextView detail = Widgets.text(c, r.detail(), 12.5f, Theme.REGULAR, Theme.FAINT);
            detail.setPadding(0, Theme.px(c, 2), 0, 0);
            said.addView(detail);
        }
        LayoutParams sp = new LayoutParams(0, -2, 3);
        sp.leftMargin = Theme.px(c, 10);
        out.addView(said, sp);
        return out;
    }

    /** A line that starts with a lamp. */
    private static LinearLayout line(Context c, int color, int dp) {
        LinearLayout out = new LinearLayout(c);
        out.setOrientation(HORIZONTAL);
        out.setGravity(Gravity.CENTER_VERTICAL);
        View lamp = new View(c);
        GradientDrawable dot = new GradientDrawable();
        dot.setShape(GradientDrawable.OVAL);
        dot.setColor(color);
        lamp.setBackground(dot);
        LayoutParams lp = new LayoutParams(Theme.px(c, dp), Theme.px(c, dp));
        lp.rightMargin = Theme.px(c, 10);
        lp.topMargin = dp < 10 ? Theme.px(c, 5) : 0;
        out.addView(lamp, lp);
        return out;
    }

    /** The lamp of a row or a verdict. Rows that only state a fact have none. */
    static int color(String level) {
        return switch (level) {
            case "ok" -> Theme.GOOD;
            case "note", "wait", "checking" -> Theme.FAINT;
            case "warn", "limited" -> Theme.WARN;
            case "fail", "blocked", "failed" -> Theme.BAD;
            default -> 0;
        };
    }

    // ---- Handing it over ---------------------------------------------------------

    private void copy() {
        Reports.Report r = report();
        if (r == null) return;
        menu.activity.getSystemService(ClipboardManager.class).setPrimaryClip(ClipData.newPlainText("ThreeRT compatibility report", r.text(running(r))));
        menu.said("Report copied");
    }

    private void share() {
        Reports.Report r = report();
        if (r == null) return;
        Intent send = new Intent(Intent.ACTION_SEND).setType("text/plain")
            .putExtra(Intent.EXTRA_SUBJECT, "ThreeRT compatibility report: " + r.title).putExtra(Intent.EXTRA_TEXT, r.text(running(r)));
        try { menu.activity.startActivity(Intent.createChooser(send, null)); }
        catch (android.content.ActivityNotFoundException e) { menu.said("No app here can take it: use Copy or Save"); }
    }

    private void save() {
        Reports.Report r = report();
        if (r != null) menu.host.saveReport(r.fileName(), r.file(running(r)));
    }

    /** A line of Settings › Reports: the title, its verdict and when. */
    static final class Item extends View implements Nav.Target {
        private final Reports.Report report;
        private final Menu menu;
        private final Runnable onClick;
        private final Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final android.text.TextPaint name, meta;
        private boolean pressed;

        Item(Context c, Menu menu, Reports.Report report, Runnable click) {
            super(c);
            this.menu = menu;
            this.report = report;
            onClick = click;
            name = Theme.ink(c, Theme.MEDIUM, 15, Theme.IVORY);
            meta = Theme.ink(c, Theme.REGULAR, 12.5f, Theme.FAINT);
            setContentDescription(report.title + ", " + verdict().title());
        }

        private ReportVerdict verdict() { return report.verdict(report == menu.reports.current() && menu.running()); }

        @Override public void press() { Theme.tick(this); onClick.run(); }
        @Override protected void onMeasure(int w, int h) { setMeasuredDimension(MeasureSpec.getSize(w), Theme.px(getContext(), 58)); }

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

        private final RectF r = new RectF();

        @Override protected void onDraw(Canvas c) {
            float d = Theme.dp(getContext(), 1), w = getWidth(), h = getHeight();
            r.set(0, 2 * d, w, h - 2 * d);
            fill.setStyle(Paint.Style.FILL);
            fill.setColor(pressed ? Theme.PRESSED : Theme.SURFACE);
            c.drawRoundRect(r, 14 * d, 14 * d, fill);
            ReportVerdict v = verdict();
            fill.setColor(color(v.level()));
            c.drawCircle(18 * d, h / 2, 4.5f * d, fill);
            Theme.line(c, name, report.title, 34 * d, h / 2 - 3 * d, w - 48 * d);
            Theme.line(c, meta, v.title() + "  ·  " + DateUtils.getRelativeTimeSpanString(report.id, System.currentTimeMillis(), DateUtils.MINUTE_IN_MILLIS),
                34 * d, h / 2 + 15 * d, w - 48 * d);
        }
    }
}
