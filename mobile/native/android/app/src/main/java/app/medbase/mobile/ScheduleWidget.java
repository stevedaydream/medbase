package app.medbase.mobile;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.view.View;
import android.widget.RemoteViews;
import java.time.LocalDate;
import java.time.YearMonth;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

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
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        int[] ids = manager.getAppWidgetIds(new ComponentName(context, ScheduleWidget.class));
        new ScheduleWidget().onUpdate(context, manager, ids);
    }

    @Override
    public void onUpdate(Context context, AppWidgetManager manager, int[] widgetIds) {
        RemoteViews widget = new RemoteViews(context.getPackageName(), R.layout.schedule_widget);
        Intent launch = new Intent(context, ScheduleActivity.class).setAction(ScheduleActivity.OPEN_WIDGET)
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        widget.setOnClickPendingIntent(R.id.widget, PendingIntent.getActivity(context, 0, launch,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));
        widget.removeAllViews(R.id.calendar);
        widget.setViewVisibility(R.id.message, View.VISIBLE);
        widget.setTextViewText(R.id.counts, "");

        LocalDate today = LocalDate.now();
        final Schedule month = parse(preferences(context).getString(SNAPSHOT, ""));
        if (month != null && month.month.equals(YearMonth.from(today))) {
            widget.setTextViewText(R.id.title, month.month.getYear() + " 年 " + month.month.getMonthValue() + " 月・我的班表");
            widget.setViewVisibility(R.id.message, View.GONE);
            RemoteViews weekdays = week(context);
            for (String day : WEEKDAYS) weekdays.addView(R.id.week, cell(context, day, null, false));
            widget.addView(R.id.calendar, weekdays);

            int start = month.month.atDay(1).getDayOfWeek().getValue() % 7;
            for (int row = 0; row < start + month.days.size(); row += 7) {
                RemoteViews week = week(context);
                for (int column = 0; column < 7; column++) {
                    int index = row + column - start;
                    boolean inMonth = index >= 0 && index < month.days.size();
                    Shift shift = inMonth ? month.days.get(index) : null;
                    week.addView(R.id.week, cell(context, inMonth ? String.valueOf(index + 1) : "",
                        shift, inMonth && index + 1 == today.getDayOfMonth()));
                }
                widget.addView(R.id.calendar, week);
            }
            widget.setTextViewText(R.id.counts, String.join("   ", month.totals));
        }
        manager.updateAppWidget(widgetIds, widget);
    }

    private static RemoteViews week(Context context) {
        return new RemoteViews(context.getPackageName(), R.layout.widget_week);
    }

    private static RemoteViews cell(Context context, String day, Shift shift, boolean today) {
        RemoteViews cell = new RemoteViews(context.getPackageName(), R.layout.widget_day);
        cell.setTextViewText(R.id.date, day);
        if (today) {
            cell.setTextColor(R.id.date, Color.WHITE);
            cell.setInt(R.id.date, "setBackgroundColor", Color.rgb(67, 56, 202));
        }
        if (shift != null && !shift.code.isEmpty()) {
            cell.setTextViewText(R.id.shift, shift.code);
            cell.setTextColor(R.id.shift, shift.foreground);
            cell.setInt(R.id.shift, "setBackgroundColor", shift.background);
        }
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
                shifts.add(new Shift(code, Color.parseColor(background), Color.parseColor(foreground)));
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
            return new Schedule(month, shifts, totals);
        } catch (JSONException | RuntimeException invalid) {
            return null;
        }
    }

    private record Shift(String code, int background, int foreground) { }
    private record Schedule(YearMonth month, List<Shift> days, List<String> totals) { }
}
