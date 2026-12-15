package dev.threert.play.menu;

import android.app.Presentation;
import android.graphics.drawable.ColorDrawable;
import android.os.Bundle;
import android.view.Display;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowManager;

/**
 * The menu docked on a dual-screen handheld's second display. A
 * {@link Presentation} that is deliberately not focusable: touches land here
 * while the controller, keys and Back keep going to the game, until Back or
 * L3 hands the controller to the menu ({@link Menu#summon}).
 */
final class SecondScreen extends Presentation {
    private final Menu menu;
    MenuView view;

    SecondScreen(Menu menu, Display display) {
        super(menu.activity, display);
        this.menu = menu;
    }

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        Window w = getWindow();
        w.addFlags(WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
            | WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED);
        w.setBackgroundDrawable(new ColorDrawable(Theme.BG));
        w.setLayout(-1, -1);
        view = new MenuView(getContext(), menu, true);
        view.setOnApplyWindowInsetsListener((v, insets) -> {
            android.graphics.Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            return WindowInsets.CONSUMED;
        });
        setContentView(view);
    }

    @Override protected void onStop() {
        if (view != null) view.stop();
        super.onStop();
    }
}
