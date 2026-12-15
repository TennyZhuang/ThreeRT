package dev.threert.play.menu;

import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.regex.*;

/**
 * Finds the keyboard keys a desktop page reads, from its source text. Pages
 * compare KeyboardEvent.code with string literals ("KeyE", "Digit1",
 * "ShiftLeft") or KeyboardEvent.key with a single character. A literal only
 * counts when the file also touches a key event property.
 */
final class KeyScan {
    private KeyScan() {}
    private static final Pattern CODE = Pattern.compile(
        "[\"'`](Key[A-Z]|Digit[0-9]|Space|Enter|Escape|Tab|Backspace|ShiftLeft|ShiftRight|ControlLeft|AltLeft|"
        + "Arrow(?:Up|Down|Left|Right)|F[1-9]|F1[0-2])[\"'`]");
    private static final Pattern KEY = Pattern.compile(
        "\\.key(?:\\.toLowerCase\\(\\))?\\s*[!=]==?\\s*[\"']([A-Za-z0-9 ])[\"']|[\"']([A-Za-z0-9 ])[\"']\\s*[!=]==?\\s*\\w+\\.key\\b");
    private static final Pattern NAMED = Pattern.compile("\\.key\\s*[!=]==?\\s*[\"'](Escape|Enter|Shift|Tab|Control|Alt)[\"']");

    static List<String> scan(byte[] body) {
        String s = new String(body, StandardCharsets.UTF_8);
        if (!s.contains(".code") && !s.contains(".key") && !s.contains("keydown") && !s.contains("keyup")) return List.of();
        LinkedHashMap<String, Integer> count = new LinkedHashMap<>();
        Matcher m = CODE.matcher(s);
        while (m.find()) count.merge(m.group(1), 1, Integer::sum);
        m = KEY.matcher(s);
        while (m.find()) {
            String c = m.group(1) != null ? m.group(1) : m.group(2);
            count.merge(code(c), 1, Integer::sum);
        }
        m = NAMED.matcher(s);
        while (m.find()) count.merge(switch (m.group(1)) {
            case "Shift" -> "ShiftLeft";
            case "Control" -> "ControlLeft";
            case "Alt" -> "AltLeft";
            default -> m.group(1);
        }, 1, Integer::sum);
        ArrayList<String> out = new ArrayList<>(count.keySet());
        out.sort(Comparator.comparingInt(KeyScan::rank).thenComparing(Comparator.naturalOrder()));
        return out;
    }

    private static String code(String c) {
        if (c.equals(" ")) return "Space";
        char ch = Character.toUpperCase(c.charAt(0));
        return Character.isDigit(ch) ? "Digit" + ch : "Key" + ch;
    }

    /** Letters, then digits, then modifiers and named keys, arrows last. */
    static int rank(String k) {
        if (k.startsWith("Key")) return 0;
        if (k.startsWith("Digit")) return 1;
        if (k.matches("F[0-9]+")) return 2;
        if (k.startsWith("Arrow")) return 4;
        return 3;
    }
}
