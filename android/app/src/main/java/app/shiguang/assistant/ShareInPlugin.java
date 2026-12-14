package app.shiguang.assistant;

import android.content.Intent;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * 别的应用“分享到拾光”的文字。只收纯文字，由用户决定挑出事项和时间、存成日记，还是不要。
 * 文字只交给页面：取走之后就把启动意图换成普通的启动，下次打开不会又冒出来一遍。
 */
@CapacitorPlugin(name = "ShareIn")
public class ShareInPlugin extends Plugin {
    /** 最多收多少字：和日记正文的长度上限一致，再长的只留前面这些 */
    private static final int LIMIT = 50_000;

    /** 这次打开应用时带着的那段分享文字；不是分享文字打开的，或者已经取过一次了，text 为 null */
    @PluginMethod
    public void take(PluginCall call) {
        String text = sharedText(getActivity().getIntent());
        if (text != null) getActivity().setIntent(new Intent(Intent.ACTION_MAIN));
        call.resolve(new JSObject().put("text", text == null ? "" : text));
    }

    /** 应用已经在开着的时候又分享了一次：马上告诉页面 */
    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        String text = sharedText(intent);
        if (text != null) notifyListeners("sharedText", new JSObject().put("text", text), true);
    }

    /** 这个意图里带着的分享文字。只认“发送纯文字”；没有文字时退而看标题 */
    private static String sharedText(Intent intent) {
        if (intent == null || !Intent.ACTION_SEND.equals(intent.getAction())) return null;
        if (!"text/plain".equals(intent.getType())) return null;
        CharSequence text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
        String value = text == null ? intent.getStringExtra(Intent.EXTRA_SUBJECT) : text.toString();
        if (value == null) return null;
        value = value.trim();
        if (value.isEmpty()) return null;
        return value.length() > LIMIT ? value.substring(0, LIMIT) : value;
    }
}
