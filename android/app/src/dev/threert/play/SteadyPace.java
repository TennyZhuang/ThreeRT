package dev.threert.play;

/**
 * Presents every frame of a page at one rate, on a grid of its own. A traced frame takes about as long as its period on
 * a handheld, so without this a 120 Hz screen shows some frames for three refreshes and others for four. The page gets
 * the times of the grid: what it animates keeps the rhythm of the screen even when a frame starts late.
 */
final class SteadyPace {
    private final double period;
    private double slot;

    SteadyPace(int fps) { period = 1e9 / fps; }

    /** Whether the refresh at this time starts a frame. Then slot() is the frame's place on the grid. */
    boolean due(long stamp, float hz) {
        double refresh = 1e9 / (hz >= 24 && hz <= 360 ? hz : 60);
        double late = stamp - slot - period;
        if (slot == 0 || late < -2 * period || late > period) { slot = stamp; return true; } // the first one, or after a pause
        if (late < -.48 * refresh) return false;
        // A frame missed by a refresh or two leaves the grid where it is; the next one is due sooner.
        slot = Math.abs(late) < .48 * refresh ? stamp : slot + period;
        return true;
    }

    long slot() { return (long) slot; }

    /** When the frame of this slot is shown: at a refresh, late enough for the page and the GPU to finish it. The time asked
     * for is a quarter of a refresh before the next one: Android 13 on the AYN Thor (120 Hz) shows a picture that is ready
     * early at the refresh before its time, and one that is ready late at the refresh after it. */
    long shown(float hz) {
        if (!(hz >= 24 && hz <= 360)) return 0;
        return (long) (slot + (Math.round(.072 * hz) + .75) * 1e9 / hz);
    }
}
