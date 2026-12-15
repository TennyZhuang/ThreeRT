package dev.threert.play;

import android.view.Surface;

/** Called only by the thread which owns the JSC context. */
final class NativeHost {
    static {
        System.loadLibrary("c++_shared");
        System.loadLibrary("jsc");
        System.loadLibrary("threert_android");
    }

    interface Sink { void receive(String json); }
    static final ThreadLocal<Sink> sink = new ThreadLocal<>();
    static void post(String json) {
        Sink current = sink.get();
        if (current != null) current.receive(json);
    }

    static native String start(Surface surface, int w, int h, float scale, String boot,
                               byte[] runtime, byte[] ui, byte[] pak, byte[] game);
    static native String attach(Surface surface, int w, int h, float scale);
    static native String resize(Surface surface, int w, int h, float scale);
    static native void detach();
    static native void stop();
    static native String event(String json, byte[] data);
    static native String eval(byte[] script, String url);
    static native String frame(long timeNs, long desiredNs, long[] stats);
}
