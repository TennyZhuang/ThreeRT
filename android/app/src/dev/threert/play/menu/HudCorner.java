package dev.threert.play.menu;

import java.util.function.ToDoubleFunction;

/** Space the native controls occupy at the top right, in physical pixels. */
final class HudCorner {
    private HudCorner() {}
    static final int TOUCH_HANDLE_DP = 52, GAP_DP = 10;
    static final String ON = "RT On", OFF = "RT Off", RASTER = "Raster";

    static int pillWidth(float density, boolean overlay, float text, boolean marked) {
        // Two pads, the lamp and its gap, then an optional lock or info icon.
        return Math.round(text + density * (2 * (overlay ? 14 : 12) + 8 + 8 + (marked ? 20 : 0)));
    }

    // The HUD can load before the first GPU report, or while docked. Keep
    // the same targets when the label, input mode or display later changes.
    static int inset(int margin, float density, boolean hybrid, ToDoubleFunction<String> measure) {
        int handle = margin + Math.round(TOUCH_HANDLE_DP * density);
        if (!hybrid) return handle;
        int locked = pillWidth(density, true, (float) measure.applyAsDouble(ON), true);
        int off = pillWidth(density, true, (float) measure.applyAsDouble(OFF), false);
        int raster = pillWidth(density, true, (float) measure.applyAsDouble(RASTER), true);
        return handle + Math.round(GAP_DP * density) + Math.max(locked, Math.max(off, raster));
    }
}
