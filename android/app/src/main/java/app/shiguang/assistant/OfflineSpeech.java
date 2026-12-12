package app.shiguang.assistant;

import android.content.Context;
import android.content.res.AssetManager;
import android.os.SystemClock;

import org.json.JSONException;
import org.json.JSONObject;
import org.vosk.Model;
import org.vosk.Recognizer;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.Arrays;

/**
 * 内置的离线语音识别：模型装在安装包里，不用 Key、不联网，录音不出手机。
 * 识别引擎是开源的 Vosk，中文小模型 44 MB 左右。第一次用要先把模型从安装包里解到应用自己的目录里，
 * 之后每次打开应用、第一次用语音时把它加载进内存（一两秒）。
 * 这一段只管“模型”和“把声音换成字”；麦克风、什么时候算说完，在 VoicePlugin 里。
 * 引擎加载失败时（比如这台手机装不了它的原生库）把原因放在 failure 里，由界面告诉用户，不让应用崩。
 */
final class OfflineSpeech {
    /** 模型在安装包里的位置（源码里是 android/app/src/main/assets/models/…） */
    static final String ASSET_DIR = "models/vosk-model-small-cn-0.22";
    /** 安装包里没带上模型时的说法 */
    static final String NOT_BUNDLED = "这个安装包里没有内置的识别模型";
    /** 录音都停了、引擎还没加载好时，最多再等这么久 */
    static final long LOAD_WAIT_MS = 20_000;
    private static final float SAMPLE_RATE = 16000.0f;

    private final Context context;
    /** 下面的字段都在 lock 里读写：录音线程在喂声音，后台线程在加载模型 */
    private final Object lock = new Object();
    private Model model = null;
    /** 正在听的这一段的识别器；null 表示还没建（引擎没加载好，或者没在听） */
    private Recognizer session = null;
    /** 引擎加载好之前听到的声音，先攒在这儿，加载好了一起喂进去（最多 28 秒，不到 1 MB） */
    private ArrayList<byte[]> waiting = new ArrayList<>();
    /** 说一段、停一下，算一段 */
    private ArrayList<String> finals = new ArrayList<>();
    /** 最后那段还没说完的部分 */
    private String partial = "";
    /** 引擎加载不了或者出了错的原因 */
    private String failure = null;
    /** 这一段认不了了 */
    private boolean broken = false;

    OfflineSpeech(Context context) {
        this.context = context.getApplicationContext();
    }

    private static String describe(Throwable err) {
        String message = err.getMessage();
        return message == null || message.trim().isEmpty() ? err.getClass().getSimpleName() : message;
    }

    /** 模型文件在安装包里吗 */
    static boolean bundled(Context context) {
        try (InputStream probe = context.getAssets().open(ASSET_DIR + "/am/final.mdl")) {
            return probe != null;
        } catch (IOException | RuntimeException err) {
            return false;
        }
    }

    /** 引擎已经在内存里了 */
    boolean isReady() {
        synchronized (lock) {
            return model != null;
        }
    }

    /** 这一段认不了了（引擎没加载起来）：原因在这；null 表示没出事 */
    String failure() {
        synchronized (lock) {
            return broken ? failure : null;
        }
    }

    /** 这一段认不了了 */
    boolean isBroken() {
        synchronized (lock) {
            return broken;
        }
    }

    /**
     * 把引擎准备好（第一次要先把模型解出来）。会等几秒，只能在后台线程上调。
     * 返回 null 表示好了，否则是失败的原因；正在听的那一段要是也在等，会把它叫醒。
     */
    String prepare() {
        synchronized (lock) {
            // 已经在内存里了就别再加载一份（提前加载和录音线程可能前后脚各要一次）
            if (model != null) return null;
        }
        try {
            File dir = unpackModel();
            Model loaded = new Model(dir.getAbsolutePath());
            synchronized (lock) {
                model = loaded;
                failure = null;
                broken = false;
                lock.notifyAll();
            }
            return null;
        } catch (IOException | RuntimeException | Error err) {
            // Error 也接住：原生库加载不了是 LinkageError，手机内存不够是 OutOfMemoryError，都不能让应用闪退
            String message = "内置的识别引擎加载不了：" + describe(err);
            synchronized (lock) {
                failure = message;
                lock.notifyAll();
            }
            return message;
        }
    }

    /** 把模型从内存里放掉（切到后台时）。下次用再加载，一两秒 */
    void release() {
        Model old;
        synchronized (lock) {
            closeSessionLocked();
            old = model;
            model = null;
        }
        if (old != null) {
            try {
                old.close();
            } catch (RuntimeException ignored) {
                // 已经放掉了
            }
        }
    }

    /** 开始听新的一段：上一段的字清掉。上一次没加载成也要重新试，所以原因也清掉 */
    void start() {
        synchronized (lock) {
            closeSessionLocked();
            broken = false;
            failure = null;
        }
    }

    /**
     * 喂一帧声音（16 位单声道 16 kHz）。引擎还在加载时先替它攒着。
     * 返回这一段到目前为止认出来的字变了没有（变了界面要刷新）。
     */
    boolean feed(byte[] frame, int length) {
        synchronized (lock) {
            if (broken) return false;
            if (session == null) {
                if (failure != null) {
                    broken = true;
                    return true;
                }
                if (model == null) {
                    waiting.add(Arrays.copyOf(frame, length));
                    return false;
                }
                if (!openSessionLocked()) return true;
                for (byte[] held : waiting) recognizeLocked(held, held.length);
                waiting = new ArrayList<>();
                if (broken) return true;
            }
            return recognizeLocked(frame, length);
        }
    }

    /** 到此为止认出来的字：说完的几段，加上没说完的那半截。给界面露个脸用 */
    ArrayList<String> segments() {
        synchronized (lock) {
            return segmentsLocked();
        }
    }

    /**
     * 这一段到此为止，把认出来的几段交出来（每说一段、停顿一下算一段，没有标点）。
     * 引擎还在加载时最多再等 waitMs 毫秒；等不到就让 failure() 有值。
     */
    ArrayList<String> finish(long waitMs) {
        synchronized (lock) {
            long deadline = SystemClock.elapsedRealtime() + waitMs;
            while (session == null && !broken && failure == null && !waiting.isEmpty() && model == null) {
                long left = deadline - SystemClock.elapsedRealtime();
                if (left <= 0) break;
                try {
                    lock.wait(left);
                } catch (InterruptedException err) {
                    Thread.currentThread().interrupt();
                    break;
                }
            }
            if (session == null && !broken && !waiting.isEmpty()) {
                if (model == null) {
                    if (failure == null) failure = "内置的识别引擎加载得太慢，没能听这一句，再试一次";
                    broken = true;
                } else if (openSessionLocked()) {
                    for (byte[] held : waiting) recognizeLocked(held, held.length);
                    waiting = new ArrayList<>();
                }
            }
            if (session != null) {
                // 最后没说完的那半截也让它认出来
                String tail = textOf(session.getFinalResult(), "text");
                if (!tail.isEmpty()) finals.add(tail);
            }
            ArrayList<String> out = new ArrayList<>(finals);
            closeSessionLocked();
            return out;
        }
    }

    /** 这一句不要了 */
    void drop() {
        synchronized (lock) {
            closeSessionLocked();
        }
    }

    /**
     * 把一整段已经录好的声音（16 位单声道 16 kHz）认成文字，和边录边认给的是同一种“几段话”。
     * 引擎没加载好时先加载，会等几秒，只能在后台线程上调；认不了时 failure() 有值。
     */
    ArrayList<String> recognize(byte[] pcm) {
        String problem = prepare();
        synchronized (lock) {
            closeSessionLocked();
            broken = false;
            if (problem != null) {
                failure = problem;
                broken = true;
                return new ArrayList<>();
            }
            if (!openSessionLocked()) return new ArrayList<>();
            byte[] frame = new byte[3200];
            for (int at = 0; at < pcm.length; at += frame.length) {
                int count = Math.min(frame.length, pcm.length - at);
                System.arraycopy(pcm, at, frame, 0, count);
                recognizeLocked(frame, count);
                if (broken) return new ArrayList<>();
            }
            String tail = textOf(session.getFinalResult(), "text");
            if (!tail.isEmpty()) finals.add(tail);
            ArrayList<String> out = new ArrayList<>(finals);
            closeSessionLocked();
            return out;
        }
    }

    private boolean openSessionLocked() {
        try {
            session = new Recognizer(model, SAMPLE_RATE);
            return true;
        } catch (IOException | RuntimeException | Error err) {
            session = null;
            failure = "内置的识别引擎启动不了：" + describe(err);
            broken = true;
            return false;
        }
    }

    private boolean recognizeLocked(byte[] pcm, int length) {
        boolean changed = false;
        try {
            if (session.acceptWaveForm(pcm, length)) {
                String done = textOf(session.getResult(), "text");
                if (!done.isEmpty()) finals.add(done);
                changed = true;
            }
            String now = textOf(session.getPartialResult(), "partial");
            if (!now.equals(partial)) {
                partial = now;
                changed = true;
            }
        } catch (RuntimeException | Error err) {
            failure = "内置的识别引擎出了错：" + describe(err);
            closeSessionLocked();
            broken = true;
            changed = true;
        }
        return changed;
    }

    private ArrayList<String> segmentsLocked() {
        ArrayList<String> out = new ArrayList<>(finals);
        if (!partial.isEmpty()) out.add(partial);
        return out;
    }

    private void closeSessionLocked() {
        Recognizer old = session;
        session = null;
        finals = new ArrayList<>();
        partial = "";
        waiting = new ArrayList<>();
        if (old != null) {
            try {
                old.close();
            } catch (RuntimeException ignored) {
                // 已经收掉了
            }
        }
    }

    /** 识别引擎给的是一小段 JSON：{"text": "…"} 或者 {"partial": "…"} */
    private static String textOf(String json, String key) {
        if (json == null || json.isEmpty()) return "";
        try {
            String text = new JSONObject(json).optString(key, "");
            return text == null ? "" : text.trim();
        } catch (JSONException | RuntimeException err) {
            return "";
        }
    }

    /** 模型解到应用自己的目录里；解过一次（有记号）就不再解 */
    private File unpackModel() throws IOException {
        File dir = new File(context.getFilesDir(), ASSET_DIR);
        File mark = new File(dir, "unpacked");
        if (mark.isFile()) return dir;
        deleteTree(dir);
        copyTree(context.getAssets(), ASSET_DIR, dir);
        if (!mark.createNewFile()) throw new IOException("没能记下模型已经解好");
        return dir;
    }

    private static void copyTree(AssetManager assets, String from, File to) throws IOException {
        if (!to.isDirectory() && !to.mkdirs()) throw new IOException("建不了目录 " + to);
        String[] entries = assets.list(from);
        if (entries == null) return;
        for (String name : entries) {
            String sub = from + "/" + name;
            File target = new File(to, name);
            String[] children = assets.list(sub);
            if (children != null && children.length > 0) copyTree(assets, sub, target);
            else copyFile(assets, sub, target);
        }
    }

    private static void copyFile(AssetManager assets, String from, File to) throws IOException {
        try (InputStream in = assets.open(from); FileOutputStream out = new FileOutputStream(to)) {
            byte[] buffer = new byte[128 * 1024];
            for (int read; (read = in.read(buffer)) > 0; ) out.write(buffer, 0, read);
        }
    }

    private static void deleteTree(File file) {
        File[] children = file.listFiles();
        if (children != null) for (File child : children) deleteTree(child);
        //noinspection ResultOfMethodCallIgnored
        file.delete();
    }
}
