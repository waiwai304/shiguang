package app.shiguang.assistant;

import android.content.Context;
import android.content.Intent;
import android.os.PowerManager;
import android.provider.Settings;
import android.view.WindowInsets;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** 提醒用到的省电状态与系统设置入口。 */
@CapacitorPlugin(name = "SystemInfo")
public class SystemInfoPlugin extends Plugin {
    /** 跳到系统里这个应用自己的通知设置页 */
    @PluginMethod
    public void openAppNotificationSettings(PluginCall call) {
        Intent intent = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
        intent.putExtra(Settings.EXTRA_APP_PACKAGE, getContext().getPackageName());
        call.resolve(new JSObject().put("opened", start(intent)));
    }

    /** 系统省电会不会拦下这个应用 */
    @PluginMethod
    public void power(PluginCall call) {
        call.resolve(new JSObject().put("ignoring", ignoringBatteryOptimizations()));
    }

    /**
     * 状态栏和手势条的实际高度（像素）。应用是 edge-to-edge 的（页面画到状态栏底下），
     * 网页里的 env(safe-area-inset-top) 在一部分机型的 WebView 上是 0，页面顶到状态栏里去了；
     * 这里直接问系统要真实的高度，交给页面当作让位的依据。
     */
    @PluginMethod
    public void safeInsets(PluginCall call) {
        int top = 0;
        int bottom = 0;
        android.view.View decor = getActivity() != null ? getActivity().getWindow().getDecorView() : null;
        if (decor != null && decor.getRootWindowInsets() != null) {
            android.graphics.Insets system = decor.getRootWindowInsets().getInsets(WindowInsets.Type.systemBars());
            if (system != null) {
                top = system.top;
                bottom = system.bottom;
            }
        }
        call.resolve(new JSObject().put("top", pxToDp(top)).put("bottom", pxToDp(bottom)));
    }

    /** 页面按 CSS 像素排版，把物理像素换成密度无关像素 */
    private double pxToDp(int px) {
        return Math.round(px / getContext().getResources().getDisplayMetrics().density * 100.0) / 100.0;
    }

    /**
     * 打开系统的“电池优化”列表，让用户自己把拾光设成“不限制”。
     * 不用 ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS：那需要申请“忽略电池优化”的权限，
     * 是安全软件常见的灰色软件特征。用户手动设置的效果一样。
     */
    @PluginMethod
    public void openBatterySettings(PluginCall call) {
        Intent intent = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
        call.resolve(new JSObject().put("opened", start(intent)));
    }

    private boolean start(Intent intent) {
        try {
            getActivity().startActivity(intent);
            return true;
        } catch (Exception ex) {
            return false;
        }
    }

    private boolean ignoringBatteryOptimizations() {
        PowerManager pm = (PowerManager) getContext().getSystemService(Context.POWER_SERVICE);
        return pm != null && pm.isIgnoringBatteryOptimizations(getContext().getPackageName());
    }
}
