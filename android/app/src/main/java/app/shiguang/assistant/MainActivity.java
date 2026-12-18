package app.shiguang.assistant;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // 自己写的插件要在 Bridge 创建之前登记，所以放在 super.onCreate 前面。
        registerPlugin(SystemInfoPlugin.class);
        registerPlugin(VoicePlugin.class);
        registerPlugin(LocalModelPlugin.class);
        registerPlugin(ShareInPlugin.class);
        registerPlugin(PlanKeyPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }
}
