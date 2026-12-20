package dev.threert.play.menu;

import android.content.Context;
import android.graphics.RectF;
import android.view.Gravity;
import android.view.View;
import android.widget.LinearLayout;
import android.widget.TextView;

/**
 * The ray tracing switch as a menu row (docs/RAY-TRACING-SWITCH.md): the first row of the game menu's first page,
 * the same switch as the pill. Its ⓘ opens the explainer; while it cannot switch, its line says why.
 *
 * With keys the row is one stop, as wide as the page, so up and down always land on it: A flips the switch, and
 * left reaches the ⓘ (the only part while the switch cannot be used).
 */
final class RayRow extends LinearLayout implements Nav.Target {
    private final Menu menu;
    private final LinearLayout top;
    private final Widgets.IconButton info;
    private final Widgets.Toggle toggle;
    private final TextView status;
    private boolean onInfo;

    RayRow(Context c, Menu menu) {
        super(c);
        this.menu = menu;
        setOrientation(VERTICAL);
        int p = Theme.px(c, 14);
        setPadding(p, Theme.px(c, 6), Theme.px(c, 6), Theme.px(c, 10));
        setBackground(Theme.panel(c, Theme.SURFACE, 0, 16));
        top = new LinearLayout(c);
        top.setOrientation(HORIZONTAL);
        top.setGravity(Gravity.CENTER_VERTICAL);
        top.addView(Widgets.text(c, "Ray tracing", 15, Theme.MEDIUM, Theme.IVORY), new LayoutParams(0, -2, 1));
        info = new Widgets.IconButton(c, "info", "About ray tracing", () -> menu.explain(this));
        info.navigable = false;
        top.addView(info, new LayoutParams(-2, -2));
        toggle = new Widgets.Toggle(c, "Ray tracing");
        toggle.onChange = menu::setRayTracing;
        toggle.navigable = false;
        top.addView(toggle, new LayoutParams(-2, -2));
        addView(top, new LayoutParams(-1, -2));
        status = Widgets.text(c, "", 13, Theme.REGULAR, Theme.FAINT);
        addView(status, new LayoutParams(-1, -2));
        setVisibility(GONE);
    }

    void sync() {
        Menu.Ray s = menu.ray();
        setVisibility(s == Menu.Ray.NONE ? GONE : VISIBLE);
        if (s == Menu.Ray.NONE) return;
        boolean on = menu.rayShownOn();
        toggle.set(on, s == Menu.Ray.ON || s == Menu.Ray.OFF || s == Menu.Ray.PENDING, true);
        String reason = menu.rayReasonText();
        status.setText(reason != null ? reason
            : s == Menu.Ray.SWITCHING ? (on ? "Turning on…" : "Turning off…")
            : on ? "On · shadows, reflections and bounce light are traced" : "Off · drawn the ordinary way: faster, flatter");
        status.setTextColor(reason != null ? Theme.MUTED : Theme.FAINT);
    }

    // ---- Keys --------------------------------------------------------------------------------------------------

    /** The switch cannot be used for a reason (no hardware, locked): only the ⓘ is left. Not while it switches. */
    private boolean infoPart() { return onInfo || menu.rayReasonText() != null; }

    @Override public void press() {
        if (infoPart()) info.press(); else toggle.press();
    }

    @Override public boolean step(int dx, int dy) {
        if (dy != 0 || dx == 0 || menu.rayReasonText() != null) return false;
        boolean next = dx < 0;
        if (next == onInfo) return false;
        onInfo = next;
        return true;
    }

    @Override public void enter(int dx, int dy, RectF from) { onInfo = false; }
    @Override public void focused(boolean on) { if (!on) onInfo = false; }

    @Override public void part(RectF out) {
        View v = infoPart() ? info : toggle;
        if (v == toggle) toggle.track(out); else out.set(0, 0, v.getWidth(), v.getHeight());
        out.offset(top.getLeft() + v.getLeft(), top.getTop() + v.getTop());
    }

    @Override public float radius(Context c) { return infoPart() ? info.getHeight() / 2f : Theme.dp(c, 16); }
}
