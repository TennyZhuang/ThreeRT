package dev.threert.play;

import android.graphics.*;

/**
 * The ThreeRT mark as it plays at the end of threert.dev (site/index.html,
 * site/js/mark.js): the mesh triangle, the path of light inside it with a
 * glint running round, and every turn the path sliding a third of the way
 * round the mesh (for a moment the path is the mesh), leaving afterimages that
 * catch up when it stops. The default splash while a game starts.
 *
 * Drawn in the site's 64-unit box, with the site's timing: a 1.7 s turn, ten
 * afterimages each 3.4 % of a turn behind, a 2.4 s glint.
 */
final class Mark {
    static final int EMBER = 0xffff6a13, TUNGSTEN = 0xffffb454, FILAMENT = 0xffffebc4, BONE = 0xffece8e1;
    /** The mesh: bottom, top left, right. */
    private static final float[][] MESH = {{18.39f, 59.5f}, {4.78f, 4.5f}, {59.22f, 20.21f}};
    private static final float TURN_MS = 1700, LAG = .034f, PULSE_MS = 2400, REST = .25f;
    private static final int GHOSTS = 10;

    private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Path mesh = new Path(), path = new Path();
    private final PathMeasure measure = new PathMeasure();
    private final Shader light = new LinearGradient(11.59f, 32, 32, 12.36f,
        new int[]{EMBER, TUNGSTEN, FILAMENT}, new float[]{0, .5f, 1}, Shader.TileMode.CLAMP);

    Mark() {
        paint.setStrokeJoin(Paint.Join.ROUND);
        paint.setStrokeCap(Paint.Cap.ROUND);
        inscribed(mesh, 0);
    }

    private static float ease(float t) { return t < .5f ? 4 * t * t * t : 1 - (float) Math.pow(-2 * t + 2, 3) / 2; }
    private static float clamp(float t) { return Math.max(0, Math.min(1, t)); }

    /** The triangle inscribed in the mesh whose corners have each gone `u` of the way along their edge
     *  (0.5: the path of light at rest; 1: the mesh itself; 1.5: the path again, a third of a turn on). */
    private static void inscribed(Path out, float u) {
        out.rewind();
        for (int k = 0; k < 3; k++) {
            float s = (k + u) % 3;
            int i = (int) s;
            float f = s - i;
            float[] a = MESH[i], b = MESH[(i + 1) % 3];
            float x = a[0] + (b[0] - a[0]) * f, y = a[1] + (b[1] - a[1]) * f;
            if (k == 0) out.moveTo(x, y); else out.lineTo(x, y);
        }
        out.close();
    }

    /** Draws the mark `size` wide, centred at (cx, cy), `ms` after it appeared, at `opacity`. */
    void draw(Canvas c, float cx, float cy, float size, long ms, float opacity) {
        c.save();
        c.translate(cx - size / 2, cy - size / 2);
        c.scale(size / 64, size / 64);
        // One turn, its afterimages catching up, a breath, then the next.
        float period = TURN_MS * (1 + GHOSTS * LAG + REST);
        float tau = (ms % (long) period) / TURN_MS;
        float e = ease(clamp(tau)), lit = (float) Math.sin(Math.PI * clamp(tau));

        paint.setShader(null);
        paint.setStyle(Paint.Style.STROKE);
        paint.setStrokeWidth(2);
        paint.setColor(BONE);
        paint.setAlpha(Math.round(255 * .9f * opacity));
        c.drawPath(mesh, paint);

        paint.setShader(light);
        paint.setStrokeWidth(1.08f);
        for (int k = 0; k < GHOSTS; k++) {
            float ek = ease(clamp(tau - (k + 1) * LAG));
            if (e - ek < .003f) continue;
            inscribed(path, .5f + ek);
            paint.setAlpha(Math.round(255 * .6f * (float) Math.pow(1 - (float) k / GHOSTS, 1.5) * opacity));
            c.drawPath(path, paint);
        }

        // The path: faint at rest, lit while it turns.
        float alpha = (.45f + .55f * Math.min(1, lit * 1.6f)) * opacity;
        inscribed(path, .5f + e);
        paint.setStyle(Paint.Style.FILL);
        paint.setAlpha(Math.round(255 * .1f * alpha));
        c.drawPath(path, paint);
        paint.setStyle(Paint.Style.STROKE);
        paint.setStrokeWidth(1.8f);
        paint.setAlpha(Math.round(255 * alpha));
        c.drawPath(path, paint);

        // The glint: a short dash running round the path, soft as the site's blur.
        measure.setPath(path, false);
        float length = measure.getLength(), f = (ms % (long) PULSE_MS) / PULSE_MS;
        paint.setShader(null);
        paint.setColor(FILAMENT);
        paint.setPathEffect(new DashPathEffect(new float[]{length * .09f, length * .91f}, length * (1 - f)));
        float[][] glow = {{7.6f, .12f}, {5f, .22f}, {3.2f, .4f}, {1.6f, .7f}};
        for (float[] g : glow) {
            paint.setStrokeWidth(g[0]);
            paint.setAlpha(Math.round(255 * g[1] * opacity));
            c.drawPath(path, paint);
        }
        paint.setPathEffect(null);
        c.restore();
    }
}
