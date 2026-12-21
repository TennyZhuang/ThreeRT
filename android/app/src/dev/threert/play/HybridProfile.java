package dev.threert.play;

import android.content.Intent;
import java.util.Iterator;
import org.json.JSONObject;
import static dev.threert.play.Support.*;

/**
 * How a hybrid project (threert.json "renderer": "hybrid", three-hybrid.ts) is ray traced on this device. A
 * project's `hybrid` block is written for a desktop GPU; a handheld's GPU gets traced shadows only, at 540p.
 *
 * Measured on the AYN Thor (Adreno 740) with EdinburghRT v2 (5.1 M triangles, 267 instances), median frame time:
 * the "performance" preset with ambient occlusion, one diffuse bounce and reflections 1.6 s; without reflections
 * 1.2 s; shadows and AO 440 ms; four shadowed lights alone 160 ms; one or two lights at one sample, no coverage
 * repair, 540p 68 ms (15 fps). Every secondary ray costs about as much as the rest of the frame, so only primary
 * visibility (shadows) is traced; the project's sampling and denoiser stay.
 *
 * A development build takes overrides for measuring: --es rtHeight 720 and --es hybrid '{"reflections":true}'
 * (merged last).
 */
final class HybridProfile {
    private HybridProfile() {}

    /** The tallest drawable a hybrid project gets here. Below 540 the frame time hardly drops. */
    static int height(DeviceProfile device) {
        return 540;
    }

    /** The project's entry with the device's ray budget applied to its `hybrid` settings. */
    static JSONObject apply(JSONObject game, DeviceProfile device, Intent development) {
        JSONObject out = parse(game.toString());
        JSONObject hybrid = game.optJSONObject("hybrid");
        hybrid = hybrid == null ? new JSONObject() : parse(hybrid.toString());
        boolean high = device != null && device.isHigh();
        // A format-1 package may have expanded a desktop preset into explicit
        // fields. Those take precedence over "low" in the renderer. Keep the
        // handheld budget even with those packages and optional refinements.
        out.remove("hybridV2");
        for (String key : new String[]{"renderScale", "rayScale", "shadowRayScale", "diffuseRayScale",
                "reflectionRayScale", "maxTransparentLayers", "maxTransmissionCrossings", "targetFps", "maxRenderPixels"}) {
            hybrid.remove(key);
        }
        put(hybrid, "quality", "low");
        put(hybrid, "ambientOcclusion", false);
        put(hybrid, "globalIllumination", false);
        put(hybrid, "reflections", false);
        put(hybrid, "shadowSamples", 1);
        put(hybrid, "coverageRepair", false);
        put(hybrid, "maxShadowLights", Math.min(hybrid.optInt("maxShadowLights", 4), high ? 2 : 1));
        hybrid.remove("diffuseBounces");
        hybrid.remove("reflectionBounces");
        if (development != null) {
            String extra = development.getStringExtra("hybrid");
            if (extra != null) {
                try {
                    JSONObject o = parse(extra);
                    for (Iterator<String> it = o.keys(); it.hasNext(); ) { String k = it.next(); put(hybrid, k, o.opt(k)); }
                } catch (IllegalArgumentException e) {
                    android.util.Log.w(TAG, "Ignored --es hybrid: " + e.getMessage());
                }
            }
        }
        put(out, "hybrid", hybrid);
        return out;
    }

    /** A development launch's drawable height for a hybrid project, or 0. */
    static int forcedHeight(Intent development) {
        if (development == null) return 0;
        try { return Integer.parseInt(development.getStringExtra("rtHeight")); } catch (Exception e) { return 0; }
    }
}
