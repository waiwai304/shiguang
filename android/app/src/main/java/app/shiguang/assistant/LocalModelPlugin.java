package app.shiguang.assistant;

import android.app.Activity;
import android.app.ActivityManager;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Process;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.ai.edge.litertlm.Backend;
import com.google.ai.edge.litertlm.Content;
import com.google.ai.edge.litertlm.Contents;
import com.google.ai.edge.litertlm.Conversation;
import com.google.ai.edge.litertlm.ConversationConfig;
import com.google.ai.edge.litertlm.Engine;
import com.google.ai.edge.litertlm.EngineConfig;
import com.google.ai.edge.litertlm.LogSeverity;
import com.google.ai.edge.litertlm.SamplerConfig;
import com.google.ai.edge.litertlm.ThinkingConfig;

import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Collections;
import java.util.concurrent.CancellationException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;

/** 安装固定的本机模型，或在进程内回答一个短文本请求。 */
@CapacitorPlugin(name = "LocalModel")
public class LocalModelPlugin extends Plugin {
    private static final String UNAVAILABLE = "本机大模型需要 64 位 ARM 安卓，建议配有至少 6 GB 内存";
    private static final int CONTEXT_TOKENS = 2048;
    private static final int MAX_REQUEST_BYTES = 4500;

    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final Object lock = new Object();
    private volatile Work active;
    private volatile boolean destroyed;
    private LocalModelArtifact artifact;
    // 由 worker 独占，切到后台和删除模型时释放。
    private Engine engine;

    @Override
    public void load() {
        artifact = new LocalModelArtifact(getContext().getApplicationContext());
    }

    @PluginMethod
    public void status(PluginCall call) {
        call.resolve(statusSnapshot());
    }

    @PluginMethod
    public void install(PluginCall call) {
        Work work = begin(call, "downloading", "正在下载模型");
        if (work == null) return;
        run(call, work, "下载失败，请检查网络后重试，也可以从文件导入模型", () -> {
            if (!artifact.installed()) {
                artifact.download(work::checkCanceled, bytes -> reportBytes(work, bytes), () -> verifying(work));
            }
            return null;
        });
    }

    @PluginMethod
    public void importModel(PluginCall call) {
        Work work = begin(call, "downloading", "请选择已下载的模型文件");
        if (work == null) return;
        if (artifact.installed()) {
            finish(work);
            call.resolve(statusSnapshot());
            return;
        }

        Intent picker = new Intent(Intent.ACTION_OPEN_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType("*/*")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        getBridge().executeOnMainThread(() -> {
            try {
                work.checkCanceled();
                startActivityForResult(call, picker, "pickedModel");
            } catch (CancellationException e) {
                finish(work);
                call.reject("已取消导入", "CANCELLED");
            } catch (RuntimeException e) {
                finish(work);
                call.reject("无法打开系统文件选择器", "UNAVAILABLE");
            }
        });
    }

    @ActivityCallback
    private void pickedModel(PluginCall call, ActivityResult result) {
        Work work = active;
        if (work == null) return;
        if (call == null) {
            finish(work);
            return;
        }
        Intent data = result.getData();
        Uri uri = data == null ? null : data.getData();
        if (result.getResultCode() != Activity.RESULT_OK || uri == null || work.canceled) {
            finish(work);
            call.reject("已取消导入", "CANCELLED");
            return;
        }
        if (!"content".equals(uri.getScheme())) {
            finish(work);
            call.reject("请用系统文件选择器选取本机模型文件", "FILE");
            return;
        }
        work.message = "正在导入模型";
        publish();
        run(call, work, "无法读取模型文件，请检查手机空间后重新选择", () -> {
            artifact.importModel(uri, work::checkCanceled, bytes -> reportBytes(work, bytes), () -> verifying(work));
            return null;
        });
    }

    @PluginMethod
    public void deleteModel(PluginCall call) {
        Work work = begin(call, "verifying", "正在删除本机模型");
        if (work == null) return;
        run(call, work, "删除模型失败，请重试", () -> {
            releaseEngine();
            artifact.deleteModel();
            return null;
        });
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        Work work = active;
        if (work != null) work.cancel();
        call.resolve();
    }

    @PluginMethod
    public void generate(PluginCall call) {
        if (!supported()) {
            call.reject(UNAVAILABLE, "UNAVAILABLE");
            return;
        }
        if (!artifact.installed()) {
            call.reject("请先在设置中安装本机大模型", "MISSING_MODEL");
            return;
        }
        String prompt = call.getString("prompt", "").trim();
        String system = call.getString("system", "").trim();
        if (prompt.isEmpty()) {
            call.reject("先写一句想问的话", "EMPTY_PROMPT");
            return;
        }
        if (prompt.getBytes(StandardCharsets.UTF_8).length + system.getBytes(StandardCharsets.UTF_8).length > MAX_REQUEST_BYTES) {
            call.reject("本机大模型一次能处理的内容有限，请缩短问题", "CONTEXT");
            return;
        }
        double temperature = clamp(call.getDouble("temperature", 0.7), 0.0, 2.0);
        double topP = clamp(call.getDouble("topP", 0.9), 0.01, 1.0);
        int maxTokens = Math.max(1, Math.min(512, call.getInt("maxTokens", 256)));
        Work work = begin(call, "generating", "正在用本机模型生成");
        if (work == null) return;
        run(call, work, "本机模型回答失败。可关闭其他应用后重试，或重新安装模型", () -> {
            String text = reply(work, system, prompt, temperature, topP, maxTokens);
            return new JSObject().put("text", text);
        });
    }

    private String reply(Work work, String system, String prompt, double temperature, double topP, int maxTokens)
        throws LocalModelArtifact.ModelFileException {
        ActivityManager manager = getContext().getSystemService(ActivityManager.class);
        if (manager != null) {
            ActivityManager.MemoryInfo memory = new ActivityManager.MemoryInfo();
            manager.getMemoryInfo(memory);
            if (memory.lowMemory || (engine == null && memory.availMem < 1536L * 1024 * 1024)) {
                releaseEngine();
                throw new LocalModelArtifact.ModelFileException("可用内存不足，请关闭其他应用后再试", "MEMORY");
            }
        }
        work.checkCanceled();
        if (engine == null) {
            Engine.Companion.setNativeMinLogSeverity(LogSeverity.ERROR);
            int threads = Math.max(1, Math.min(4, Runtime.getRuntime().availableProcessors()));
            Engine loaded = new Engine(new EngineConfig(
                artifact.model().getAbsolutePath(), new Backend.CPU(threads, null),
                null, null, CONTEXT_TOKENS, null, artifact.cacheDir().getAbsolutePath()
            ));
            loaded.initialize();
            engine = loaded;
        }
        work.checkCanceled();
        ConversationConfig config = new ConversationConfig(
            system.isEmpty() ? null : Contents.Companion.of(system),
            Collections.emptyList(), Collections.emptyList(),
            new SamplerConfig(20, topP, temperature, 0), false, null,
            Collections.singletonMap("enable_thinking", false), null, false,
            maxTokens, new ThinkingConfig(false, 0)
        );
        try (Conversation conversation = engine.createConversation(config)) {
            work.attach(conversation);
            try {
                StringBuilder text = new StringBuilder();
                for (Content content : conversation.sendMessage(prompt).getContents().getContents()) {
                    if (content instanceof Content.Text) text.append(((Content.Text) content).getText());
                }
                work.checkCanceled();
                String answer = text.toString().trim();
                if (answer.isEmpty()) throw new LocalModelArtifact.ModelFileException("本机模型没有给出文字回答，请换个短问题", "EMPTY_RESPONSE");
                return answer;
            } finally {
                work.detach();
            }
        }
    }

    @Override
    protected void handleOnStop() {
        Work work = active;
        if (work != null && "generating".equals(work.phase)) work.cancel();
        enqueueRelease();
        super.handleOnStop();
    }

    @Override
    protected void handleOnDestroy() {
        destroyed = true;
        Work work = active;
        if (work != null) work.cancel();
        enqueueRelease();
        worker.shutdown();
        super.handleOnDestroy();
    }

    private void enqueueRelease() {
        try {
            worker.execute(this::releaseEngine);
        } catch (RejectedExecutionException ignored) {
            // 销毁时已安排释放。
        }
    }

    private void releaseEngine() {
        if (engine == null) return;
        Engine closing = engine;
        engine = null;
        closing.close();
    }

    private static double clamp(double value, double low, double high) {
        return Math.max(low, Math.min(high, Double.isFinite(value) ? value : low));
    }

    private static boolean supported() {
        return Process.is64Bit() && Arrays.asList(Build.SUPPORTED_ABIS).contains("arm64-v8a");
    }

    private Work begin(PluginCall call, String phase, String message) {
        if (destroyed || !supported()) {
            call.reject(UNAVAILABLE, "UNAVAILABLE");
            return null;
        }
        Work work;
        synchronized (lock) {
            if (active != null) {
                call.reject("本机模型正在处理上一项操作，请稍等", "BUSY");
                return null;
            }
            active = work = new Work(phase, message);
        }
        publish();
        return work;
    }

    private void reportBytes(Work work, long bytes) {
        work.receivedBytes = bytes;
        publish();
    }

    private void verifying(Work work) {
        work.message = "正在核对模型文件";
        work.phase = "verifying";
        publish();
    }

    private void finish(Work work) {
        synchronized (lock) {
            if (active == work) active = null;
        }
        publish();
    }

    private void publish() {
        if (!destroyed) notifyListeners("progress", statusSnapshot());
    }

    private JSObject statusSnapshot() {
        Work work = active;
        boolean available = supported();
        boolean installed = available && artifact.installed();
        String phase = !available ? "unavailable" : work != null ? work.phase : installed ? "ready" : "missing";
        String message = !available ? UNAVAILABLE : work != null ? work.message : null;
        JSObject result = new JSObject()
            .put("phase", phase)
            .put("installed", installed)
            .put("model", LocalModelArtifact.NAME)
            .put("totalBytes", LocalModelArtifact.SIZE)
            .put("receivedBytes", installed ? LocalModelArtifact.SIZE : work != null ? work.receivedBytes : 0);
        if (message != null) result.put("message", message);
        return result;
    }

    private void run(PluginCall call, Work work, String fallbackMessage, Task action) {
        try {
            worker.execute(() -> {
                JSObject result = null;
                String message = null;
                String code = null;
                try {
                    work.checkCanceled();
                    result = action.perform();
                } catch (LocalModelArtifact.ModelFileException e) {
                    message = e.getMessage();
                    code = e.code;
                } catch (LinkageError e) {
                    message = "这台手机无法加载本机推理引擎";
                    code = "UNAVAILABLE";
                } catch (OutOfMemoryError e) {
                    message = "本机模型运行时内存不足，请关闭其他应用后重试";
                    code = "MEMORY";
                } catch (Exception e) {
                    message = fallbackMessage;
                    code = "MODEL_ERROR";
                } finally {
                    finish(work);
                }
                if (destroyed) return;
                if (work.canceled && code != null) call.reject("已取消", "CANCELLED");
                else if (code != null) call.reject(message, code);
                else call.resolve(result != null ? result : statusSnapshot());
            });
        } catch (RejectedExecutionException e) {
            finish(work);
            call.reject("应用已中断本机模型操作", "CANCELLED");
        }
    }

    @FunctionalInterface
    private interface Task {
        JSObject perform() throws Exception;
    }

    private static final class Work {
        volatile String phase;
        volatile String message;
        volatile long receivedBytes;
        volatile boolean canceled;
        private Conversation conversation;

        Work(String phase, String message) {
            this.phase = phase;
            this.message = message;
        }

        synchronized void attach(Conversation value) {
            checkCanceled();
            conversation = value;
        }

        synchronized void detach() {
            conversation = null;
        }

        synchronized void cancel() {
            if (canceled) return;
            canceled = true;
            if (conversation != null) {
                try {
                    conversation.cancelProcess();
                } catch (RuntimeException | LinkageError ignored) {
                    // 已标记取消，原生返回后直接丢掉这一轮。
                }
            }
        }

        void checkCanceled() {
            if (canceled) throw new CancellationException();
        }
    }
}

