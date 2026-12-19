package dev.threert.play;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.*;

/** Admission on a JVM against the fixtures the TypeScript reads (catalog/test/admission.tsv). Run with assertions enabled. */
public final class AdmissionTest {
    static Map<String, List<String>> input(String column) {
        if (column.equals("-")) return null;
        Map<String, List<String>> out = new LinkedHashMap<>();
        for (String entry : column.split(" ")) {
            String[] parts = entry.split(":", -1);
            List<String> needs = new ArrayList<>();
            for (String id : parts[1].split(",")) if (!id.isEmpty()) needs.add(id);
            out.put(parts[0], needs);
        }
        return out;
    }

    static String expected(Admission a) {
        if (a.ok) return "ok " + a.scheme + (a.preferred ? "" : " fallback");
        StringBuilder s = new StringBuilder("no");
        for (Map.Entry<String, List<String>> e : a.misses.entrySet()) s.append(' ').append(e.getKey()).append(':').append(String.join(",", e.getValue()));
        return s.toString();
    }

    public static void main(String[] args) throws Exception {
        int n = 0;
        for (String line : Files.readAllLines(Path.of("../catalog/test/admission.tsv"))) {
            if (line.isEmpty() || line.startsWith("#")) continue;
            String[] c = line.split("\t");
            Set<String> caps = c[1].equals("-") ? Set.of() : new HashSet<>(Arrays.asList(c[1].split(",")));
            String got = expected(Admission.admit(input(c[0]), caps, c[2]));
            assert got.equals(c[3]) : line + " → " + got;
            n++;
        }
        assert n >= 10 : n;
        // The words match capabilities.ts notice().
        Admission touchOnly = Admission.admit(Map.of("touch", List.of("input.touch")), Set.of("input.buttons", "input.analog.left"), "gamepad");
        assert touchOnly.badge().equals("Needs touch") && touchOnly.detail().equals("Not available on this device · Needs a touchscreen") : touchOnly.detail();
        Map<String, List<String>> either = new LinkedHashMap<>();
        either.put("gamepad", List.of("input.buttons", "input.analog.right"));
        either.put("touch", List.of("input.touch"));
        Admission none = Admission.admit(either, Set.of("input.buttons"), "gamepad");
        assert none.badge().equals("Unavailable") : none.badge();
        assert none.detail().equals("Not available on this device · Needs a controller with a right stick or a touchscreen") : none.detail();
        Admission missingStick = Admission.admit(either, Set.of("input.buttons", "input.touch"), "gamepad");
        assert missingStick.badge().equals("Touch") : missingStick.badge();
        assert missingStick.detail().equals("Plays by touch · Controller mode needs a right stick") : missingStick.detail();
        Admission fallback = Admission.admit(Map.of("touch", List.of("input.touch")), Set.of("input.buttons", "input.touch"), "gamepad");
        assert fallback.badge().equals("Touch only") && fallback.detail().equals("Plays by touch · This title has no controller support");
        assert Admission.mode(Set.of("input.buttons", "input.touch"), "touch").equals("touch");
        assert Admission.mode(Set.of("input.buttons"), "touch").equals("gamepad");
        assert Admission.mode(Set.of("input.touch"), null).equals("touch");
        // A desktop: the keyboard is its own mode, and the words name it.
        assert Admission.modes(Set.of("input.pointer", "input.text", "input.buttons")).equals(List.of("gamepad", "keyboard"));
        Map<String, List<String>> desktop = new LinkedHashMap<>();
        desktop.put("gamepad", List.of("input.buttons"));
        desktop.put("keyboard", List.of("input.text", "input.pointer"));
        Admission phone = Admission.admit(desktop, Set.of("input.touch"), "touch");
        assert phone.badge().equals("Unavailable") && phone.detail().equals("Not available on this device · Needs a controller or a keyboard and a mouse") : phone.detail();
        Admission typed = Admission.admit(desktop, Set.of("input.touch", "input.text", "input.pointer"), "touch");
        assert typed.badge().equals("Keyboard only") && typed.detail().equals("Plays with a keyboard and mouse · This title has no touch controls") : typed.detail();
        Admission pad = Admission.admit(Map.of("gamepad", List.of("input.buttons")), Set.of("input.buttons", "input.pointer", "input.text"), "keyboard");
        assert pad.badge().equals("Controller only") && pad.detail().equals("Plays with the controller · This title has no keyboard controls") : pad.detail();
        System.out.println("AdmissionTest passed (" + n + " fixtures)");
    }
}
