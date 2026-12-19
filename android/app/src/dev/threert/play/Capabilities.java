package dev.threert.play;

import android.content.Context;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.view.InputDevice;
import android.view.KeyEvent;
import android.view.MotionEvent;
import java.util.*;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * What this device gives a game, as the capability ids of
 * android/catalog/capabilities.ts. Read from the input devices and displays
 * present now; the Activity reads it again when a controller comes or goes.
 * See android/INPUT.md.
 */
public final class Capabilities {
    public static final String[] ALL = {
        "input.buttons", "input.analog.left", "input.analog.right", "input.touch",
        "input.touch.auxiliary", "input.pointer", "input.text", "display.auxiliary",
    };

    private Capabilities() {}

    /** @param auxiliary whether the menu sits on a second screen. */
    public static Set<String> detect(Context c, boolean auxiliary) {
        int touchscreens = 0;
        boolean buttons = false, left = false, right = false, mouse = false;
        for (int id : InputDevice.getDeviceIds()) {
            InputDevice d = InputDevice.getDevice(id);
            if (d == null) continue;
            int s = d.getSources();
            if (has(s, InputDevice.SOURCE_TOUCHSCREEN)) touchscreens++;
            if (d.isVirtual()) continue;
            boolean gamepad = has(s, InputDevice.SOURCE_GAMEPAD), joystick = has(s, InputDevice.SOURCE_JOYSTICK);
            if (gamepad || joystick) {
                buttons |= gamepad || d.hasKeys(KeyEvent.KEYCODE_BUTTON_A)[0];
                if (joystick) {
                    left |= range(d, MotionEvent.AXIS_X) && range(d, MotionEvent.AXIS_Y);
                    right |= range(d, MotionEvent.AXIS_Z) && range(d, MotionEvent.AXIS_RZ)
                        || range(d, MotionEvent.AXIS_RX) && range(d, MotionEvent.AXIS_RY);
                }
            }
            // A handheld's own "virtual mouse" mode is the controller, not a mouse.
            if (has(s, InputDevice.SOURCE_MOUSE) && d.isExternal() && !d.getName().toLowerCase(Locale.ROOT).contains("virtual")) mouse = true;
        }
        Set<String> caps = new LinkedHashSet<>();
        if (buttons) caps.add("input.buttons");
        if (buttons && left) caps.add("input.analog.left");
        if (buttons && right) caps.add("input.analog.right");
        if (touchscreens > 0 && c.getPackageManager().hasSystemFeature(PackageManager.FEATURE_TOUCHSCREEN)) caps.add("input.touch");
        if (auxiliary) {
            caps.add("display.auxiliary");
            // One touch panel per screen on the Retroid Pocket Duo and the AYN Thor.
            if (touchscreens > 1) caps.add("input.touch.auxiliary");
        }
        if (mouse) caps.add("input.pointer");
        if (c.getResources().getConfiguration().keyboard == Configuration.KEYBOARD_QWERTY) caps.add("input.text");
        return caps;
    }

    /**
     * Whether this is a game handheld (AYN Thor, Retroid Pocket): a built-in controller and no phone. Android marks
     * the Thor's own controller external, so the controller alone cannot tell a handheld from a phone with a
     * Bluetooth pad; a phone has telephony, a handheld does not. Once a device has been a handheld it stays one
     * (the controller may enumerate late), stored in the menu's preferences.
     */
    public static boolean handheld(Context c) {
        android.content.SharedPreferences prefs = c.getSharedPreferences("menu", Context.MODE_PRIVATE);
        if (prefs.getBoolean("handheld", false)) return true;
        if (c.getPackageManager().hasSystemFeature(PackageManager.FEATURE_TELEPHONY)) return false;
        boolean pad = false;
        for (int id : InputDevice.getDeviceIds()) {
            InputDevice d = InputDevice.getDevice(id);
            if (d == null || d.isVirtual()) continue;
            int s = d.getSources();
            pad |= has(s, InputDevice.SOURCE_GAMEPAD) || has(s, InputDevice.SOURCE_JOYSTICK) && d.hasKeys(KeyEvent.KEYCODE_BUTTON_A)[0];
        }
        if (pad) prefs.edit().putBoolean("handheld", true).apply();
        return pad;
    }

    private static boolean has(int sources, int source) { return (sources & source) == source; }

    private static boolean range(InputDevice d, int axis) { return d.getMotionRange(axis) != null; }

    /** A comma-separated override ("--es capabilities input.buttons,input.analog.left") in development builds. */
    public static Set<String> parse(String list) {
        Set<String> caps = new LinkedHashSet<>();
        List<String> known = Arrays.asList(ALL);
        for (String id : list.split(",")) if (known.contains(id.trim())) caps.add(id.trim());
        return caps;
    }

    public static JSONArray json(Set<String> caps) { return new JSONArray(caps); }

    /** A catalog title's `input`, as Admission takes it; null for a title without one. */
    public static Map<String, List<String>> needs(JSONObject game) {
        JSONObject input = game == null ? null : game.optJSONObject("input");
        if (input == null) return null;
        Map<String, List<String>> out = new LinkedHashMap<>();
        for (String scheme : Admission.SCHEMES) {
            JSONObject spec = input.optJSONObject(scheme);
            if (spec == null) continue;
            JSONArray list = spec.optJSONArray("needs");
            List<String> ids = new ArrayList<>();
            for (int i = 0; list != null && i < list.length(); i++) ids.add(list.optString(i));
            out.put(scheme, ids);
        }
        return out;
    }

    public static Admission admit(JSONObject game, Set<String> caps, String mode) {
        return Admission.admit(needs(game), caps, mode);
    }
}
