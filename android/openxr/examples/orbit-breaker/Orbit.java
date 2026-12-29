package dev.threert.orbitxr;

import android.app.Activity;
import android.os.Bundle;
import android.util.Log;
import android.view.WindowManager;
import android.widget.TextView;

// Keep the Activity available to XR_KHR_android_create_instance. No SurfaceView,
// browser, or Choreographer: the compositor owns the output and the frame clock.
public final class Orbit extends Activity {
    private native String runXR();
    private native void stopXR();
    private TextView status;
    static {
        System.loadLibrary("c++_shared");
        System.loadLibrary("jsc");
        System.loadLibrary("openxr_loader");
        System.loadLibrary("threert_openxr");
    }
    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        status = new TextView(this);
        status.setText("Orbit Breaker • Initializing OpenXR");
        setContentView(status);
        new Thread(() -> {
            String result = runXR();
            runOnUiThread(() -> {
                if (isDestroyed()) return;
                if (result == null) finish();
                else { Log.e("OrbitNative", result); status.setText(result); }
            });
        }, "ThreeRT-XR").start();
    }
    @Override protected void onDestroy() {
        stopXR();
        super.onDestroy();
    }
}
