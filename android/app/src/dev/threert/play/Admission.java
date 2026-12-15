package dev.threert.play;

import java.util.*;

/**
 * Whether a device can play a title, and how: android/catalog/capabilities.ts
 * on the device. Pure Java, so android/tests/AdmissionTest.java checks it on a
 * JVM against the same fixtures as the TypeScript (catalog/test/admission.tsv).
 * See android/INPUT.md.
 */
public final class Admission {
    public static final String GAMEPAD = "gamepad", TOUCH = "touch";
    static final String[] SCHEMES = {GAMEPAD, TOUCH};

    public final boolean ok;
    /** The scheme the title plays with; null when it cannot be played. */
    public final String scheme;
    /** False when the title plays another way than the device's input mode. */
    public final boolean preferred;
    /** False for a title without a declaration (a local project). */
    public final boolean declared;
    /** Missing capabilities per declared scheme when the title cannot be played. */
    public final Map<String, List<String>> misses;

    private Admission(boolean ok, String scheme, boolean preferred, boolean declared, Map<String, List<String>> misses) {
        this.ok = ok;
        this.scheme = scheme;
        this.preferred = preferred;
        this.declared = declared;
        this.misses = misses;
    }

    /** The input modes a device can be put in: the controller when it has buttons, touch when it has a touchscreen. */
    public static List<String> modes(Set<String> caps) {
        List<String> out = new ArrayList<>(2);
        if (caps.contains("input.buttons")) out.add(GAMEPAD);
        if (caps.contains("input.touch")) out.add(TOUCH);
        return out;
    }

    /** The mode in effect: the user's choice where the device offers it, otherwise the controller when there is one. */
    public static String mode(Set<String> caps, String preference) {
        List<String> modes = modes(caps);
        if (preference != null && modes.contains(preference)) return preference;
        return modes.isEmpty() ? GAMEPAD : modes.get(0);
    }

    /**
     * @param needs per scheme, the capabilities it needs; null for a title
     *              without a declaration, which is admitted in the device's mode.
     */
    public static Admission admit(Map<String, List<String>> needs, Set<String> caps, String mode) {
        if (needs == null) return new Admission(true, mode, true, false, Collections.emptyMap());
        String[] order = TOUCH.equals(mode) ? new String[]{TOUCH, GAMEPAD} : new String[]{GAMEPAD, TOUCH};
        for (String scheme : order) {
            List<String> list = needs.get(scheme);
            if (list != null && missing(list, caps).isEmpty()) return new Admission(true, scheme, scheme.equals(mode), true, Collections.emptyMap());
        }
        Map<String, List<String>> misses = new LinkedHashMap<>();
        for (String scheme : SCHEMES) if (needs.containsKey(scheme)) misses.put(scheme, missing(needs.get(scheme), caps));
        return new Admission(false, null, false, true, misses);
    }

    private static List<String> missing(List<String> needs, Set<String> caps) {
        List<String> out = new ArrayList<>();
        for (String id : needs) if (!caps.contains(id)) out.add(id);
        return out;
    }

    private static String name(String id) {
        return switch (id) {
            case "input.buttons" -> "a controller";
            case "input.analog.left" -> "a left stick";
            case "input.analog.right" -> "a right stick";
            case "input.touch" -> "a touchscreen";
            case "input.touch.auxiliary" -> "a touch second screen";
            case "input.pointer" -> "a mouse";
            case "input.text" -> "a keyboard";
            case "display.auxiliary" -> "a second screen";
            default -> id;
        };
    }

    /** One scheme's misses in words, as capabilities.ts need() says them. */
    static String need(String scheme, List<String> missing) {
        List<String> parts = new ArrayList<>();
        if (GAMEPAD.equals(scheme) && !missing.contains("input.buttons")) {
            List<String> sticks = new ArrayList<>(), rest = new ArrayList<>();
            for (String id : missing) (id.startsWith("input.analog.") ? sticks : rest).add(id);
            if (sticks.size() == 2) parts.add("a controller with two sticks");
            else if (sticks.size() == 1) parts.add("a controller with " + name(sticks.get(0)));
            for (String id : rest) parts.add(name(id));
        } else for (String id : missing) parts.add(name(id));
        return String.join(" and ", parts);
    }

    /** The tile's badge, or "" when there is nothing to say. */
    public String badge() {
        if (ok) return preferred ? "" : TOUCH.equals(scheme) ? "Touch only" : "Controller only";
        boolean touchOnly = misses.containsKey(TOUCH) && !misses.containsKey(GAMEPAD);
        boolean padOnly = misses.containsKey(GAMEPAD) && !misses.containsKey(TOUCH);
        return touchOnly ? "Needs touch" : padOnly ? "Needs controller" : "Unavailable";
    }

    /** The sentence for a hint line, or "" when there is nothing to say. */
    public String detail() {
        if (ok) {
            if (preferred) return "";
            return TOUCH.equals(scheme) ? "Plays by touch · This title has no controller support"
                : "Plays with the controller · This title has no touch controls";
        }
        return "Not available on this device · " + reason();
    }

    /** The sentence's second half, for a line that already shows the badge or a disabled Play. */
    public String reason() {
        if (ok) return preferred ? "" : TOUCH.equals(scheme) ? "Plays by touch" : "Plays with the controller";
        List<String> needs = new ArrayList<>();
        for (Map.Entry<String, List<String>> e : misses.entrySet()) needs.add(need(e.getKey(), e.getValue()));
        return "Needs " + String.join(" or ", needs);
    }
}
