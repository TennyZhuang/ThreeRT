package dev.threert.play;

public final class GraphicsModeTest {
    public static void main(String[] args) {
        assert GraphicsMode.values().length == 3;
        String[] keys = {"auto", "quality", "performance"};
        int[] budgets = {0, 30, 60};
        for (GraphicsMode mode : GraphicsMode.values()) {
            assert keys[mode.ordinal()].equals(mode.key);
            assert GraphicsMode.restore(mode.key) == mode;
            assert GraphicsMode.baseline(mode.key) == mode;
            assert mode.target == budgets[mode.ordinal()];
            assert !mode.label.matches(".*[0-9].*");
            assert !mode.description.matches(".*[0-9].*");
        }
        assert GraphicsMode.restore(null) == GraphicsMode.AUTO;
        assert GraphicsMode.restore("unknown") == GraphicsMode.AUTO;
        assert GraphicsMode.restore("original") == GraphicsMode.QUALITY;
        assert GraphicsMode.restore("pace30") == GraphicsMode.QUALITY;
        assert GraphicsMode.restore("pace60") == GraphicsMode.PERFORMANCE;
        assert GraphicsMode.baseline("pace30") == GraphicsMode.QUALITY;
        assert GraphicsMode.baseline("pace60") == GraphicsMode.PERFORMANCE;
        assert GraphicsMode.baseline("generic") == GraphicsMode.AUTO;
        assert GraphicsMode.baseline("original") == null;
        assert GraphicsMode.baseline(null) == null;
        assert GraphicsMode.preset(null).equals("mobile");
        assert GraphicsMode.preset("unknown").equals("mobile");
        assert GraphicsMode.preset("rapid").equals("rapid");
        System.out.println("GraphicsMode tests passed");
    }
}
