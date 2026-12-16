package dev.threert.play;

import android.content.res.AssetManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import java.io.InputStream;
import org.json.JSONObject;

/**
 * What shows while a game starts, from its threert.json `splash` (catalog
 * record or app.json): by default the turning ThreeRT mark on ThreeRT's dark;
 * otherwise the publisher's image on their colour, or only the colour, so the
 * game's first frame can be its own splash. Nothing of ThreeRT's is drawn over
 * a publisher's splash.
 */
final class Splash {
    static final int THREERT = 0xff0a0d12;
    final int background;
    /** The publisher's image, or null. */
    final Bitmap image;
    final boolean cover;
    /** The default: the ThreeRT mark. */
    final boolean mark;

    private Splash(int background, Bitmap image, boolean cover, boolean mark) {
        this.background = background;
        this.image = image;
        this.cover = cover;
        this.mark = mark;
    }

    static int background(JSONObject game) {
        JSONObject s = game == null ? null : game.optJSONObject("splash");
        if (s == null) return THREERT;
        try { return Color.parseColor(s.optString("background", "#000000")); }
        catch (IllegalArgumentException e) { return 0xff000000; }
    }

    /** The splash for a catalog title or a packaged game. Its image path is inside the APK's assets. */
    static Splash of(AssetManager assets, JSONObject game, int maxWidth, int maxHeight) {
        JSONObject s = game == null ? null : game.optJSONObject("splash");
        if (s == null) return new Splash(THREERT, null, false, true);
        Bitmap image = null;
        String path = s.optString("image", "");
        if (!path.isEmpty()) image = decode(assets, path, maxWidth, maxHeight);
        return new Splash(background(game), image, "cover".equals(s.optString("fit")), false);
    }

    /** Decodes at no more than twice the screen in each direction. */
    private static Bitmap decode(AssetManager assets, String path, int maxWidth, int maxHeight) {
        try {
            BitmapFactory.Options bounds = new BitmapFactory.Options();
            bounds.inJustDecodeBounds = true;
            try (InputStream in = assets.open(path)) { BitmapFactory.decodeStream(in, null, bounds); }
            BitmapFactory.Options o = new BitmapFactory.Options();
            o.inSampleSize = 1;
            while (bounds.outWidth / (o.inSampleSize * 2) >= Math.max(1, maxWidth) && bounds.outHeight / (o.inSampleSize * 2) >= Math.max(1, maxHeight))
                o.inSampleSize *= 2;
            try (InputStream in = assets.open(path)) { return BitmapFactory.decodeStream(in, null, o); }
        } catch (Exception e) {
            return null;
        }
    }
}
