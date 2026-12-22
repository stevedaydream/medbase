package app.medbase.mobile;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.util.Collections;

public final class ScheduleActivity extends Activity {
    private static final String ORIGIN = "https://medbase-mobile.vercel.app";
    private static final String SCHEDULE = ORIGIN + "/schedule";
    static final String OPEN_WIDGET = "app.medbase.mobile.OPEN_WIDGET";
    private WebView browser;

    @Override
    public void onCreate(Bundle state) {
        super.onCreate(state);
        browser = new WebView(this);
        browser.setOnApplyWindowInsetsListener((view, insets) -> {
            view.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            return insets;
        });
        setContentView(browser);
        browser.getSettings().setJavaScriptEnabled(true);
        browser.getSettings().setDomStorageEnabled(true);
        browser.getSettings().setAllowFileAccess(false);
        browser.getSettings().setAllowContentAccess(false);
        browser.getSettings().setUserAgentString(browser.getSettings().getUserAgentString() + " MedBaseAndroid/" + version());
        browser.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                // WebView 不會下載檔案，更新用的 APK 交給瀏覽器。
                String path = request.getUrl().getPath();
                boolean download = path != null && path.startsWith("/downloads/");
                if (trusted(request.getUrl()) && !download) return false;
                if (request.isForMainFrame() && "https".equals(request.getUrl().getScheme())) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, request.getUrl()));
                    } catch (ActivityNotFoundException ignored) {
                        // No external browser is installed.
                    }
                }
                return true;
            }
        });
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(browser, "medbaseScheduleWidget", Collections.singleton(ORIGIN),
                (view, message, sourceOrigin, isMainFrame, reply) -> {
                    if (isMainFrame && trusted(sourceOrigin)) ScheduleWidget.save(this, message.getData());
                });
            WebViewCompat.addWebMessageListener(browser, "medbaseBiometric", Collections.singleton(ORIGIN),
                (view, message, sourceOrigin, isMainFrame, reply) -> {
                    if (isMainFrame && trusted(sourceOrigin)) Biometric.handle(this, message.getData(), reply::postMessage);
                });
        }
        if (state == null || browser.restoreState(state) == null) showSchedule(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        showSchedule(intent);
    }

    @Override
    protected void onStart() {
        super.onStart();
        ScheduleWidget.refreshAll(this);
    }

    @Override
    protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        browser.saveState(state);
    }

    private void showSchedule(Intent intent) {
        browser.loadUrl(OPEN_WIDGET.equals(intent.getAction()) ? SCHEDULE + "?tab=all" : SCHEDULE);
    }

    /** 手機版網頁用來判斷是否有新版。 */
    private String version() {
        try {
            return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
        } catch (PackageManager.NameNotFoundException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    private static boolean trusted(Uri uri) {
        return "https".equals(uri.getScheme()) && "medbase-mobile.vercel.app".equals(uri.getHost())
            && (uri.getPort() == -1 || uri.getPort() == 443);
    }
}
