package app.medbase.mobile;

import android.content.Context;
import android.content.res.Configuration;
import android.graphics.Color;
import android.os.Build;
import android.widget.RemoteViews;

enum WidgetAppearance {
    SYSTEM, LIGHT, DARK;

    static final int SURFACE_LIGHT = 0xfff1f5f9;
    static final int SURFACE_DARK = 0xff182234;
    static final int CARD_LIGHT = 0xffffffff;
    static final int CARD_DARK = 0xff253248;
    static final int TEXT_LIGHT = 0xff162033;
    static final int TEXT_DARK = 0xffeff3fa;
    static final int MUTED_LIGHT = 0xff475569;
    static final int MUTED_DARK = 0xffb7c4d8;
    static final int ACCENT_LIGHT = 0xff234fba;
    static final int ACCENT_DARK = 0xffa3bbff;

    private static String key(int widgetId) { return "appearance:" + widgetId; }

    static WidgetAppearance read(Context context, int widgetId) {
        String name = context.getSharedPreferences("schedule_widget_appearance", Context.MODE_PRIVATE)
            .getString(key(widgetId), "");
        return switch (name) { case "LIGHT" -> LIGHT; case "DARK" -> DARK; default -> SYSTEM; };
    }

    void save(Context context, int widgetId) {
        context.getSharedPreferences("schedule_widget_appearance", Context.MODE_PRIVATE)
            .edit().putString(key(widgetId), name()).apply();
    }

    static void delete(Context context, int widgetId) {
        context.getSharedPreferences("schedule_widget_appearance", Context.MODE_PRIVATE)
            .edit().remove(key(widgetId)).apply();
    }

    void color(Context context, RemoteViews view, int id, String method, int light, int dark) {
        if (this == SYSTEM && Build.VERSION.SDK_INT >= 31) {
            view.setColorInt(id, method, light, dark);
        } else {
            int uiMode = context.getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK;
            boolean night = this == DARK || (this == SYSTEM && uiMode == Configuration.UI_MODE_NIGHT_YES);
            view.setInt(id, method, night ? dark : light);
        }
    }

    static int blend(int base, int tint, double weight) {
        return Color.rgb(channel(Color.red(base), Color.red(tint), weight),
            channel(Color.green(base), Color.green(tint), weight),
            channel(Color.blue(base), Color.blue(tint), weight));
    }

    private static int channel(int base, int tint, double weight) {
        return (int) Math.round(base * (1 - weight) + tint * weight);
    }

    static int readable(int background, int preferred) {
        double bg = Color.luminance(background) + 0.05;
        double fg = Color.luminance(preferred) + 0.05;
        return Math.max(bg, fg) / Math.min(bg, fg) >= 4.5 ? preferred
            : bg * bg >= 0.05 * 1.05 ? Color.BLACK : Color.WHITE;
    }
}
