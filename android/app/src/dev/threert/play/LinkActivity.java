package dev.threert.play;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;

/**
 * Opens a threert://github.com/<owner>/<repo> link (docs/PROJECTS.md) from a browser or another app: hands it to
 * the app's own task (MainActivity.onNewIntent, or a fresh start) and goes away, so the player never runs inside
 * another app's task.
 */
public final class LinkActivity extends Activity {
    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        Intent in = getIntent();
        if (in != null && in.getData() != null) {
            Intent out = new Intent(this, MainActivity.class)
                .putExtra("link", in.getData().toString())
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            startActivity(out);
        }
        finish();
    }
}
