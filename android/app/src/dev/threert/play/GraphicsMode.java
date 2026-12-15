package dev.threert.play;

/** Persist a player preference. Pacing targets are internal render budgets. */
public enum GraphicsMode {
    AUTO("auto", "Auto", "Recommended. Uses game tuning when available and adapts as you play.", 0),
    QUALITY("quality", "Quality", "Keeps more detail in scenery and effects.", 30),
    PERFORMANCE("performance", "Performance", "Favors smoother motion by reducing visual detail.", 60);

    public final String key, label, description;
    final int target;

    GraphicsMode(String key, String label, String description, int target) {
        this.key = key;
        this.label = label;
        this.description = description;
        this.target = target;
    }

    public static GraphicsMode restore(String value) {
        if (value == null) return AUTO;
        return switch (value) {
            case "quality", "pace30", "original" -> QUALITY;
            case "performance", "pace60" -> PERFORMANCE;
            default -> AUTO;
        };
    }

    /** Direct developer launches also support the original benchmark identifiers. */
    static GraphicsMode baseline(String id) {
        if (id == null) return null;
        return switch (id) {
            case "auto", "generic" -> AUTO;
            case "pace30", "quality" -> QUALITY;
            case "pace60", "performance" -> PERFORMANCE;
            default -> null;
        };
    }

    static String preset(String configured) {
        return "rapid".equals(configured) ? "rapid" : "mobile";
    }
}
