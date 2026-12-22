package app.medbase.mobile;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.res.Configuration;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.util.TypedValue;
import android.view.View;
import android.widget.RemoteViews;
import java.time.LocalDate;
import java.time.YearMonth;
import java.time.format.DateTimeFormatter;
import java.text.NumberFormat;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import static app.medbase.mobile.WidgetAppearance.*;

public final class ScheduleWidget extends AppWidgetProvider {
    private static final String SNAPSHOT = "snapshot";
    private static final DateTimeFormatter MONTH = DateTimeFormatter.ofPattern("uuuuMM");
    private static final String[] WEEKDAYS = {"日", "一", "二", "三", "四", "五", "六"};

    static void save(Context context, String message) {
        if (message == null || message.length() > 8192) return;
        SharedPreferences store = preferences(context);
        if ("null".equals(message)) {
            if (!store.contains(SNAPSHOT)) return;
            store.edit().remove(SNAPSHOT).apply();
        } else {
            if (message.equals(store.getString(SNAPSHOT, "")) || parse(message) == null) return;
            store.edit().putString(SNAPSHOT, message).apply();
        }
        refreshAll(context);
    }

    static void refreshAll(Context context) {
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        for (int id : manager.getAppWidgetIds(new ComponentName(context, ScheduleWidget.class))) {
            refresh(context, manager, id);
        }
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        super.onReceive(context, intent);
        if (Intent.ACTION_MY_PACKAGE_REPLACED.equals(intent.getAction())) refreshAll(context);
    }

    @Override
    public void onUpdate(Context context, AppWidgetManager manager, int[] widgetIds) {
        for (int id : widgetIds) refresh(context, manager, id);
    }

    @Override
    public void onAppWidgetOptionsChanged(Context context, AppWidgetManager manager, int id, Bundle options) {
        refresh(context, manager, id);
    }

    @Override
    public void onDeleted(Context context, int[] widgetIds) {
        for (int id : widgetIds) WidgetAppearance.delete(context, id);
    }

    static void refresh(Context context, AppWidgetManager manager, int id) {
        WidgetAppearance appearance = WidgetAppearance.read(context, id);
        RemoteViews widget = new RemoteViews(context.getPackageName(), R.layout.schedule_widget);
        Intent launch = new Intent(context, ScheduleActivity.class).setAction(ScheduleActivity.OPEN_WIDGET)
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        widget.setOnClickPendingIntent(R.id.widget, PendingIntent.getActivity(context, 0, launch,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));
        Intent configure = new Intent(context, WidgetAppearanceActivity.class).setAction(AppWidgetManager.ACTION_APPWIDGET_CONFIGURE)
            .putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id);
        widget.setOnClickPendingIntent(R.id.appearance, PendingIntent.getActivity(context, id, configure,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));
        appearance.color(context, widget, R.id.surface, "setColorFilter", SURFACE_LIGHT, SURFACE_DARK);
        appearance.color(context, widget, R.id.appearance, "setColorFilter", MUTED_LIGHT, MUTED_DARK);
        appearance.color(context, widget, R.id.title, "setTextColor", TEXT_LIGHT, TEXT_DARK);
        appearance.color(context, widget, R.id.message, "setTextColor", MUTED_LIGHT, MUTED_DARK);
        widget.setTextViewText(R.id.title, context.getString(R.string.widget_name));
        widget.removeAllViews(R.id.calendar);
        widget.setViewVisibility(R.id.message, View.VISIBLE);
        widget.setViewVisibility(R.id.summary, View.GONE);
        widget.setViewVisibility(R.id.hours, View.GONE);
        widget.setViewVisibility(R.id.reminder_card, View.GONE);

        LocalDate today = LocalDate.now();
        final Schedule month = parse(preferences(context).getString(SNAPSHOT, ""));
        if (month != null && month.month.equals(YearMonth.from(today))) {
            widget.setTextViewText(R.id.title, context.getString(R.string.widget_month_title,
                month.month.getYear(), month.month.getMonthValue()));
            widget.setViewVisibility(R.id.message, View.GONE);
            RemoteViews weekdays = new RemoteViews(context.getPackageName(), R.layout.widget_weekdays);
            for (String day : WEEKDAYS) {
                RemoteViews label = new RemoteViews(context.getPackageName(), R.layout.widget_weekday);
                label.setTextViewText(R.id.weekday, day);
                appearance.color(context, label, R.id.weekday, "setTextColor", MUTED_LIGHT, MUTED_DARK);
                weekdays.addView(R.id.weekdays, label);
            }
            widget.addView(R.id.calendar, weekdays);

            int start = month.month.atDay(1).getDayOfWeek().getValue() % 7;
            int dayOfMonth = today.getDayOfMonth();
            String reminder = month.days.get(dayOfMonth - 1).reminder;
            boolean hasSummary = !month.totals.isEmpty() || Double.isFinite(month.hours);
            int weeks = (start + month.days.size() + 6) / 7;
            Bundle options = manager.getAppWidgetOptions(id);
            boolean landscape = context.getResources().getConfiguration().orientation == Configuration.ORIENTATION_LANDSCAPE;
            int width = options.getInt(landscape ? AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH : AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 320);
            int height = options.getInt(landscape ? AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT : AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, 350);
            int headerHeight = height < 320 ? 34 : 44;
            int available = height - headerHeight - 36 - (hasSummary ? 44 : 0) - (reminder.isEmpty() ? 0 : 44);
            int rowHeight = Math.max(25, Math.min((width - 24) / 7, available / weeks));
            if (Build.VERSION.SDK_INT >= 31) widget.setViewLayoutHeight(R.id.header, headerHeight, TypedValue.COMPLEX_UNIT_DIP);
            for (int row = 0; row < start + month.days.size(); row += 7) {
                RemoteViews week = new RemoteViews(context.getPackageName(), R.layout.widget_week);
                if (Build.VERSION.SDK_INT >= 31) week.setViewLayoutHeight(R.id.week, rowHeight, TypedValue.COMPLEX_UNIT_DIP);
                for (int column = 0; column < 7; column++) {
                    int index = row + column - start;
                    Shift shift = index >= 0 && index < month.days.size() ? month.days.get(index) : null;
                    week.addView(R.id.week, cell(context, appearance, index + 1, shift, index + 1 == dayOfMonth));
                }
                widget.addView(R.id.calendar, week);
            }
            if (hasSummary) {
                widget.setViewVisibility(R.id.summary, View.VISIBLE);
                appearance.color(context, widget, R.id.summary_surface, "setColorFilter", CARD_LIGHT, CARD_DARK);
                appearance.color(context, widget, R.id.counts, "setTextColor", TEXT_LIGHT, TEXT_DARK);
                widget.setViewVisibility(R.id.counts, month.totals.isEmpty() ? View.GONE : View.VISIBLE);
                widget.setTextViewText(R.id.counts, String.join("   ", month.totals));
                if (Double.isFinite(month.hours)) {
                    NumberFormat hours = NumberFormat.getNumberInstance();
                    hours.setMaximumFractionDigits(2);
                    widget.setTextViewText(R.id.hours, context.getString(R.string.widget_total_hours, hours.format(month.hours)));
                    appearance.color(context, widget, R.id.hours, "setTextColor", MUTED_LIGHT, MUTED_DARK);
                    widget.setViewVisibility(R.id.hours, View.VISIBLE);
                }
            }
            if (!reminder.isEmpty()) {
                widget.setViewVisibility(R.id.reminder_card, View.VISIBLE);
                appearance.color(context, widget, R.id.reminder_surface, "setColorFilter", CARD_LIGHT, CARD_DARK);
                appearance.color(context, widget, R.id.reminder_heading, "setTextColor", ACCENT_LIGHT, ACCENT_DARK);
                appearance.color(context, widget, R.id.reminder, "setTextColor", TEXT_LIGHT, TEXT_DARK);
                widget.setTextViewText(R.id.reminder, reminder);
            }
        }
        manager.updateAppWidget(id, widget);
    }

    private static RemoteViews cell(Context context, WidgetAppearance appearance, int day, Shift shift, boolean today) {
        RemoteViews cell = new RemoteViews(context.getPackageName(), R.layout.widget_day);
        if (shift == null) {
            cell.setViewVisibility(R.id.day, View.INVISIBLE);
            return cell;
        }
        boolean blank = shift.code.isEmpty();
        int lightFill = blank ? CARD_LIGHT : shift.background;
        int darkFill = blank ? CARD_DARK : blend(SURFACE_DARK, shift.background, 0.26);
        int lightInk = readable(lightFill, blank ? MUTED_LIGHT : shift.foreground);
        int darkInk = readable(darkFill, blank ? MUTED_DARK : blend(shift.background, Color.WHITE, 0.68));
        appearance.color(context, cell, R.id.tile, "setColorFilter", lightFill, darkFill);
        appearance.color(context, cell, R.id.date, "setTextColor", lightInk, darkInk);
        appearance.color(context, cell, R.id.shift, "setTextColor", lightInk, darkInk);
        cell.setTextViewText(R.id.date, String.valueOf(day));
        cell.setTextViewText(R.id.shift, blank ? "·" : shift.code);
        if (today) {
            cell.setViewVisibility(R.id.today_outline, View.VISIBLE);
            appearance.color(context, cell, R.id.today_outline, "setColorFilter", ACCENT_LIGHT, ACCENT_DARK);
        }
        String mark = shift.mark.isEmpty() ? shift.lunar : shift.mark;
        if (!mark.isEmpty()) {
            cell.setViewVisibility(R.id.day_mark, View.VISIBLE);
            cell.setTextViewText(R.id.day_mark, mark);
            if (shift.holiday) {
                cell.setInt(R.id.day_mark, "setBackgroundColor", 0xffa31643);
                cell.setTextColor(R.id.day_mark, Color.WHITE);
            } else {
                appearance.color(context, cell, R.id.day_mark, "setTextColor", lightInk, darkInk);
            }
        }
        String details = mark.isEmpty() ? shift.code : shift.code.isEmpty() ? mark : mark + "，" + shift.code;
        cell.setContentDescription(R.id.day, context.getString(today ? R.string.widget_today_description : R.string.widget_day_description, day, details));
        return cell;
    }

    private static SharedPreferences preferences(Context context) {
        return context.getSharedPreferences("schedule_widget", Context.MODE_PRIVATE);
    }

    private static Schedule parse(String message) {
        try {
            JSONObject source = new JSONObject(message);
            YearMonth month = YearMonth.parse(source.getString("month"), MONTH);
            JSONArray days = source.getJSONArray("days");
            if (days.length() != month.lengthOfMonth()) return null;
            List<Shift> shifts = new ArrayList<>(days.length());
            for (int i = 0; i < days.length(); i++) {
                JSONObject day = days.getJSONObject(i);
                String code = day.getString("code"), background = day.getString("bg"), foreground = day.getString("text");
                if (code.length() > 24 || !background.matches("#[0-9a-fA-F]{6}") || !foreground.matches("#[0-9a-fA-F]{6}")) return null;
                JSONObject mark = day.optJSONObject("mark");
                String label = mark != null ? limit(mark.optString("label"), 8) : "";
                shifts.add(new Shift(code, Color.parseColor(background), Color.parseColor(foreground),
                    limit(day.optString("lunar"), 8), label, mark != null && mark.optBoolean("red"), limit(day.optString("reminder"), 160)));
            }
            JSONArray counts = source.getJSONArray("counts");
            if (counts.length() > days.length()) return null;
            List<String> totals = new ArrayList<>(counts.length());
            for (int i = 0; i < counts.length(); i++) {
                JSONObject entry = counts.getJSONObject(i);
                String code = entry.getString("code");
                int count = entry.getInt("count");
                if (code.isEmpty() || code.length() > 24 || count < 1 || count > days.length()) return null;
                totals.add(code + " " + count);
            }
            return new Schedule(month, shifts, totals, source.optDouble("hours"));
        } catch (JSONException | RuntimeException invalid) {
            return null;
        }
    }

    private static String limit(String value, int length) { return value.substring(0, Math.min(value.length(), length)); }

    private record Shift(String code, int background, int foreground, String lunar, String mark, boolean holiday, String reminder) { }
    private record Schedule(YearMonth month, List<Shift> days, List<String> totals, double hours) { }
}
