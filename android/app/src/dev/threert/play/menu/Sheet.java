package dev.threert.play.menu;

import android.content.Context;
import android.graphics.*;
import android.text.TextPaint;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.widget.FrameLayout;

/**
 * The menu on a single screen: a side sheet over the right of the game, with
 * a scrim over the rest. The game keeps running beside it (as a handheld's
 * quick-access menu does); the sheet's Pause button stops it until the sheet
 * closes. In the library it holds Sources and Settings.
 *
 * Its layer also carries the corner handle that opens the sheet by touch and
 * short hints, such as where the controller went on a dual-screen device.
 * The layer passes every other touch through to the game.
 */
final class Sheet {
    private final Menu menu;
    final FrameLayout layer;
    final MenuView view;
    private final View scrim, handle;
    private final FrameLayout panel;
    private final Hint hint;
    /** A phone's ray tracing pill: over the picture, left of the menu button (docs/RAY-TRACING-SWITCH.md). */
    private final RayPill pill;
    private final boolean phone;
    boolean open;
    private final Runnable fadeHandle = () -> fadeHandle(.38f);

    Sheet(Menu menu) {
        this.menu = menu;
        Context c = menu.activity;
        layer = new FrameLayout(c);
        layer.setClipChildren(false);
        // Takes key focus while the menu holds the controller (see Host.grab), without a highlight.
        layer.setFocusable(true);
        layer.setFocusableInTouchMode(true);
        layer.setDefaultFocusHighlightEnabled(false);

        scrim = new View(c);
        scrim.setBackgroundColor(Theme.alpha(0xff000000, .42f));
        scrim.setVisibility(View.GONE);
        scrim.setOnClickListener(v -> close(true));
        layer.addView(scrim, new FrameLayout.LayoutParams(-1, -1));

        panel = new FrameLayout(c) {
            @Override protected void onMeasure(int w, int h) {
                // About three-fifths of the screen, so the game stays in view beside it.
                int width = MeasureSpec.getSize(w), parent = ((View) getParent()).getWidth();
                int want = Math.round(Math.max(Theme.dp(c, 380), Math.min(Theme.dp(c, 560), parent * .6f)));
                super.onMeasure(MeasureSpec.makeMeasureSpec(Math.min(want, parent > 0 ? parent : width), MeasureSpec.EXACTLY), h);
            }
        };
        panel.setBackground(Theme.panel(c, Theme.BG, Theme.LINE, 0));
        panel.setClickable(true);
        panel.setElevation(Theme.dp(c, 12));
        panel.setVisibility(View.GONE);
        view = new MenuView(c, menu, false);
        panel.addView(view, new FrameLayout.LayoutParams(-1, -1));
        layer.addView(panel, new FrameLayout.LayoutParams(-2, -1, Gravity.END));

        handle = new Handle(c);
        handle.setOnClickListener(v -> show());
        int s = Theme.px(c, 44), m = Theme.px(c, 10);
        FrameLayout.LayoutParams hp = new FrameLayout.LayoutParams(s, s, Gravity.TOP | Gravity.END);
        hp.setMargins(m, m, m, m);
        handle.setVisibility(View.GONE);
        layer.addView(handle, hp);

        phone = !dev.threert.play.Capabilities.handheld(c);
        pill = new RayPill(c, menu, true);
        layer.addView(pill, new FrameLayout.LayoutParams(-2, -2, Gravity.TOP | Gravity.END));

        hint = new Hint(c);
        FrameLayout.LayoutParams tp = new FrameLayout.LayoutParams(-2, -2, Gravity.TOP | Gravity.CENTER_HORIZONTAL);
        tp.topMargin = Theme.px(c, 16);
        hint.setAlpha(0);
        layer.addView(hint, tp);
    }

    private boolean inGame() { return menu.mode == Menu.Mode.LOADING || menu.mode == Menu.Mode.PLAYING; }

    /** After a failure, too: its card opens the menu on the report. */
    private boolean available() { return menu.mode != Menu.Mode.NONE; }

    // Reserve the largest hit target even if the player undocks or changes
    // input mode. Neither transition should move a game's controls mid-press.
    int handleInset() {
        FrameLayout.LayoutParams lp = (FrameLayout.LayoutParams) handle.getLayoutParams();
        return pill.hudInset(lp.rightMargin, menu.hybrid);
    }

    /** Shows the handle on a single screen during a game; hides everything otherwise.
     * With a controller it fades once the game is under way. In touch mode it is the
     * way into the menu, so it stays in view and grows to a full touch target. */
    void sync() {
        boolean want = inGame() && !menu.docked() && !open, touch = menu.touchMode();
        int size = Theme.px(layer.getContext(), touch ? HudCorner.TOUCH_HANDLE_DP : 44);
        FrameLayout.LayoutParams hp = (FrameLayout.LayoutParams) handle.getLayoutParams();
        if (hp.width != size) { hp.width = hp.height = size; handle.setLayoutParams(hp); }
        if (want && handle.getVisibility() != View.VISIBLE) {
            handle.setVisibility(View.VISIBLE);
            fadeHandle(1);
            handle.removeCallbacks(fadeHandle);
            if (!touch) handle.postDelayed(fadeHandle, 3500);
        } else if (want && touch) {
            handle.removeCallbacks(fadeHandle);
            fadeHandle(1);
        } else if (!want) handle.setVisibility(View.GONE);
        // The pill never hides while the game plays (only behind the open sheet, whose header has it). A phone, or a
        // handheld played by touch, has it over the picture; a handheld's controller finds it in the menu.
        boolean pillWanted = want && (phone || touch) && menu.ray() != Menu.Ray.NONE;
        FrameLayout.LayoutParams pp = (FrameLayout.LayoutParams) pill.getLayoutParams();
        int m = Theme.px(layer.getContext(), HudCorner.GAP_DP), top = hp.topMargin + (size - Theme.px(layer.getContext(), 36)) / 2;
        if (pp.rightMargin != hp.rightMargin + size + m || pp.topMargin != top) {
            pp.rightMargin = hp.rightMargin + size + m;
            pp.topMargin = top;
            pill.setLayoutParams(pp);
        }
        if (pillWanted) pill.sync(); else pill.setVisibility(View.GONE);
        if (open && (!available() || menu.docked())) close(false);
    }

    void rayTracingChanged() {
        view.rayTracingChanged();
        sync();
    }

    /** The explainer: in the sheet when asked from it, else under the pill over the picture. */
    void explain(View from) {
        if (open && from != null && from != pill) { view.explain(); return; }
        RayCard.show(layer, menu, 58);
    }

    private void fadeHandle(float to) { handle.animate().alpha(to).setDuration(400).start(); }

    void show() { show(null); }

    /** Opens the sheet, on a page when one is asked for. */
    void show(String page) {
        if (open || !available() || menu.docked()) return;
        open = true;
        view.render();
        if (page != null) view.show(page);
        handle.setVisibility(View.GONE);
        scrim.setVisibility(View.VISIBLE);
        panel.setVisibility(View.VISIBLE);
        scrim.setAlpha(0);
        scrim.animate().alpha(1).setDuration(200).start();
        panel.post(() -> {
            panel.setTranslationX(panel.getWidth());
            panel.animate().translationX(0).setDuration(280).setInterpolator(Theme.EMPHASIZED).start();
        });
        menu.engage(true);
    }

    void close(boolean animate) {
        if (!open) return;
        open = false;
        menu.engage(false);
        view.stop();
        // Like a pause menu: closing the sheet never leaves the game frozen behind it.
        if (menu.paused) menu.host.command("resume");
        if (animate) {
            scrim.animate().alpha(0).setDuration(180).withEndAction(() -> { if (!open) scrim.setVisibility(View.GONE); }).start();
            panel.animate().translationX(panel.getWidth()).setDuration(220).setInterpolator(Theme.EASE)
                .withEndAction(() -> { if (!open) panel.setVisibility(View.GONE); }).start();
        } else {
            scrim.setVisibility(View.GONE);
            panel.setVisibility(View.GONE);
        }
        sync();
    }

    /** A short note at the top of the main screen. */
    void toast(String text) { toast(text, 2600); }

    void toast(String text, int ms) {
        hint.text = text;
        hint.requestLayout();
        hint.invalidate();
        hint.animate().cancel();
        // Centred over what the sheet leaves of the picture, not under the sheet.
        hint.setTranslationX(open ? -panel.getWidth() / 2f : 0);
        hint.setTranslationY(-Theme.dp(layer.getContext(), 8));
        hint.animate().alpha(1).translationY(0).setStartDelay(0).setDuration(180).withEndAction(() ->
            hint.animate().alpha(0).setStartDelay(ms).setDuration(300).start()).start();
    }

    /** The corner handle: the mark on a dark disc, faded once the game is under way. */
    private static final class Handle extends View {
        private final Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
        private boolean pressed;

        Handle(Context c) {
            super(c);
            setContentDescription("Game menu");
        }

        @Override public boolean onTouchEvent(MotionEvent e) {
            switch (e.getActionMasked()) {
                case MotionEvent.ACTION_DOWN -> { pressed = true; setAlpha(1); invalidate(); }
                case MotionEvent.ACTION_UP -> { pressed = false; invalidate(); Theme.tick(this); performClick(); }
                case MotionEvent.ACTION_CANCEL -> { pressed = false; invalidate(); }
                default -> {}
            }
            return true;
        }

        @Override protected void onDraw(Canvas c) {
            float w = getWidth(), h = getHeight(), d = Theme.dp(getContext(), 1);
            fill.setColor(Theme.alpha(pressed ? Theme.PRESSED : Theme.BG, .78f));
            c.drawCircle(w / 2, h / 2, w / 2, fill);
            fill.setStyle(Paint.Style.STROKE);
            fill.setStrokeWidth(d);
            fill.setColor(Theme.alpha(Theme.IVORY, .16f));
            c.drawCircle(w / 2, h / 2, w / 2 - d / 2, fill);
            fill.setStyle(Paint.Style.FILL);
            Theme.mark(c, fill, w * .22f, h * .22f, w * .56f);
        }
    }

    private static final class Hint extends View {
        String text = "";
        private final Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final TextPaint ink;

        Hint(Context c) {
            super(c);
            ink = Theme.ink(c, Theme.MEDIUM, 14, Theme.IVORY);
        }

        @Override protected void onMeasure(int w, int h) {
            float d = Theme.dp(getContext(), 1);
            setMeasuredDimension(Math.round(ink.measureText(text) + 36 * d), Math.round(40 * d));
        }

        @Override protected void onDraw(Canvas c) {
            float w = getWidth(), h = getHeight();
            fill.setColor(Theme.alpha(Theme.RAISED, .94f));
            c.drawRoundRect(0, 0, w, h, h / 2, h / 2, fill);
            c.drawText(text, Theme.dp(getContext(), 18), Theme.centerBaseline(ink, h / 2), ink);
        }
    }
}
