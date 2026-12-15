package dev.threert.play;

import android.content.Context;
import org.json.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.Locale;

final class Support {
    static final String TAG = "ThreeRT";
    // Some handheld firmware suppresses INFO including logcat output for the test UID.
    static volatile boolean verbose;
    static void trace(String message){if(verbose)android.util.Log.e(TAG,message);}
    static JSONObject json(Object... fields) {
        JSONObject o = new JSONObject();
        try {
            for (int i = 0; i < fields.length; i += 2) o.put((String)fields[i], fields[i+1]);
        } catch (JSONException e) { throw new IllegalArgumentException(e); }
        return o;
    }
    static JSONObject parse(String raw) {
        try { return new JSONObject(raw); }
        catch (JSONException e) { throw new IllegalArgumentException(e); }
    }
    static void put(JSONObject o, String key, Object value) {
        try { o.put(key, value); }
        catch (JSONException e) { throw new IllegalArgumentException(e); }
    }
    static byte[] bytes(InputStream raw, int max) throws IOException {
        try (InputStream stream=raw; ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buf = new byte[32*1024];
            for (int n; (n=stream.read(buf)) != -1;) {
                if (out.size()+n>max) throw new IOException("File exceeds resource budget");
                out.write(buf,0,n);
            }
            return out.toByteArray();
        }
    }
    static byte[] asset(Context c, String name) {
        try { return bytes(c.getAssets().open(name), 24 << 20); }
        catch (IOException e) { throw new IllegalStateException("Missing "+name,e); }
    }
    static String text(Context c, String name) {
        return new String(asset(c,name), StandardCharsets.UTF_8);
    }
    static String sha256(byte[] b) {
        try {
            StringBuilder out = new StringBuilder(64);
            for (byte v : java.security.MessageDigest.getInstance("SHA-256").digest(b))
                out.append(String.format(Locale.ROOT, "%02x", v & 255));
            return out.toString();
        } catch (Exception e) { throw new IllegalStateException(e); }
    }
}
