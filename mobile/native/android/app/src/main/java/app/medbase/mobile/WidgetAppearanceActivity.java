package app.medbase.mobile;

import android.app.Activity;
import android.app.AlertDialog;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProviderInfo;
import android.content.ComponentName;
import android.content.Intent;
import android.content.res.Configuration;
import android.os.Bundle;

public final class WidgetAppearanceActivity extends Activity {
    private int choice;

    @Override
    public void onCreate(Bundle state) {
        super.onCreate(state);
        int widgetId = getIntent().getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID);
        Intent result = new Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widgetId);
        setResult(RESULT_CANCELED, result);
        AppWidgetManager manager = AppWidgetManager.getInstance(this);
        AppWidgetProviderInfo info = manager.getAppWidgetInfo(widgetId);
        if (info == null || !new ComponentName(this, ScheduleWidget.class).equals(info.provider)) {
            finish();
            return;
        }

        WidgetAppearance[] options = WidgetAppearance.values();
        int initial = WidgetAppearance.read(this, widgetId).ordinal();
        choice = state == null ? initial : state.getInt("appearance", initial);
        int nightMode = getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK;
        int dialogTheme = nightMode == Configuration.UI_MODE_NIGHT_YES
            ? android.R.style.Theme_Material_Dialog_Alert : android.R.style.Theme_Material_Light_Dialog_Alert;
        new AlertDialog.Builder(this, dialogTheme)
            .setTitle(R.string.widget_appearance)
            .setSingleChoiceItems(R.array.widget_appearance_options, choice, (dialog, selected) -> choice = selected)
            .setNegativeButton(android.R.string.cancel, (dialog, ignored) -> finish())
            .setPositiveButton(android.R.string.ok, (dialog, ignored) -> {
                options[choice].save(this, widgetId);
                ScheduleWidget.refresh(this, manager, widgetId);
                setResult(RESULT_OK, result);
                finish();
            })
            .setOnCancelListener(dialog -> finish())
            .show();
    }

    @Override
    protected void onSaveInstanceState(Bundle state) {
        state.putInt("appearance", choice);
        super.onSaveInstanceState(state);
    }
}
