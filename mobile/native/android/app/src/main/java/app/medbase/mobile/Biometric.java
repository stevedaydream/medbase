package app.medbase.mobile;

import android.app.Activity;
import android.app.KeyguardManager;
import android.hardware.biometrics.BiometricManager.Authenticators;
import android.hardware.biometrics.BiometricPrompt;
import android.os.Build;
import android.os.CancellationSignal;
import java.util.function.Consumer;

/** 手機版閒置上鎖的生物辨識。WebView 預設沒有 WebAuthn，改由 App 跳出系統的指紋／臉部／螢幕鎖驗證。 */
final class Biometric {
    private Biometric() { }

    static void handle(Activity activity, String request, Consumer<String> reply) {
        if ("available".equals(request)) reply.accept("available:" + available(activity));
        else if ("verify".equals(request)) verify(activity, result -> reply.accept("verify:" + result));
    }

    private static boolean available(Activity activity) {
        return Build.VERSION.SDK_INT >= 29 && activity.getSystemService(KeyguardManager.class).isDeviceSecure();
    }

    private static void verify(Activity activity, Consumer<String> result) {
        if (Build.VERSION.SDK_INT < 29 || !available(activity)) {
            result.accept("error");
            return;
        }
        BiometricPrompt.Builder prompt = new BiometricPrompt.Builder(activity)
            .setTitle(activity.getString(R.string.biometric_title));
        if (Build.VERSION.SDK_INT >= 30) {
            prompt.setAllowedAuthenticators(Authenticators.BIOMETRIC_STRONG | Authenticators.DEVICE_CREDENTIAL);
        } else {
            prompt.setDeviceCredentialAllowed(true);
        }
        prompt.build().authenticate(new CancellationSignal(), activity.getMainExecutor(), new BiometricPrompt.AuthenticationCallback() {
            @Override
            public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult ignored) { result.accept("ok"); }

            @Override
            public void onAuthenticationError(int code, CharSequence message) {
                boolean cancelled = code == BiometricPrompt.BIOMETRIC_ERROR_USER_CANCELED
                    || code == BiometricPrompt.BIOMETRIC_ERROR_CANCELED || code == BiometricPrompt.BIOMETRIC_ERROR_TIMEOUT;
                result.accept(cancelled ? "cancel" : "error");
            }
        });
    }
}
