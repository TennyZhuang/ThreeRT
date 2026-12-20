package dev.threert.play.menu;

import android.content.Context;
import android.view.Gravity;
import android.view.View;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

/**
 * The ray tracing explainer (docs/RAY-TRACING-SWITCH.md): what the switch does, and why it cannot switch when it
 * cannot. Opened by a long press on the pill or the ⓘ in the menus; a tap or a few seconds close it.
 */
final class RayCard {
    private RayCard() {}

    static final String EXPLAINER = "Ray tracing on: shadows, reflections and bounce light are traced by the GPU. "
        + "Off: the same scene drawn the ordinary way, faster and flatter.";
    static final String NO_HARDWARE = "This GPU has no ray tracing hardware, so this project is drawn raster.";
    static final String UNAVAILABLE = "Ray tracing could not start for this project here, so it is drawn raster.";
    static final String LOCKED = "This GPU can't draw this project without ray tracing.";

    /** Shows the card at the top right of `host` (a menu view or the main screen's layer), replacing any open one. */
    static void show(FrameLayout host, Menu menu, int topDp) {
        Context c = host.getContext();
        View old = host.findViewWithTag(RayCard.class);
        if (old != null) host.removeView(old);
        LinearLayout card = new LinearLayout(c);
        card.setTag(RayCard.class);
        card.setOrientation(LinearLayout.VERTICAL);
        int p = Theme.px(c, 16);
        card.setPadding(p, Theme.px(c, 14), p, Theme.px(c, 14));
        card.setBackground(Theme.panel(c, Theme.SURFACE, Theme.LINE_STRONG, 16));
        card.setElevation(Theme.dp(c, 8));
        card.addView(Widgets.text(c, "Ray tracing", 15, Theme.BOLD, Theme.IVORY));
        TextView body = Widgets.text(c, EXPLAINER, 13.5f, Theme.REGULAR, Theme.MUTED);
        body.setPadding(0, Theme.px(c, 8), 0, 0);
        card.addView(body);
        String reason = menu.rayReasonText();
        if (reason != null) {
            TextView why = Widgets.text(c, reason, 13.5f, Theme.MEDIUM, Theme.TUNGSTEN);
            why.setPadding(0, Theme.px(c, 8), 0, 0);
            card.addView(why);
        }
        String gpu = menu.rays.adapter();
        if (!gpu.isEmpty()) {
            TextView line = Widgets.text(c, "GPU  " + gpu, 12, Theme.REGULAR, Theme.FAINT);
            line.setPadding(0, Theme.px(c, 8), 0, 0);
            card.addView(line);
        }
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(Math.min(Theme.px(c, 340), Math.round(host.getWidth() * .9f)), -2, Gravity.TOP | Gravity.END);
        lp.topMargin = Theme.px(c, topDp);
        lp.rightMargin = Theme.px(c, 12);
        card.setOnClickListener(v -> close(host, card));
        host.addView(card, lp);
        card.setAlpha(0);
        card.setTranslationY(-Theme.dp(c, 6));
        card.animate().alpha(1).translationY(0).setDuration(180).setInterpolator(Theme.EASE).start();
        card.postDelayed(() -> close(host, card), 7000);
    }

    static void close(FrameLayout host, View card) {
        if (card.getParent() != host) return;
        card.animate().alpha(0).setDuration(160).withEndAction(() -> host.removeView(card)).start();
    }
}
