package dev.threert.fast;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.LinearGradient;
import android.graphics.Matrix;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RadialGradient;
import android.graphics.RectF;
import android.graphics.Shader;
import android.graphics.Typeface;
import android.text.Layout;
import android.text.StaticLayout;
import android.text.TextPaint;
import android.os.Bundle;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.Process;
import android.util.Log;
import android.view.Choreographer;
import android.view.InputDevice;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.Surface;
import android.view.SurfaceHolder;
import android.view.SurfaceView;
import android.view.View;
import android.view.WindowManager;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.InetSocketAddress;
import java.net.Proxy;
import java.net.Socket;
import java.net.URL;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.security.MessageDigest;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

public class MainActivity extends Activity implements SurfaceHolder.Callback, Choreographer.FrameCallback {
    private static final String TAG = "ThreeRTFast";

    static {
        try { System.loadLibrary("c++_shared"); } catch (Throwable ignored) {}
        System.loadLibrary("jsc");
        System.loadLibrary("threert_fast");
    }

    private SurfaceView surfaceView;
    private HandlerThread engineThread;
    private Handler engineHandler;
    private ExecutorService ioPool;
    private File cacheDir;

    private final AtomicBoolean engineReady = new AtomicBoolean(false);
    private final AtomicInteger queuedTicks = new AtomicInteger(0);
    private volatile boolean resumed = false;

    private String initialGame = "";
    private boolean autoPlay = false;
    private int resTier = 0;

    // Reusable HUD bitmap (960x540 max for crisp low-bandwidth 2D HUD)
    private Bitmap hudBitmap;
    private byte[] hudBuf;

    // Native entry points
    private native boolean nativeInit(Surface surface, int width, int height, String initialGame, boolean autoPlay, int resTier);
    private native void nativeResize(int width, int height);
    private native void nativeTick(double vsyncMs);
    private native void nativeResolveFetch(int reqId, int status, String contentType, byte[] body, String errorMsg);
    private native void nativeResolveImage(int reqId, int width, int height, byte[] rgba);
    private native void nativeInputEvent(String json);
    private native void nativeDestroy();

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        hideSystemUi();

        parseIntent(getIntent());

        cacheDir = new File(getCacheDir(), "http_cache");
        //noinspection ResultOfMethodCallIgnored
        cacheDir.mkdirs();

        ioPool = Executors.newFixedThreadPool(6);
        engineThread = new HandlerThread("ThreeRTFastEngine", Process.THREAD_PRIORITY_URGENT_DISPLAY);
        engineThread.start();
        engineHandler = new Handler(engineThread.getLooper());

        surfaceView = new SurfaceView(this);
        surfaceView.setFocusable(true);
        surfaceView.setFocusableInTouchMode(true);
        surfaceView.getHolder().addCallback(this);
        setContentView(surfaceView);
        surfaceView.requestFocus();
    }

    private void parseIntent(Intent intent) {
        if (intent == null) return;
        String g = intent.getStringExtra("game");
        if (g != null) initialGame = g.trim();
        autoPlay = intent.getBooleanExtra("auto_play", false);
        resTier = intent.getIntExtra("res_tier", 0);
    }

    private void hideSystemUi() {
        View decor = getWindow().getDecorView();
        decor.setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                        | View.SYSTEM_UI_FLAG_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                        | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
        );
    }

    @Override
    protected void onResume() {
        super.onResume();
        hideSystemUi();
        resumed = true;
        Choreographer.getInstance().postFrameCallback(this);
    }

    @Override
    protected void onPause() {
        resumed = false;
        Choreographer.getInstance().removeFrameCallback(this);
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        resumed = false;
        Choreographer.getInstance().removeFrameCallback(this);
        if (engineHandler != null) {
            final AtomicBoolean done = new AtomicBoolean(false);
            engineHandler.post(() -> {
                if (engineReady.getAndSet(false)) {
                    nativeDestroy();
                }
                done.set(true);
            });
            long t0 = System.currentTimeMillis();
            while (!done.get() && System.currentTimeMillis() - t0 < 1500) {
                try { Thread.sleep(10); } catch (InterruptedException ignored) {}
            }
            engineThread.quitSafely();
        }
        if (ioPool != null) ioPool.shutdownNow();
        super.onDestroy();
    }

    // -----------------------------------------------------------------------
    // SurfaceHolder.Callback
    // -----------------------------------------------------------------------
    @Override
    public void surfaceCreated(SurfaceHolder holder) {
        final Surface s = holder.getSurface();
        final int w = Math.max(surfaceView.getWidth(), 1280);
        final int h = Math.max(surfaceView.getHeight(), 720);
        engineHandler.post(() -> {
            if (!engineReady.get()) {
                boolean ok = nativeInit(s, w, h, initialGame, autoPlay, resTier);
                engineReady.set(ok);
                Log.i(TAG, "nativeInit=" + ok + " game=" + initialGame + " auto=" + autoPlay + " size=" + w + "x" + h);
            }
        });
    }

    @Override
    public void surfaceChanged(SurfaceHolder holder, int format, int width, int height) {
        engineHandler.post(() -> {
            if (engineReady.get()) {
                nativeResize(width, height);
            }
        });
    }

    @Override
    public void surfaceDestroyed(SurfaceHolder holder) {
        engineHandler.post(() -> {
            if (engineReady.getAndSet(false)) {
                nativeDestroy();
            }
        });
    }

    // -----------------------------------------------------------------------
    // Choreographer 60Hz VSync Driver
    // -----------------------------------------------------------------------
    @Override
    public void doFrame(long frameTimeNanos) {
        if (!resumed) return;
        Choreographer.getInstance().postFrameCallback(this);
        if (!engineReady.get()) return;
        // Allow up to 1 frame in-flight + 1 queued so a 0.2ms jitter never drops a full 16.67ms vsync slot
        if (queuedTicks.get() < 2) {
            queuedTicks.incrementAndGet();
            final double ms = frameTimeNanos / 1_000_000.0;
            engineHandler.post(() -> {
                try {
                    if (engineReady.get()) {
                        nativeTick(ms);
                    }
                } finally {
                    queuedTicks.decrementAndGet();
                }
            });
        }
    }

    // -----------------------------------------------------------------------
    // Input (Retroid Pocket Duo Gamepad + Touch)
    // -----------------------------------------------------------------------
    @Override
    public boolean onTouchEvent(MotionEvent event) {
        int action = event.getActionMasked();
        int idx = event.getActionIndex();
        int id = event.getPointerId(idx);
        float x = event.getX(idx) / Math.max(surfaceView.getWidth(), 1);
        float y = event.getY(idx) / Math.max(surfaceView.getHeight(), 1);
        String type;
        switch (action) {
            case MotionEvent.ACTION_DOWN:
            case MotionEvent.ACTION_POINTER_DOWN: type = "down"; break;
            case MotionEvent.ACTION_MOVE: type = "move"; break;
            case MotionEvent.ACTION_UP:
            case MotionEvent.ACTION_POINTER_UP:
            case MotionEvent.ACTION_CANCEL: type = "up"; break;
            default: return true;
        }
        sendInput("{\"t\":\"touch\",\"a\":\"" + type + "\",\"id\":" + id + ",\"x\":" + x + ",\"y\":" + y + "}");
        return true;
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (keyCode == KeyEvent.KEYCODE_VOLUME_UP || keyCode == KeyEvent.KEYCODE_VOLUME_DOWN) {
            return super.onKeyDown(keyCode, event);
        }
        String btn = mapKeyCode(keyCode);
        if (btn != null) {
            if (event.getRepeatCount() == 0) {
                sendInput("{\"t\":\"pad\",\"a\":\"down\",\"b\":\"" + btn + "\"}");
            }
            return true;
        }
        return super.onKeyDown(keyCode, event);
    }

    @Override
    public boolean onKeyUp(int keyCode, KeyEvent event) {
        String btn = mapKeyCode(keyCode);
        if (btn != null) {
            sendInput("{\"t\":\"pad\",\"a\":\"up\",\"b\":\"" + btn + "\"}");
            return true;
        }
        return super.onKeyUp(keyCode, event);
    }

    @Override
    public boolean onGenericMotionEvent(MotionEvent event) {
        if ((event.getSource() & InputDevice.SOURCE_JOYSTICK) != 0 && event.getAction() == MotionEvent.ACTION_MOVE) {
            float lx = deadzone(event.getAxisValue(MotionEvent.AXIS_X));
            float ly = deadzone(event.getAxisValue(MotionEvent.AXIS_Y));
            float rx = deadzone(event.getAxisValue(MotionEvent.AXIS_Z));
            float ry = deadzone(event.getAxisValue(MotionEvent.AXIS_RZ));
            float lt = Math.max(event.getAxisValue(MotionEvent.AXIS_LTRIGGER), event.getAxisValue(MotionEvent.AXIS_BRAKE));
            float rt = Math.max(event.getAxisValue(MotionEvent.AXIS_RTRIGGER), event.getAxisValue(MotionEvent.AXIS_GAS));
            float hx = event.getAxisValue(MotionEvent.AXIS_HAT_X);
            float hy = event.getAxisValue(MotionEvent.AXIS_HAT_Y);
            sendInput("{\"t\":\"axes\",\"lx\":" + lx + ",\"ly\":" + ly + ",\"rx\":" + rx + ",\"ry\":" + ry
                    + ",\"lt\":" + lt + ",\"rt\":" + rt + ",\"hx\":" + hx + ",\"hy\":" + hy + "}");
            return true;
        }
        return super.onGenericMotionEvent(event);
    }

    private float deadzone(float v) {
        return Math.abs(v) < 0.12f ? 0f : v;
    }

    private String mapKeyCode(int code) {
        switch (code) {
            case KeyEvent.KEYCODE_BUTTON_A:
            case KeyEvent.KEYCODE_ENTER:
            case KeyEvent.KEYCODE_SPACE: return "a";
            case KeyEvent.KEYCODE_BUTTON_B:
            case KeyEvent.KEYCODE_BACK:
            case KeyEvent.KEYCODE_ESCAPE: return "b";
            case KeyEvent.KEYCODE_BUTTON_X: return "x";
            case KeyEvent.KEYCODE_BUTTON_Y: return "y";
            case KeyEvent.KEYCODE_BUTTON_L1: return "l1";
            case KeyEvent.KEYCODE_BUTTON_R1: return "r1";
            case KeyEvent.KEYCODE_BUTTON_L2: return "l2";
            case KeyEvent.KEYCODE_BUTTON_R2: return "r2";
            case KeyEvent.KEYCODE_BUTTON_START: return "start";
            case KeyEvent.KEYCODE_BUTTON_SELECT: return "select";
            case KeyEvent.KEYCODE_DPAD_UP: return "up";
            case KeyEvent.KEYCODE_DPAD_DOWN: return "down";
            case KeyEvent.KEYCODE_DPAD_LEFT: return "left";
            case KeyEvent.KEYCODE_DPAD_RIGHT: return "right";
            default: return null;
        }
    }

    private void sendInput(final String json) {
        if (!engineReady.get()) return;
        engineHandler.post(() -> {
            if (engineReady.get()) {
                nativeInputEvent(json);
            }
        });
    }

    // -----------------------------------------------------------------------
    // Callbacks invoked from Rust via JNI
    // -----------------------------------------------------------------------

    public byte[] readAssetBytes(String path) {
        try (InputStream is = getAssets().open(path)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            int n;
            while ((n = is.read(buf)) > 0) out.write(buf, 0, n);
            return out.toByteArray();
        } catch (Throwable e) {
            Log.w(TAG, "readAssetBytes failed: " + path + " -> " + e.getMessage());
            return null;
        }
    }

    public void startFetchAsync(final int reqId, final String urlStr) {
        ioPool.execute(() -> {
            try {
                // Local disk cache keyed by SHA-256 of canonical URL (strip ?v=<timestamp> cache busters on .meshy.art)
                String cacheUrl = urlStr;
                if (cacheUrl.contains(".meshy.art/")) {
                    cacheUrl = cacheUrl.replaceAll("[?&]v=\\d+", "");
                }
                String key = sha256Hex(cacheUrl);
                File cached = new File(cacheDir, key);
                File cachedMeta = new File(cacheDir, key + ".ct");
                if (cached.exists() && cached.length() > 0) {
                    byte[] data = readFileBytes(cached);
                    String ct = cachedMeta.exists() ? new String(readFileBytes(cachedMeta), "UTF-8") : guessContentType(urlStr);
                    deliverFetch(reqId, 200, ct, data, "");
                    return;
                }

                Throwable lastErr = null;
                for (int attempt = 0; attempt < 3; attempt++) {
                    HttpURLConnection conn = null;
                    try {
                        // On retry 2, fall back to direct/alternate connection in case proxy dropped!
                        Proxy proxy = (attempt < 2) ? detectLocalProxy(attempt > 0) : null;
                        if (proxy != null) {
                            conn = (HttpURLConnection) new URL(urlStr).openConnection(proxy);
                        } else {
                            conn = (HttpURLConnection) new URL(urlStr).openConnection();
                        }
                        conn.setConnectTimeout(15000);
                        conn.setReadTimeout(45000);
                        conn.setInstanceFollowRedirects(true);
                        conn.setRequestProperty("User-Agent", "curl/8.7.1");
                        int code = conn.getResponseCode();
                        String ct = conn.getContentType();
                        if (ct == null) ct = guessContentType(urlStr);
                        InputStream is = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
                        ByteArrayOutputStream out = new ByteArrayOutputStream();
                        if (is != null) {
                            byte[] buf = new byte[32768];
                            int n;
                            while ((n = is.read(buf)) > 0) out.write(buf, 0, n);
                            is.close();
                        }
                        conn.disconnect();
                        byte[] body = out.toByteArray();
                        if (code == 200 && body.length > 0) {
                            File tmp = new File(cacheDir, key + ".tmp." + reqId);
                            try (FileOutputStream fos = new FileOutputStream(tmp)) { fos.write(body); }
                            //noinspection ResultOfMethodCallIgnored
                            tmp.renameTo(cached);
                            try (FileOutputStream fos = new FileOutputStream(cachedMeta)) { fos.write(ct.getBytes("UTF-8")); }
                        }
                        deliverFetch(reqId, code, ct, body, "");
                        return;
                    } catch (Throwable e) {
                        lastErr = e;
                        if (conn != null) try { conn.disconnect(); } catch (Throwable ignored) {}
                        Log.w(TAG, "fetch attempt " + (attempt + 1) + " failed " + urlStr + ": " + e);
                        try { Thread.sleep(250L * (attempt + 1)); } catch (InterruptedException ignored) {}
                    }
                }
                Log.e(TAG, "fetch failed permanently " + urlStr + ": " + lastErr);
                deliverFetch(reqId, 0, "", new byte[0], String.valueOf(lastErr));
            } catch (Throwable e) {
                Log.w(TAG, "fetch failed " + urlStr + ": " + e);
                deliverFetch(reqId, 0, "", new byte[0], String.valueOf(e));
            }
        });
    }

    private void deliverFetch(int reqId, int status, String ct, byte[] body, String err) {
        engineHandler.post(() -> {
            if (engineReady.get()) {
                nativeResolveFetch(reqId, status, ct, body, err);
            }
        });
    }

    public void startDecodeImageAsync(final int reqId, final byte[] encoded, final int maxDim) {
        ioPool.execute(() -> {
            try {
                int cap = maxDim > 0 ? maxDim : 512;
                BitmapFactory.Options bounds = new BitmapFactory.Options();
                bounds.inJustDecodeBounds = true;
                BitmapFactory.decodeByteArray(encoded, 0, encoded.length, bounds);
                int sample = 1;
                int bw = Math.max(bounds.outWidth, 1);
                int bh = Math.max(bounds.outHeight, 1);
                while ((bw / sample) > cap * 2 || (bh / sample) > cap * 2) {
                    sample *= 2;
                }
                BitmapFactory.Options opts = new BitmapFactory.Options();
                opts.inSampleSize = sample;
                opts.inPreferredConfig = Bitmap.Config.ARGB_8888;
                Bitmap bmp = BitmapFactory.decodeByteArray(encoded, 0, encoded.length, opts);
                if (bmp == null) {
                    deliverImage(reqId, 0, 0, new byte[0]);
                    return;
                }
                if (bmp.getWidth() > cap || bmp.getHeight() > cap) {
                    float scale = Math.min((float) cap / bmp.getWidth(), (float) cap / bmp.getHeight());
                    int nw = Math.max(1, Math.round(bmp.getWidth() * scale));
                    int nh = Math.max(1, Math.round(bmp.getHeight() * scale));
                    Bitmap scaled = Bitmap.createScaledBitmap(bmp, nw, nh, true);
                    bmp.recycle();
                    bmp = scaled;
                }
                if (bmp.getConfig() != Bitmap.Config.ARGB_8888) {
                    Bitmap conv = bmp.copy(Bitmap.Config.ARGB_8888, false);
                    bmp.recycle();
                    bmp = conv;
                }
                int w = bmp.getWidth();
                int h = bmp.getHeight();
                ByteBuffer bb = ByteBuffer.allocate(w * h * 4);
                bmp.copyPixelsToBuffer(bb);
                bmp.recycle();
                deliverImage(reqId, w, h, bb.array());
            } catch (Throwable e) {
                Log.w(TAG, "decodeImage failed: " + e);
                deliverImage(reqId, 0, 0, new byte[0]);
            }
        });
    }

    private void deliverImage(int reqId, int w, int h, byte[] rgba) {
        engineHandler.post(() -> {
            if (engineReady.get()) {
                nativeResolveImage(reqId, w, h, rgba);
            }
        });
    }

    /** Render lightweight 2D native HUD overlay to RGBA bitmap (prefixed with 8-byte LE w,h). */
    public byte[] renderHudBitmap(String jsonCmds) {
        try {
            JSONObject obj = new JSONObject(jsonCmds);
            int w = Math.max(320, Math.min(obj.optInt("w", 960), 1280));
            int h = Math.max(180, Math.min(obj.optInt("h", 540), 720));
            if (hudBitmap == null || hudBitmap.getWidth() != w || hudBitmap.getHeight() != h) {
                if (hudBitmap != null) hudBitmap.recycle();
                hudBitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
                hudBuf = new byte[8 + w * h * 4];
            }
            hudBitmap.eraseColor(Color.TRANSPARENT);
            Canvas c = new Canvas(hudBitmap);
            Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
            p.setTypeface(Typeface.create(Typeface.SANS_SERIF, Typeface.NORMAL));

            JSONArray ops = obj.optJSONArray("ops");
            if (ops != null) {
                for (int i = 0; i < ops.length(); i++) {
                    JSONObject op = ops.optJSONObject(i);
                    if (op == null) continue;
                    String kind = op.optString("k", "");
                    if ("rect".equals(kind)) {
                        float x = (float) op.optDouble("x", 0) * w;
                        float y = (float) op.optDouble("y", 0) * h;
                        float rw = (float) op.optDouble("w", 0) * w;
                        float rh = (float) op.optDouble("h", 0) * h;
                        float r = (float) op.optDouble("r", 0) * h;
                        p.setStyle(Paint.Style.FILL);
                        p.setColor(parseColor(op.optString("c", "#aa000000")));
                        c.drawRoundRect(new RectF(x, y, x + rw, y + rh), r, r, p);
                        String stroke = op.optString("sc", "");
                        if (!stroke.isEmpty()) {
                            p.setStyle(Paint.Style.STROKE);
                            p.setStrokeWidth(Math.max(1.5f, (float) op.optDouble("sw", 2.0)));
                            p.setColor(parseColor(stroke));
                            c.drawRoundRect(new RectF(x, y, x + rw, y + rh), r, r, p);
                        }
                    } else if ("text".equals(kind)) {
                        float x = (float) op.optDouble("x", 0) * w;
                        float y = (float) op.optDouble("y", 0) * h;
                        float sz = (float) op.optDouble("s", 0.032) * h;
                        p.setStyle(Paint.Style.FILL);
                        p.setTextSize(Math.max(11f, sz));
                        p.setFakeBoldText(op.optBoolean("b", false));
                        String align = op.optString("a", "left");
                        p.setTextAlign("center".equals(align) ? Paint.Align.CENTER : ("right".equals(align) ? Paint.Align.RIGHT : Paint.Align.LEFT));
                        String txt = op.optString("t", "");
                        // Subtle shadow for legibility over 3D scenes
                        p.setColor(0xBB000000);
                        c.drawText(txt, x + 1.5f, y + 1.5f, p);
                        p.setColor(parseColor(op.optString("c", "#ffffffff")));
                        c.drawText(txt, x, y, p);
                        p.setFakeBoldText(false);
                    }
                }
            }

            ByteBuffer bb = ByteBuffer.wrap(hudBuf);
            bb.order(ByteOrder.LITTLE_ENDIAN);
            bb.putInt(w);
            bb.putInt(h);
            hudBitmap.copyPixelsToBuffer(bb);
            return hudBuf;
        } catch (Throwable e) {
            Log.w(TAG, "renderHudBitmap failed: " + e);
            return null;
        }
    }

    // -----------------------------------------------------------------------
    // PocketJS Native Text Measurement & Painting (aligned with framework/compiler/tailwind.ts!)
    // 0..6 regular [12,14,16,18,20,24,36], 7..13 bold [12..36], 14/15 54px, 16..18 mono [12,14,16], 19/20 10px
    // -----------------------------------------------------------------------
    private static final float[] PK_FONT_PX = {12f, 14f, 16f, 18f, 20f, 24f, 36f};
    private static final float[] PK_MONO_PX = {12f, 14f, 16f};

    private TextPaint makeSlotPaint(int slot, float scale, float tracking) {
        float sz = 16f;
        boolean bold = false;
        boolean mono = false;
        if (slot >= 0 && slot <= 6) {
            sz = PK_FONT_PX[slot];
        } else if (slot >= 7 && slot <= 13) {
            sz = PK_FONT_PX[slot - 7];
            bold = true;
        } else if (slot == 14) {
            sz = 54f;
        } else if (slot == 15) {
            sz = 54f;
            bold = true;
        } else if (slot >= 16 && slot <= 18) {
            sz = PK_MONO_PX[slot - 16];
            mono = true;
        } else if (slot == 19) {
            sz = 10f;
        } else if (slot == 20) {
            sz = 10f;
            bold = true;
        }
        TextPaint tp = new TextPaint(Paint.ANTI_ALIAS_FLAG | Paint.SUBPIXEL_TEXT_FLAG);
        Typeface base = mono ? Typeface.MONOSPACE : Typeface.SANS_SERIF;
        tp.setTypeface(Typeface.create(base, bold ? Typeface.BOLD : Typeface.NORMAL));
        tp.setTextSize(sz * scale);
        tp.setColor(Color.WHITE);
        if (tracking > 0.05f || tracking < -0.05f) {
            tp.setLetterSpacing(tracking / Math.max(sz, 1f));
        }
        return tp;
    }

    public byte[] measureTextNative(String text, int slot, float tracking, float lineHeight) {
        ByteBuffer bb = ByteBuffer.allocate(8).order(ByteOrder.LITTLE_ENDIAN);
        if (text == null || text.isEmpty()) {
            bb.putFloat(0f);
            bb.putFloat(0f);
            return bb.array();
        }
        TextPaint tp = makeSlotPaint(slot, 1.0f, tracking);
        Paint.FontMetrics fm = tp.getFontMetrics();
        float naturalLh = Math.max(tp.getTextSize() * 1.25f, fm.descent - fm.ascent);
        float lh = lineHeight > 0.5f ? lineHeight : naturalLh;
        String[] lines = text.split("\n", -1);
        float maxW = 0f;
        for (String ln : lines) {
            float w = tp.measureText(ln);
            if (w > maxW) maxW = w;
        }
        bb.putFloat(maxW + 1.0f);
        bb.putFloat(lines.length * lh);
        return bb.array();
    }

    public byte[] paintTextNative(String text, int slot, int align, float boxW, float lineH, float tracking, float scale) {
        try {
            if (text == null || text.isEmpty()) return null;
            float sc = Math.max(1.0f, Math.min(scale, 2.5f));
            TextPaint tp = makeSlotPaint(slot, sc, tracking);
            Paint.FontMetrics fm = tp.getFontMetrics();
            float glyphH = fm.descent - fm.ascent;
            float naturalLh = Math.max(tp.getTextSize() * 1.25f, glyphH);
            float lhPx = lineH > 0.5f ? (lineH * sc) : naturalLh;

            String[] rawLines = text.split("\n", -1);
            float maxLineW = 1f;
            for (String ln : rawLines) {
                float lw = tp.measureText(ln);
                if (lw > maxLineW) maxLineW = lw;
            }
            int wPx = boxW > 1.0f ? (int) Math.ceil(boxW * sc) : (int) Math.ceil(maxLineW + 4f);
            wPx = Math.max(2, Math.min(wPx, 2048));

            Layout.Alignment la = align == 1 ? Layout.Alignment.ALIGN_CENTER
                    : (align == 2 ? Layout.Alignment.ALIGN_OPPOSITE : Layout.Alignment.ALIGN_NORMAL);

            // Fast single-line path when text fits or needs single-line ellipsis truncation
            boolean singleLine = rawLines.length == 1 && (boxW <= 0.5f || maxLineW <= wPx + 2f);
            int hPx;
            Bitmap bmp;
            if (singleLine) {
                hPx = Math.max(2, Math.min((int) Math.ceil(Math.max(lhPx, glyphH + 4f)), 512));
                bmp = Bitmap.createBitmap(wPx, hPx, Bitmap.Config.ARGB_8888);
                Canvas c = new Canvas(bmp);
                float x = align == 1 ? (wPx * 0.5f) : (align == 2 ? (wPx - 1f) : 1f);
                tp.setTextAlign(align == 1 ? Paint.Align.CENTER : (align == 2 ? Paint.Align.RIGHT : Paint.Align.LEFT));
                float baseline = (hPx - glyphH) * 0.5f - fm.ascent;
                c.drawText(text, x, baseline, tp);
            } else if (rawLines.length == 1 && boxW > 1.0f && lineH <= 0.5f) {
                // Single-line bounded text without explicit multi-line height -> crisp ellipsis truncation!
                String ell = android.text.TextUtils.ellipsize(text, tp, Math.max(8f, wPx - 2f), android.text.TextUtils.TruncateAt.END).toString();
                hPx = Math.max(2, Math.min((int) Math.ceil(Math.max(lhPx, glyphH + 4f)), 512));
                bmp = Bitmap.createBitmap(wPx, hPx, Bitmap.Config.ARGB_8888);
                Canvas c = new Canvas(bmp);
                float x = align == 1 ? (wPx * 0.5f) : (align == 2 ? (wPx - 1f) : 1f);
                tp.setTextAlign(align == 1 ? Paint.Align.CENTER : (align == 2 ? Paint.Align.RIGHT : Paint.Align.LEFT));
                float baseline = (hPx - glyphH) * 0.5f - fm.ascent;
                c.drawText(ell, x, baseline, tp);
            } else {
                StaticLayout sl = StaticLayout.Builder.obtain(text, 0, text.length(), tp, wPx)
                        .setAlignment(la)
                        .setLineSpacing(Math.max(0f, lhPx - glyphH), 1.0f)
                        .setIncludePad(false)
                        .build();
                hPx = Math.max(2, Math.min(sl.getHeight() + 4, 1536));
                bmp = Bitmap.createBitmap(wPx, hPx, Bitmap.Config.ARGB_8888);
                Canvas c = new Canvas(bmp);
                c.translate(0f, 1f);
                sl.draw(c);
            }

            byte[] out = new byte[8 + wPx * hPx * 4];
            ByteBuffer bb = ByteBuffer.wrap(out).order(ByteOrder.LITTLE_ENDIAN);
            bb.putInt(wPx);
            bb.putInt(hPx);
            bmp.copyPixelsToBuffer(bb);
            bmp.recycle();
            return out;
        } catch (Throwable e) {
            Log.w(TAG, "paintTextNative failed: " + e);
            return null;
        }
    }

    /** Render Canvas2D commands (full state stack, Path2D SVG paths, gradients, text) into RGBA8 bytes. */
    public byte[] renderCanvas2dBitmap(int w, int h, String jsonOps) {
        try {
            int cw = Math.max(1, Math.min(w, 1024));
            int ch = Math.max(1, Math.min(h, 1024));
            float sx = (float) cw / Math.max(w, 1);
            float sy = (float) ch / Math.max(h, 1);
            Bitmap bmp = Bitmap.createBitmap(cw, ch, Bitmap.Config.ARGB_8888);
            Canvas c = new Canvas(bmp);
            c.scale(sx, sy);

            Paint fillPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
            fillPaint.setStyle(Paint.Style.FILL);
            fillPaint.setColor(Color.WHITE);
            Paint strokePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
            strokePaint.setStyle(Paint.Style.STROKE);
            strokePaint.setColor(Color.WHITE);
            strokePaint.setStrokeWidth(1f);

            Path path = new Path();
            float globalAlpha = 1f;
            String textBaseline = "alphabetic";
            java.util.ArrayDeque<Float> alphaStack = new java.util.ArrayDeque<>();

            JSONArray ops = new JSONArray(jsonOps);
            for (int i = 0; i < ops.length(); i++) {
                JSONArray op = ops.optJSONArray(i);
                if (op == null || op.length() == 0) continue;
                String cmd = op.optString(0, "");
                switch (cmd) {
                    case "save":
                        c.save();
                        alphaStack.push(globalAlpha);
                        break;
                    case "restore":
                        if (c.getSaveCount() > 1) c.restore();
                        if (!alphaStack.isEmpty()) {
                            globalAlpha = alphaStack.pop();
                            fillPaint.setAlpha(clamp255(Math.round(globalAlpha * Color.alpha(fillPaint.getColor()))));
                            strokePaint.setAlpha(clamp255(Math.round(globalAlpha * Color.alpha(strokePaint.getColor()))));
                        }
                        break;
                    case "translate":
                        c.translate((float) op.optDouble(1), (float) op.optDouble(2));
                        break;
                    case "rotate":
                        c.rotate((float) Math.toDegrees(op.optDouble(1)));
                        break;
                    case "scale":
                        c.scale((float) op.optDouble(1, 1.0), (float) op.optDouble(2, 1.0));
                        break;
                    case "transform": {
                        Matrix m = new Matrix();
                        float a = (float) op.optDouble(1, 1), b = (float) op.optDouble(2, 0);
                        float cc = (float) op.optDouble(3, 0), d = (float) op.optDouble(4, 1);
                        float e = (float) op.optDouble(5, 0), f = (float) op.optDouble(6, 0);
                        m.setValues(new float[]{a, cc, e, b, d, f, 0, 0, 1});
                        c.concat(m);
                        break;
                    }
                    case "setTransform": {
                        Matrix m = new Matrix();
                        float a = (float) op.optDouble(1, 1), b = (float) op.optDouble(2, 0);
                        float cc = (float) op.optDouble(3, 0), d = (float) op.optDouble(4, 1);
                        float e = (float) op.optDouble(5, 0), f = (float) op.optDouble(6, 0);
                        m.setValues(new float[]{a * sx, cc * sx, e * sx, b * sy, d * sy, f * sy, 0, 0, 1});
                        c.setMatrix(m);
                        break;
                    }
                    case "globalAlpha":
                        globalAlpha = Math.max(0f, Math.min(1f, (float) op.optDouble(1, 1.0)));
                        break;
                    case "fillStyle": {
                        fillPaint.setShader(null);
                        int col = parseColor(op.optString(1, "#ffffff"));
                        int a = clamp255(Math.round(Color.alpha(col) * globalAlpha));
                        fillPaint.setColor(Color.argb(a, Color.red(col), Color.green(col), Color.blue(col)));
                        break;
                    }
                    case "strokeStyle": {
                        strokePaint.setShader(null);
                        int col = parseColor(op.optString(1, "#ffffff"));
                        int a = clamp255(Math.round(Color.alpha(col) * globalAlpha));
                        strokePaint.setColor(Color.argb(a, Color.red(col), Color.green(col), Color.blue(col)));
                        break;
                    }
                    case "lineWidth":
                        strokePaint.setStrokeWidth((float) op.optDouble(1, 1.0));
                        break;
                    case "lineCap": {
                        String cap = op.optString(1, "butt");
                        strokePaint.setStrokeCap("round".equals(cap) ? Paint.Cap.ROUND : ("square".equals(cap) ? Paint.Cap.SQUARE : Paint.Cap.BUTT));
                        break;
                    }
                    case "lineJoin": {
                        String jn = op.optString(1, "miter");
                        strokePaint.setStrokeJoin("round".equals(jn) ? Paint.Join.ROUND : ("bevel".equals(jn) ? Paint.Join.BEVEL : Paint.Join.MITER));
                        break;
                    }
                    case "font": {
                        float sz = (float) op.optDouble(1, 16.0);
                        boolean bold = op.optBoolean(2, false);
                        Typeface tf = Typeface.create(Typeface.SANS_SERIF, bold ? Typeface.BOLD : Typeface.NORMAL);
                        fillPaint.setTypeface(tf);
                        fillPaint.setTextSize(Math.max(4f, sz));
                        strokePaint.setTypeface(tf);
                        strokePaint.setTextSize(Math.max(4f, sz));
                        break;
                    }
                    case "textAlign": {
                        String a = op.optString(1, "left");
                        Paint.Align al = "center".equals(a) ? Paint.Align.CENTER : ("right".equals(a) || "end".equals(a) ? Paint.Align.RIGHT : Paint.Align.LEFT);
                        fillPaint.setTextAlign(al);
                        strokePaint.setTextAlign(al);
                        break;
                    }
                    case "textBaseline":
                        textBaseline = op.optString(1, "alphabetic");
                        break;
                    case "fillRect":
                        c.drawRect((float) op.optDouble(1), (float) op.optDouble(2),
                                (float) (op.optDouble(1) + op.optDouble(3)),
                                (float) (op.optDouble(2) + op.optDouble(4)), fillPaint);
                        break;
                    case "clearRect": {
                        Paint clr = new Paint();
                        clr.setColor(Color.TRANSPARENT);
                        clr.setXfermode(new android.graphics.PorterDuffXfermode(android.graphics.PorterDuff.Mode.CLEAR));
                        c.drawRect((float) op.optDouble(1), (float) op.optDouble(2),
                                (float) (op.optDouble(1) + op.optDouble(3)),
                                (float) (op.optDouble(2) + op.optDouble(4)), clr);
                        break;
                    }
                    case "strokeRect":
                        c.drawRect((float) op.optDouble(1), (float) op.optDouble(2),
                                (float) (op.optDouble(1) + op.optDouble(3)),
                                (float) (op.optDouble(2) + op.optDouble(4)), strokePaint);
                        break;
                    case "fillText": {
                        float y = adjustBaseline((float) op.optDouble(3), fillPaint, textBaseline);
                        c.drawText(op.optString(1, ""), (float) op.optDouble(2), y, fillPaint);
                        break;
                    }
                    case "strokeText": {
                        float y = adjustBaseline((float) op.optDouble(3), strokePaint, textBaseline);
                        c.drawText(op.optString(1, ""), (float) op.optDouble(2), y, strokePaint);
                        break;
                    }
                    case "beginPath":
                        path.reset();
                        break;
                    case "closePath":
                        path.close();
                        break;
                    case "moveTo":
                        path.moveTo((float) op.optDouble(1), (float) op.optDouble(2));
                        break;
                    case "lineTo":
                        path.lineTo((float) op.optDouble(1), (float) op.optDouble(2));
                        break;
                    case "quadraticCurveTo":
                        path.quadTo((float) op.optDouble(1), (float) op.optDouble(2),
                                (float) op.optDouble(3), (float) op.optDouble(4));
                        break;
                    case "bezierCurveTo":
                        path.cubicTo((float) op.optDouble(1), (float) op.optDouble(2),
                                (float) op.optDouble(3), (float) op.optDouble(4),
                                (float) op.optDouble(5), (float) op.optDouble(6));
                        break;
                    case "arc": {
                        float cx = (float) op.optDouble(1), cy = (float) op.optDouble(2);
                        float r = Math.max(0.01f, (float) op.optDouble(3));
                        double startA = op.optDouble(4, 0.0);
                        double endA = op.optDouble(5, Math.PI * 2.0);
                        boolean ccw = op.optBoolean(6, false);
                        double diff = endA - startA;
                        if (Math.abs(diff) >= Math.PI * 2.0 - 0.001) {
                            path.addCircle(cx, cy, r, Path.Direction.CW);
                        } else {
                            float startDeg = (float) Math.toDegrees(startA);
                            float sweepDeg = (float) Math.toDegrees(diff);
                            if (ccw && sweepDeg > 0) sweepDeg -= 360f;
                            if (!ccw && sweepDeg < 0) sweepDeg += 360f;
                            path.arcTo(new RectF(cx - r, cy - r, cx + r, cy + r), startDeg, sweepDeg, false);
                        }
                        break;
                    }
                    case "ellipse": {
                        float cx = (float) op.optDouble(1), cy = (float) op.optDouble(2);
                        float rx = Math.max(0.01f, (float) op.optDouble(3));
                        float ry = Math.max(0.01f, (float) op.optDouble(4, rx));
                        path.addOval(new RectF(cx - rx, cy - ry, cx + rx, cy + ry), Path.Direction.CW);
                        break;
                    }
                    case "rect": {
                        float x = (float) op.optDouble(1), y = (float) op.optDouble(2);
                        float rw = (float) op.optDouble(3), rh = (float) op.optDouble(4);
                        path.addRect(x, y, x + rw, y + rh, Path.Direction.CW);
                        break;
                    }
                    case "roundRect": {
                        float x = (float) op.optDouble(1), y = (float) op.optDouble(2);
                        float rw = (float) op.optDouble(3), rh = (float) op.optDouble(4);
                        float r = (float) op.optDouble(5, 0);
                        path.addRoundRect(new RectF(x, y, x + rw, y + rh), r, r, Path.Direction.CW);
                        break;
                    }
                    case "fill":
                        c.drawPath(path, fillPaint);
                        break;
                    case "stroke":
                        c.drawPath(path, strokePaint);
                        break;
                    case "fillPath": {
                        Path p2 = parseSvgPath(op.optString(1, ""));
                        c.drawPath(p2, fillPaint);
                        break;
                    }
                    case "strokePath": {
                        Path p2 = parseSvgPath(op.optString(1, ""));
                        c.drawPath(p2, strokePaint);
                        break;
                    }
                    case "circle":
                        c.drawCircle((float) op.optDouble(1), (float) op.optDouble(2), (float) op.optDouble(3), fillPaint);
                        break;
                    case "grad": {
                        float x0 = (float) op.optDouble(1), y0 = (float) op.optDouble(2);
                        float x1 = (float) op.optDouble(3), y1 = (float) op.optDouble(4);
                        JSONArray stops = op.optJSONArray(5);
                        if (stops != null && stops.length() >= 2) {
                            int n = stops.length();
                            int[] cols = new int[n];
                            float[] pos = new float[n];
                            for (int k = 0; k < n; k++) {
                                JSONArray st = stops.optJSONArray(k);
                                pos[k] = (float) st.optDouble(0, (double) k / (n - 1));
                                cols[k] = parseColor(st.optString(1, "#ffffff"));
                            }
                            fillPaint.setShader(new LinearGradient(x0, y0, x1, y1, cols, pos, Shader.TileMode.CLAMP));
                        } else {
                            int c0 = parseColor(op.optString(5, "#ffffff"));
                            int c1 = parseColor(op.optString(6, "#000000"));
                            fillPaint.setShader(new LinearGradient(x0, y0, x1, y1, c0, c1, Shader.TileMode.CLAMP));
                        }
                        break;
                    }
                    case "rgrad": {
                        float cx = (float) op.optDouble(1), cy = (float) op.optDouble(2);
                        float r1 = Math.max(1f, (float) op.optDouble(3, 16.0));
                        JSONArray stops = op.optJSONArray(4);
                        if (stops != null && stops.length() >= 2) {
                            int n = stops.length();
                            int[] cols = new int[n];
                            float[] pos = new float[n];
                            for (int k = 0; k < n; k++) {
                                JSONArray st = stops.optJSONArray(k);
                                pos[k] = (float) st.optDouble(0, (double) k / (n - 1));
                                cols[k] = parseColor(st.optString(1, "#ffffff"));
                            }
                            fillPaint.setShader(new RadialGradient(cx, cy, r1, cols, pos, Shader.TileMode.CLAMP));
                        } else {
                            int c0 = parseColor(op.optString(4, "#ffffffff"));
                            int c1 = parseColor(op.optString(5, "#00ffffff"));
                            fillPaint.setShader(new RadialGradient(cx, cy, r1, c0, c1, Shader.TileMode.CLAMP));
                        }
                        break;
                    }
                    default: break;
                }
            }
            ByteBuffer bb = ByteBuffer.allocate(cw * ch * 4);
            bmp.copyPixelsToBuffer(bb);
            bmp.recycle();
            return bb.array();
        } catch (Throwable e) {
            return null;
        }
    }

    private static float adjustBaseline(float y, Paint p, String baseline) {
        Paint.FontMetrics fm = p.getFontMetrics();
        if ("top".equals(baseline) || "hanging".equals(baseline)) return y - fm.ascent;
        if ("middle".equals(baseline)) return y - (fm.ascent + fm.descent) * 0.5f;
        if ("bottom".equals(baseline)) return y - fm.descent;
        return y;
    }

    /** Lightweight SVG Path `d` parser supporting M/m/L/l/H/h/V/v/Q/q/C/c/Z/z for crisp icons & launcher artwork. */
    private static Path parseSvgPath(String d) {
        Path p = new Path();
        if (d == null || d.isEmpty()) return p;
        java.util.regex.Matcher m = java.util.regex.Pattern.compile("[a-zA-Z]|[-+]?(?:\\d*\\.\\d+|\\d+)(?:[eE][-+]?\\d+)?").matcher(d);
        java.util.ArrayList<String> tok = new java.util.ArrayList<>();
        while (m.find()) tok.add(m.group());
        int i = 0;
        char cmd = 'M';
        float cx = 0, cy = 0, sx = 0, sy = 0;
        while (i < tok.size()) {
            String t = tok.get(i);
            if (t.length() == 1 && Character.isLetter(t.charAt(0))) {
                cmd = t.charAt(0);
                i++;
                if (cmd == 'Z' || cmd == 'z') {
                    p.close();
                    cx = sx;
                    cy = sy;
                }
                continue;
            }
            try {
                switch (cmd) {
                    case 'M': case 'm': {
                        float x = Float.parseFloat(tok.get(i++));
                        float y = Float.parseFloat(tok.get(i++));
                        if (cmd == 'm') { x += cx; y += cy; }
                        p.moveTo(x, y);
                        cx = sx = x; cy = sy = y;
                        cmd = (cmd == 'm') ? 'l' : 'L';
                        break;
                    }
                    case 'L': case 'l': {
                        float x = Float.parseFloat(tok.get(i++));
                        float y = Float.parseFloat(tok.get(i++));
                        if (cmd == 'l') { x += cx; y += cy; }
                        p.lineTo(x, y);
                        cx = x; cy = y;
                        break;
                    }
                    case 'H': case 'h': {
                        float x = Float.parseFloat(tok.get(i++));
                        if (cmd == 'h') x += cx;
                        p.lineTo(x, cy);
                        cx = x;
                        break;
                    }
                    case 'V': case 'v': {
                        float y = Float.parseFloat(tok.get(i++));
                        if (cmd == 'v') y += cy;
                        p.lineTo(cx, y);
                        cy = y;
                        break;
                    }
                    case 'Q': case 'q': {
                        float x1 = Float.parseFloat(tok.get(i++));
                        float y1 = Float.parseFloat(tok.get(i++));
                        float x = Float.parseFloat(tok.get(i++));
                        float y = Float.parseFloat(tok.get(i++));
                        if (cmd == 'q') { x1 += cx; y1 += cy; x += cx; y += cy; }
                        p.quadTo(x1, y1, x, y);
                        cx = x; cy = y;
                        break;
                    }
                    case 'C': case 'c': {
                        float x1 = Float.parseFloat(tok.get(i++));
                        float y1 = Float.parseFloat(tok.get(i++));
                        float x2 = Float.parseFloat(tok.get(i++));
                        float y2 = Float.parseFloat(tok.get(i++));
                        float x = Float.parseFloat(tok.get(i++));
                        float y = Float.parseFloat(tok.get(i++));
                        if (cmd == 'c') { x1 += cx; y1 += cy; x2 += cx; y2 += cy; x += cx; y += cy; }
                        p.cubicTo(x1, y1, x2, y2, x, y);
                        cx = x; cy = y;
                        break;
                    }
                    default:
                        i++;
                        break;
                }
            } catch (Throwable ignored) {
                break;
            }
        }
        return p;
    }

    public void onNativeMetrics(float fps, float frameMs, int draws, int tris, int rw, int rh) {
        // Optional hook for instrumentation
    }

    private static int parseColor(String s) {
        if (s == null || s.isEmpty()) return Color.WHITE;
        s = s.trim();
        try {
            if (s.startsWith("#")) {
                if (s.length() == 4) {
                    char r = s.charAt(1), g = s.charAt(2), b = s.charAt(3);
                    return Color.parseColor("#" + r + r + g + g + b + b);
                }
                if (s.length() == 5) {
                    char r = s.charAt(1), g = s.charAt(2), b = s.charAt(3), a = s.charAt(4);
                    return Color.parseColor("#" + a + a + r + r + g + g + b + b);
                }
                if (s.length() == 9) {
                    // CSS #RRGGBBAA -> Android #AARRGGBB!
                    return Color.parseColor("#" + s.substring(7, 9) + s.substring(1, 7));
                }
                return Color.parseColor(s);
            }
            if (s.startsWith("rgba(") || s.startsWith("rgb(")) {
                String inner = s.substring(s.indexOf('(') + 1, s.indexOf(')'));
                String[] parts = inner.split(",");
                int r = (int) Float.parseFloat(parts[0].trim());
                int g = (int) Float.parseFloat(parts[1].trim());
                int b = (int) Float.parseFloat(parts[2].trim());
                int a = parts.length >= 4 ? Math.round(Float.parseFloat(parts[3].trim()) * 255f) : 255;
                return Color.argb(clamp255(a), clamp255(r), clamp255(g), clamp255(b));
            }
            return Color.parseColor(s);
        } catch (Throwable ignored) {
            return Color.WHITE;
        }
    }

    private volatile int localProxyState = 0; // 0=unknown, 1=yes, -1=no
    private Proxy detectLocalProxy(boolean forceRecheck) {
        if (forceRecheck || localProxyState == 0) {
            try (Socket s = new Socket()) {
                s.connect(new InetSocketAddress("127.0.0.1", 7890), 250);
                localProxyState = 1;
                Log.w(TAG, "Using USB-forwarded local proxy 127.0.0.1:7890");
            } catch (Throwable ignored) {
                localProxyState = -1;
            }
        }
        return localProxyState == 1 ? new Proxy(Proxy.Type.HTTP, new InetSocketAddress("127.0.0.1", 7890)) : null;
    }

    private static int clamp255(int v) { return Math.max(0, Math.min(255, v)); }

    private static byte[] readFileBytes(File f) throws Exception {
        byte[] data = new byte[(int) f.length()];
        try (FileInputStream fis = new FileInputStream(f)) {
            int off = 0;
            while (off < data.length) {
                int n = fis.read(data, off, data.length - off);
                if (n < 0) break;
                off += n;
            }
        }
        return data;
    }

    private static String sha256Hex(String s) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        byte[] d = md.digest(s.getBytes("UTF-8"));
        StringBuilder sb = new StringBuilder(64);
        for (byte b : d) sb.append(String.format("%02x", b));
        return sb.toString();
    }

    private static String guessContentType(String url) {
        String u = url.toLowerCase();
        if (u.endsWith(".js")) return "application/javascript";
        if (u.endsWith(".json")) return "application/json";
        if (u.endsWith(".html")) return "text/html";
        if (u.endsWith(".css")) return "text/css";
        if (u.endsWith(".glb")) return "model/gltf-binary";
        if (u.endsWith(".png")) return "image/png";
        if (u.endsWith(".webp")) return "image/webp";
        if (u.endsWith(".jpg") || u.endsWith(".jpeg")) return "image/jpeg";
        return "application/octet-stream";
    }
}
