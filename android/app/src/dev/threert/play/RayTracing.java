package dev.threert.play;

import android.content.Context;
import android.content.SharedPreferences;
import org.json.JSONObject;

/**
 * The ray tracing switch's saved state on this device (docs/RAY-TRACING-SWITCH.md): one preference shared by every
 * hybrid project, what the last page said about this GPU, and the projects this GPU cannot draw raster.
 *
 * <p>The lock: when a hybrid project loses the device with tracing off, the shell records
 * {@code rasterBroken[projectId] = adapter} and reopens the project traced. While the record matches this GPU, that
 * project's switch stays on. Another build of the app clears the records, so a fixed driver or engine gets another try.
 */
public final class RayTracing {
    private static final String PREFERENCE = "rayTracing", ADAPTER = "rayAdapter", HARDWARE = "rayHardware",
        BROKEN = "rasterBroken", BUILD = "rasterBrokenBuild";
    private final SharedPreferences prefs;
    private JSONObject broken;

    public RayTracing(Context c) {
        prefs = c.getSharedPreferences("player", Context.MODE_PRIVATE);
        // The records belong to one build: its version and, for builds that keep one version, its install.
        String build = "";
        try {
            android.content.pm.PackageInfo p = c.getPackageManager().getPackageInfo(c.getPackageName(), 0);
            build = p.getLongVersionCode() + ":" + p.lastUpdateTime;
        } catch (android.content.pm.PackageManager.NameNotFoundException ignored) {}
        if (!build.equals(prefs.getString(BUILD, ""))) prefs.edit().remove(BROKEN).putString(BUILD, build).apply();
        try { broken = Support.parse(prefs.getString(BROKEN, "{}")); }
        catch (IllegalArgumentException e) { broken = new JSONObject(); }
    }

    /** The person's choice: on unless they turned it off. */
    public boolean preferred() { return prefs.getBoolean(PREFERENCE, true); }

    public void prefer(boolean on) { prefs.edit().putBoolean(PREFERENCE, on).apply(); }

    /** The GPU the last hybrid page reported, or "" before any. */
    public String adapter() { return prefs.getString(ADAPTER, ""); }

    /** Whether this GPU traces rays: true, false, or null before a hybrid page has said. */
    public Boolean hardware() {
        return prefs.contains(HARDWARE) ? prefs.getBoolean(HARDWARE, true) : null;
    }

    /** A page's report: remembers the GPU and whether it has ray queries. */
    public void reported(String adapter, boolean available, String reason) {
        SharedPreferences.Editor e = prefs.edit();
        if (adapter != null && !adapter.isEmpty()) e.putString(ADAPTER, adapter);
        if (available) e.putBoolean(HARDWARE, true);
        else if ("hardware".equals(reason)) e.putBoolean(HARDWARE, false);
        e.apply();
    }

    /** Whether this GPU failed to draw the project raster in this build. */
    public boolean locked(String project) {
        String gpu = broken.optString(project, null);
        return gpu != null && gpu.equals(adapter());
    }

    public void lock(String project, String adapter) {
        Support.put(broken, project, adapter == null || adapter.isEmpty() ? adapter() : adapter);
        prefs.edit().putString(BROKEN, broken.toString()).apply();
    }
}
