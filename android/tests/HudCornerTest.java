package dev.threert.play.menu;

import java.util.function.ToDoubleFunction;

public final class HudCornerTest {
    public static void main(String[] args) {
        for (float d : new float[]{1, 1.5f, 2, 2.625f, 3.5f}) {
            int margin = Math.round(10 * d);
            int handle = margin + Math.round(52 * d);
            assert HudCorner.inset(margin, d, false, text -> { throw new AssertionError(text); }) == handle;
            // Vary the widest text. A locked "RT On" takes more space than the same label without the mark.
            for (String widest : new String[]{"Raster", "RT On", "RT Off"}) {
                ToDoubleFunction<String> font = label -> d * (widest.equals(label) ? 70.5f : 28.25f);
                int reserved = HudCorner.inset(margin, d, true, font);
                int pill = Math.round(d * (44 + 70.5f + (widest.equals("RT Off") ? 0 : 20)));
                assert reserved == handle + Math.round(10 * d) + pill : widest;
                // The reservation also covers the smaller unmarked On state.
                assert reserved >= handle + Math.round(10 * d) +
                    HudCorner.pillWidth(d, true, (float) font.applyAsDouble("RT On"), false);
            }
        }
        // A 960 x 540 phone at 1.5x, with 60 px of text in the Raster pill.
        assert HudCorner.inset(15, 1.5f, true, text -> 60) == 264;
        assert HudCorner.inset(15, 1.5f, false, text -> 60) == 93;
        System.out.println("HudCornerTest passed");
    }
}
