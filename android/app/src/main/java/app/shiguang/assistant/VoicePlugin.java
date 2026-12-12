package app.shiguang.assistant;

import android.Manifest;
import android.content.Intent;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.media.audiofx.AudioEffect;
import android.media.audiofx.AutomaticGainControl;
import android.media.audiofx.NoiseSuppressor;
import android.os.Bundle;
import android.os.SystemClock;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.util.Base64;

import androidx.annotation.Nullable;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import com.getcapacitor.plugin.util.HttpRequestHandler;

import java.io.ByteArrayOutputStream;
import java.net.SocketTimeoutException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 语音对话：应用自己听、自己说，不经过输入法。把说的话换成文字有三条路（见 OfflineSpeech 和下面的系统识别）：
 *   · 内置的离线识别：模型装在安装包里，不用 Key、不联网，录音不出手机；
 *   · 手机系统自带的语音识别：不用 Key，厂商或谷歌的引擎，一般要联网，国行手机多半没有；
 *   · 用户填的模型接口：录音 16 kHz 单声道，只放在内存里，不写文件，由原生层直接发出去（页面只拿到文字）。
 *   · 朗读：用手机自带的语音引擎读中文。
 * 只在页面开着、用户点了话筒之后才听；切到后台就停了。
 */
@CapacitorPlugin(
    name = "Voice",
    permissions = { @Permission(alias = "mic", strings = { Manifest.permission.RECORD_AUDIO }) }
)
public class VoicePlugin extends Plugin {
    /** 听写接口一次最多收 30 秒，这里留一点余量 */
    static final long MAX_RECORD_MS = 28_000;
    /** 这么久还没听到人说话，就不听了 */
    private static final long NO_SPEECH_MS = 10_000;
    /** 开口之后连续这么久没声音，算说完了 */
    private static final long SILENCE_MS = 1500;
    private static final int SAMPLE_RATE = 16000;
    /** 一帧 100 毫秒 */
    private static final int FRAME = SAMPLE_RATE / 10;
    /** 音量（均方根）到这个数以上才算有人说话 */
    private static final double SPEECH_MIN_RMS = 250;
    /** 低于最近两秒里最大音量的这个比例算停顿 */
    private static final double SPEAK_RATIO = 0.15;
    /** “最近的最大音量”每过一帧衰减一点，两秒左右减半 */
    private static final double PEAK_DECAY = 0.965;

    private static VoicePlugin instance = null;

    private final Object micLock = new Object();
    // 这几个要跨线程看（插件的调用线程、录音线程、界面线程），所以是 volatile
    private volatile boolean recording = false;
    private volatile boolean discardOnStop = false;
    private volatile boolean stopRequested = false;
    private AudioRecord recorder = null;
    /** 刚录完、还没听写的那一段（WAV）；听写完或者页面说不要了就清掉 */
    private byte[] heldRecording = null;
    private long heldDurationMs = 0;
    /** 每一段录音一个编号：录音线程用它认自己那一段的事件，页面也是 */
    private int recordSeq = 0;
    /** 内置的离线识别引擎；load() 里建 */
    @Nullable
    private volatile OfflineSpeech offline = null;
    /** 模型的加载和放掉都排在这一个线程上，免得一边加载一边放 */
    private final ExecutorService loader = Executors.newSingleThreadExecutor();

    private final Object ttsLock = new Object();
    private TextToSpeech tts = null;
    /** 语音引擎初始化的结果；null 表示还在启动 */
    @Nullable
    private Integer ttsStatus = null;
    private boolean ttsChinese = false;
    private volatile boolean speaking = false;
    private String speakingId = null;
    private long utteranceSeq = 0;

    /** 系统自带的语音识别：必须只在界面线程上创建和使用；null 表示没在听 */
    @Nullable
    private volatile SpeechRecognizer recognizer = null;
    private int systemSeq = 0;
    /** 这次要权限之后接着做哪一件事：record 走录音听写，system 走系统识别 */
    private volatile String pendingAfterPermission = "record";

    private final ExecutorService uploader = Executors.newSingleThreadExecutor();

    @Override
    public void load() {
        instance = this;
        offline = new OfflineSpeech(getContext());
        getBridge().executeOnMainThread(this::initTts);
    }

    @Override
    protected void handleOnStop() {
        // 切到后台：不录了，也不读了；模型占的内存也放掉（下次用再加载）
        synchronized (micLock) {
            if (recording) {
                discardOnStop = true;
                stopRequested = true;
            }
        }
        OfflineSpeech engine = offline;
        if (engine != null) loadInBackground(engine::release);
        stopSpeechNow();
        releaseRecognizer();
        super.handleOnStop();
    }

    @Override
    protected void handleOnDestroy() {
        if (instance == this) instance = null;
        discardOnStop = true;
        stopRequested = true;
        uploader.shutdownNow();
        loader.shutdownNow();
        releaseRecognizer();
        // 还在加载的模型不用等；已经加载好的放掉
        OfflineSpeech speech = offline;
        if (speech != null && speech.isReady()) speech.release();
        TextToSpeech engine;
        synchronized (ttsLock) {
            engine = tts;
            tts = null;
        }
        if (engine != null) {
            try {
                engine.stop();
                engine.shutdown();
            } catch (RuntimeException ignored) {
                // 引擎已经不在了
            }
        }
        super.handleOnDestroy();
    }

    private static String describe(Throwable err) {
        String message = err.getMessage();
        return message == null || message.trim().isEmpty() ? err.getClass().getSimpleName() : message;
    }

    /** 排到加载线程上；应用正在关掉、线程已经收了的时候就不用做了 */
    private void loadInBackground(Runnable work) {
        try {
            loader.execute(work);
        } catch (RuntimeException ignored) {
            // 加载线程已经关了（应用在退出）
        }
    }

    private void emit(String event, JSObject data) {
        try {
            getBridge().executeOnMainThread(() -> {
                if (instance != null) instance.notifyListeners(event, data);
            });
        } catch (RuntimeException ignored) {
            // 页面已经不在了，这次事件没人听
        }
    }

    // ───────────── 状态 ─────────────

    private String ttsState() {
        synchronized (ttsLock) {
            if (ttsStatus == null) return "loading";
            if (ttsStatus != TextToSpeech.SUCCESS) return "unavailable";
            return ttsChinese ? "ready" : "noChinese";
        }
    }

    @PluginMethod
    public void status(PluginCall call) {
        JSObject res = new JSObject();
        res.put("recording", recording);
        res.put("speaking", speaking);
        res.put("tts", ttsState());
        res.put("maxMs", MAX_RECORD_MS);
        PermissionState mic = getPermissionState("mic");
        res.put("mic", mic == null ? "prompt" : mic.toString());
        res.put("recognizer", systemRecognizerAvailable());
        // 安装包里带了离线识别模型吗（带了也不用 Key、不联网）；offlineReady 是它已经加载进内存了
        OfflineSpeech engine = offline;
        res.put("offline", offlineBundled());
        res.put("offlineReady", engine != null && engine.isReady());
        call.resolve(res);
    }

    private boolean systemRecognizerAvailable() {
        try {
            return SpeechRecognizer.isRecognitionAvailable(getContext());
        } catch (RuntimeException err) {
            return false;
        }
    }

    /** 提前把内置的识别引擎加载进内存：进页面时调一下，点话筒时就不用等它（第一次要先把模型解出来，会慢一些） */
    @PluginMethod
    public void warmOffline(PluginCall call) {
        OfflineSpeech engine = offline;
        if (engine == null || !OfflineSpeech.bundled(getContext())) {
            call.reject(OfflineSpeech.NOT_BUNDLED, "UNAVAILABLE");
            return;
        }
        if (engine.isReady()) {
            JSObject done = new JSObject();
            done.put("ready", true);
            done.put("cold", false);
            call.resolve(done);
            return;
        }
        loadInBackground(() -> {
            String failure = engine.prepare();
            if (failure != null) {
                call.reject(failure, "OFFLINE_FAILED");
                return;
            }
            JSObject done = new JSObject();
            done.put("ready", true);
            done.put("cold", true);
            call.resolve(done);
        });
    }

    // ───────────── 录音 ─────────────

    /** 开始录一句话。offline 为真时用内置的离线引擎边录边认，录音停了文字直接从 recordingStopped 事件里给页面 */
    @PluginMethod
    public void startRecording(PluginCall call) {
        synchronized (micLock) {
            if (recording) {
                call.reject("已经在听了", "BUSY");
                return;
            }
            heldRecording = null;
        }
        if (Boolean.TRUE.equals(call.getBoolean("offline")) && !offlineBundled()) {
            call.reject(OfflineSpeech.NOT_BUNDLED, "UNAVAILABLE");
            return;
        }
        // 读回答的声音不该被录进去
        stopSpeechNow();
        if (getPermissionState("mic") != PermissionState.GRANTED) {
            pendingAfterPermission = "record";
            requestPermissionForAlias("mic", call, "micPermissionCallback");
            return;
        }
        beginRecording(call);
    }

    private boolean offlineBundled() {
        OfflineSpeech engine = offline;
        return engine != null && OfflineSpeech.bundled(getContext());
    }

    @PermissionCallback
    private void micPermissionCallback(PluginCall call) {
        if (call == null) return;
        if (getPermissionState("mic") == PermissionState.GRANTED) {
            if ("system".equals(pendingAfterPermission)) beginSystemListening(call);
            else beginRecording(call);
        } else {
            call.reject("拾光要用麦克风才能听你说话。到系统设置里允许“麦克风”后再试", "PERMISSION");
        }
    }

    private void beginRecording(PluginCall call) {
        boolean autoStop = !Boolean.FALSE.equals(call.getBoolean("autoStop"));
        final boolean useOffline = Boolean.TRUE.equals(call.getBoolean("offline"));
        final OfflineSpeech engine = useOffline ? offline : null;
        if (useOffline && engine == null) {
            call.reject(OfflineSpeech.NOT_BUNDLED, "UNAVAILABLE");
            return;
        }
        AudioRecord record;
        try {
            int minBuffer = AudioRecord.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
            if (minBuffer <= 0) minBuffer = SAMPLE_RATE * 2;
            record = new AudioRecord(MediaRecorder.AudioSource.MIC, SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, minBuffer * 4);
        } catch (RuntimeException err) {
            call.reject("这台手机的麦克风打不开：" + describe(err), "FAILED");
            return;
        }
        if (record.getState() != AudioRecord.STATE_INITIALIZED) {
            record.release();
            call.reject("麦克风现在用不了，可能正被别的应用占用", "BUSY");
            return;
        }
        List<AudioEffect> effects = boostVoice(record.getAudioSessionId());
        try {
            record.startRecording();
        } catch (IllegalStateException err) {
            releaseEffects(effects);
            record.release();
            call.reject("录音没能开始：" + describe(err), "FAILED");
            return;
        }
        if (record.getRecordingState() != AudioRecord.RECORDSTATE_RECORDING) {
            releaseEffects(effects);
            record.release();
            call.reject("录音没能开始，麦克风没有在录", "FAILED");
            return;
        }
        synchronized (micLock) {
            recorder = record;
            discardOnStop = false;
            stopRequested = false;
            recording = true;
        }
        final AudioRecord active = record;
        final boolean detectPause = autoStop;
        final int seq = ++recordSeq;
        // 引擎没加载好也不要紧：录音线程一边录一边等它（见 capture）
        new Thread(() -> capture(active, detectPause, effects, seq, engine), "shiguang-voice-record").start();

        JSObject res = new JSObject();
        res.put("started", true);
        res.put("seq", seq);
        res.put("maxMs", MAX_RECORD_MS);
        // 录音停了之后、引擎还没加载好时，原生层最多再等这么久才交文字
        res.put("waitMs", engine == null ? 0 : OfflineSpeech.LOAD_WAIT_MS);
        call.resolve(res);
    }

    /** 手机支持的话，降噪、自动增益都打开：听得清楚一点，判断“说完了没有”也稳一点。返回开了的效果，录音结束时释放 */
    private List<AudioEffect> boostVoice(int sessionId) {
        List<AudioEffect> opened = new ArrayList<>();
        try {
            if (NoiseSuppressor.isAvailable()) {
                NoiseSuppressor suppressor = NoiseSuppressor.create(sessionId);
                if (suppressor != null) {
                    suppressor.setEnabled(true);
                    opened.add(suppressor);
                }
            }
        } catch (RuntimeException ignored) {
            // 这台手机没有这个效果
        }
        try {
            if (AutomaticGainControl.isAvailable()) {
                AutomaticGainControl gain = AutomaticGainControl.create(sessionId);
                if (gain != null) {
                    gain.setEnabled(true);
                    opened.add(gain);
                }
            }
        } catch (RuntimeException ignored) {
            // 这台手机没有这个效果
        }
        return opened;
    }

    private static void releaseEffects(List<AudioEffect> effects) {
        for (AudioEffect effect : effects) {
            try {
                effect.release();
            } catch (RuntimeException ignored) {
                // 已经释放过了
            }
        }
    }

    /**
     * 录音线程：一帧一帧地取，同时看音量，判断说完了没有。
     * engine 不为空时是内置的离线识别：一边录一边认，认出来的字从 recordingPartial 里给页面看，
     * 录音停了把几段文字放进 recordingStopped；这时录音不用再交给任何人。
     */
    private void capture(AudioRecord record, boolean detectPause, List<AudioEffect> effects, int seq, @Nullable OfflineSpeech engine) {
        ByteArrayOutputStream pcm = new ByteArrayOutputStream(SAMPLE_RATE * 2 * 8);
        short[] samples = new short[FRAME];
        byte[] bytes = new byte[FRAME * 2];
        long startedAt = SystemClock.elapsedRealtime();
        long lastLevelAt = 0;
        long lastPartialAt = 0;
        boolean hasSpeech = false;
        double peak = 0;
        long silenceMs = 0;
        String reason = "manual";
        if (engine != null) {
            engine.start();
            // 还没加载进内存（或者上一次没加载成）：现在加载，录音线程先把声音攒着
            if (!engine.isReady()) loadInBackground(engine::prepare);
        }
        try {
            while (true) {
                if (stopRequested) {
                    reason = discardOnStop ? "cancelled" : "manual";
                    break;
                }
                int read = record.read(samples, 0, FRAME);
                if (read <= 0) {
                    reason = discardOnStop ? "cancelled" : "error";
                    break;
                }
                double sum = 0;
                for (int i = 0; i < read; i++) {
                    int value = samples[i];
                    bytes[i * 2] = (byte) (value & 0xff);
                    bytes[i * 2 + 1] = (byte) ((value >> 8) & 0xff);
                    sum += (double) value * value;
                }
                if (engine == null) pcm.write(bytes, 0, read * 2);
                double rms = Math.sqrt(sum / read);
                long elapsed = SystemClock.elapsedRealtime() - startedAt;

                peak = Math.max(rms, peak * PEAK_DECAY);
                boolean loud = rms >= Math.max(SPEECH_MIN_RMS, peak * SPEAK_RATIO);
                if (rms >= SPEECH_MIN_RMS) hasSpeech = true;
                if (loud) silenceMs = 0;
                else if (hasSpeech) silenceMs += read * 1000L / SAMPLE_RATE;

                if (elapsed - lastLevelAt >= 200) {
                    lastLevelAt = elapsed;
                    JSObject level = new JSObject();
                    level.put("level", levelOf(rms));
                    level.put("speaking", loud);
                    if (hasListeners("recordingLevel")) emit("recordingLevel", level);
                }

                if (engine != null && engine.feed(bytes, read * 2)) {
                    if (engine.isBroken()) {
                        reason = discardOnStop ? "cancelled" : "error";
                        break;
                    }
                    // 字变了：让页面把听到现在的话露出来（别太勤）
                    if (elapsed - lastPartialAt >= 240) {
                        lastPartialAt = elapsed;
                        if (hasListeners("recordingPartial")) emit("recordingPartial", partialEvent(seq, engine.segments()));
                    }
                }

                if (elapsed >= MAX_RECORD_MS) {
                    reason = "maxduration";
                    break;
                }
                if (detectPause) {
                    if (!hasSpeech && elapsed >= NO_SPEECH_MS) {
                        reason = "nospeech";
                        break;
                    }
                    if (hasSpeech && silenceMs >= SILENCE_MS) {
                        reason = "autospeech";
                        break;
                    }
                }
            }
        } catch (RuntimeException err) {
            reason = discardOnStop ? "cancelled" : "error";
        } finally {
            synchronized (micLock) {
                recording = false;
                if (recorder == record) recorder = null;
            }
            try {
                record.stop();
            } catch (IllegalStateException ignored) {
                // 本来就没在录
            }
            releaseEffects(effects);
            record.release();
        }

        long recordedMs = SystemClock.elapsedRealtime() - startedAt;

        // 录音停了，离线引擎却还在加载：跟页面说一声，让它把“正在听”换成“正在转文字”
        if (engine != null && !"cancelled".equals(reason) && !engine.isReady() && !engine.isBroken()) {
            JSObject waiting = new JSObject();
            waiting.put("seq", seq);
            if (hasListeners("recordingWaiting")) emit("recordingWaiting", waiting);
        }

        // 认出来的几段话；engine 为空（交给模型接口听写）时是空的
        List<String> segments = new ArrayList<>();
        String failure = null;
        if (engine != null) {
            if ("cancelled".equals(reason)) {
                engine.drop();
            } else {
                segments = engine.finish(OfflineSpeech.LOAD_WAIT_MS);
                failure = engine.failure();
                // 引擎没加载起来、或者认的时候出了错：这一段听不成，原因告诉页面
                if (failure != null) reason = "error";
                else if (reason.equals("error")) failure = "录音没有正常结束，再试一次";
                // 音量上没看出来有人说话，引擎却认出了字：以它为准
                else if ("nospeech".equals(reason) && !segments.isEmpty()) reason = "autospeech";
            }
        }

        byte[] audio = pcm.toByteArray();
        long durationMs = engine == null ? audio.length / (SAMPLE_RATE * 2 / 1000) : recordedMs;
        if (engine != null) {
            // 声音只在内存里过了一遍识别，没有要交出去的录音
            audio = new byte[0];
        }
        if ("cancelled".equals(reason)) {
            audio = new byte[0];
        }
        synchronized (micLock) {
            heldRecording = audio.length > 0 ? toWav(audio) : null;
            heldDurationMs = durationMs;
        }
        JSObject data = new JSObject();
        data.put("seq", seq);
        data.put("reason", reason);
        data.put("durationMs", durationMs);
        if (engine != null) {
            JSArray heard = new JSArray();
            for (String piece : segments) heard.put(piece);
            data.put("segments", heard);
            if (failure != null) data.put("error", failure);
        }
        emit("recordingStopped", data);
    }

    private static JSObject partialEvent(int seq, List<String> segments) {
        JSArray heard = new JSArray();
        for (String piece : segments) heard.put(piece);
        JSObject data = new JSObject();
        data.put("seq", seq);
        data.put("segments", heard);
        return data;
    }

    /** 把音量换成 0 到 1：很轻的声音在 0 附近，正常说话在 0.7 左右 */
    private static double levelOf(double rms) {
        double db = 20 * Math.log10(rms + 1);
        return Math.max(0, Math.min(1, (db - 35) / 35));
    }

    /** 裸的取样数据加上 44 字节的文件头，就是一段 WAV */
    private static byte[] toWav(byte[] pcm) {
        ByteBuffer wav = ByteBuffer.allocate(44 + pcm.length).order(ByteOrder.LITTLE_ENDIAN);
        int byteRate = SAMPLE_RATE * 2;
        wav.put("RIFF".getBytes()).putInt(36 + pcm.length).put("WAVE".getBytes());
        wav.put("fmt ".getBytes()).putInt(16).putShort((short) 1).putShort((short) 1).putInt(SAMPLE_RATE).putInt(byteRate).putShort((short) 2).putShort((short) 16);
        wav.put("data".getBytes()).putInt(pcm.length).put(pcm);
        return wav.array();
    }

    /** 页面让录音到此为止：这一段拿去听写 */
    @PluginMethod
    public void stopRecording(PluginCall call) {
        boolean was;
        synchronized (micLock) {
            was = recording;
            if (was) stopRequested = true;
        }
        JSObject res = new JSObject();
        res.put("stopped", was);
        call.resolve(res);
    }

    /** 这一段不要了（用户点了“结束”、切走了页面） */
    @PluginMethod
    public void cancelRecording(PluginCall call) {
        synchronized (micLock) {
            if (recording) {
                discardOnStop = true;
                stopRequested = true;
            }
            heldRecording = null;
        }
        call.resolve();
    }

    // ───────────── 听写 ─────────────

    /**
     * 把刚录的那一段发给模型接口听成文字。走的是 Capacitor 自带的网络通道（和对话请求同一条路，
     * 不受页面的跨域限制）；录音直接从内存装进请求，不经过页面。
     */
    @PluginMethod
    public void transcribe(PluginCall call) {
        byte[] wav;
        synchronized (micLock) {
            wav = heldRecording;
        }
        String url = call.getString("url", "");
        String model = call.getString("model", "");
        if (wav == null || wav.length <= 44) {
            call.reject("没有录到声音", "EMPTY");
            return;
        }
        if (url.isEmpty() || model.isEmpty()) {
            call.reject("还不知道发到哪里听写", "ARGS");
            return;
        }
        JSArray form = new JSArray();
        form.put(field("string", "model", model));
        JSObject fields = call.getObject("fields", new JSObject());
        Iterator<String> keys = fields.keys();
        while (keys.hasNext()) {
            String key = keys.next();
            String value = fields.getString(key);
            if (value != null) form.put(field("string", key, value));
        }
        JSObject file = field("base64File", "file", Base64.encodeToString(wav, Base64.NO_WRAP));
        file.put("fileName", "voice.wav");
        file.put("contentType", "audio/wav");
        form.put(file);

        JSObject headers = new JSObject();
        headers.put("Authorization", "Bearer " + call.getString("apiKey", ""));
        headers.put("Content-Type", "multipart/form-data");
        JSObject options = new JSObject();
        options.put("url", url);
        options.put("method", "POST");
        options.put("headers", headers);
        options.put("dataType", "formData");
        options.put("data", form);
        options.put("responseType", "text");
        options.put("disableRedirects", true);
        options.put("connectTimeout", 30_000);
        options.put("readTimeout", 60_000);
        // 只是借 CapacitorHttp 的请求逻辑一用，这次调用本身没有页面在等结果
        PluginCall http = new PluginCall(null, "CapacitorHttp", "internal", "request", options);

        // 网络要等，放到自己的线程里
        uploader.execute(() -> {
            try {
                JSObject response = HttpRequestHandler.request(http, "POST", getBridge());
                Object body = response.opt("data");
                Integer status = response.getInteger("status");
                JSObject res = new JSObject();
                res.put("status", status == null ? 0 : status);
                res.put("text", body == null ? "" : body instanceof String ? (String) body : String.valueOf(body));
                call.resolve(res);
            } catch (Exception err) {
                call.reject(err instanceof SocketTimeoutException ? "连接模型接口超时，没能听写" : "连接模型接口失败：" + describe(err), "NETWORK");
            }
        });
    }

    private static JSObject field(String type, String key, String value) {
        JSObject entry = new JSObject();
        entry.put("type", type);
        entry.put("key", key);
        entry.put("value", value);
        return entry;
    }

    /** 听写完了（或者不听了）：手里那段录音丢掉 */
    @PluginMethod
    public void clearRecording(PluginCall call) {
        synchronized (micLock) {
            heldRecording = null;
        }
        call.resolve();
    }

    /**
     * 刚录的那一段本来要交给模型接口，接口却不做听写：改用内置的离线引擎把手里这一段认出来，
     * 用户不用再说一遍。录音还在原生层，照旧不经过页面。
     */
    @PluginMethod
    public void transcribeOffline(PluginCall call) {
        byte[] wav;
        synchronized (micLock) {
            wav = heldRecording;
        }
        OfflineSpeech engine = offline;
        if (wav == null || wav.length <= 44) {
            call.reject("没有录到声音", "EMPTY");
            return;
        }
        if (engine == null || !offlineBundled()) {
            call.reject(OfflineSpeech.NOT_BUNDLED, "UNAVAILABLE");
            return;
        }
        // 去掉 44 字节的 WAV 头，剩下的是取样数据
        final byte[] pcm = Arrays.copyOfRange(wav, 44, wav.length);
        loadInBackground(() -> {
            List<String> segments = engine.recognize(pcm);
            String failure = engine.failure();
            if (failure != null) {
                call.reject(failure, "OFFLINE_FAILED");
                return;
            }
            JSArray heard = new JSArray();
            for (String piece : segments) heard.put(piece);
            JSObject res = new JSObject();
            res.put("segments", heard);
            call.resolve(res);
        });
    }

    // ───────────── 手机系统自带的语音识别（不用 Key；厂商或谷歌的引擎，一般要联网） ─────────────

    /** 开始用系统自带的识别听一句话。说完它会自己结束，文字从 systemResult 事件里给页面 */
    @PluginMethod
    public void startSystemListening(PluginCall call) {
        if (!systemRecognizerAvailable()) {
            call.reject("这台手机没有自带的语音识别服务", "UNAVAILABLE");
            return;
        }
        // 读回答的声音不该被它听见
        stopSpeechNow();
        if (getPermissionState("mic") != PermissionState.GRANTED) {
            pendingAfterPermission = "system";
            requestPermissionForAlias("mic", call, "micPermissionCallback");
            return;
        }
        // SpeechRecognizer 只能在界面线程上创建和调用
        getBridge().executeOnMainThread(() -> beginSystemListening(call));
    }

    private void beginSystemListening(PluginCall call) {
        if (!systemRecognizerAvailable()) {
            call.reject("这台手机没有自带的语音识别服务", "UNAVAILABLE");
            return;
        }
        if (recognizer != null) {
            call.reject("已经在听了", "BUSY");
            return;
        }
        final int seq = ++systemSeq;
        SpeechRecognizer sr;
        try {
            sr = SpeechRecognizer.createSpeechRecognizer(getContext());
        } catch (RuntimeException err) {
            call.reject("语音识别服务打不开：" + describe(err), "FAILED");
            return;
        }
        Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, "zh-CN");
        intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
        intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
        recognizer = sr;
        sr.setRecognitionListener(new RecognitionListener() {
            @Override
            public void onReadyForSpeech(Bundle params) {}

            @Override
            public void onBeginningOfSpeech() {}

            @Override
            public void onRmsChanged(float rmsdB) {
                if (!hasListeners("recordingLevel")) return;
                JSObject level = new JSObject();
                // 厂商给的值一般 -2 到 10 之间，压到 0 到 1 给音量条
                level.put("level", Math.max(0, Math.min(1, (rmsdB + 2) / 12)));
                level.put("speaking", rmsdB > 4);
                emit("recordingLevel", level);
            }

            @Override
            public void onBufferReceived(byte[] buffer) {}

            @Override
            public void onEndOfSpeech() {}

            @Override
            public void onError(int error) {
                releaseRecognizer();
                JSObject data = new JSObject();
                data.put("seq", seq);
                data.put("code", error);
                emit("systemError", data);
            }

            @Override
            public void onResults(Bundle results) {
                releaseRecognizer();
                ArrayList<String> list = results == null ? null : results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                String text = list == null || list.isEmpty() || list.get(0) == null ? "" : list.get(0);
                JSObject data = new JSObject();
                data.put("seq", seq);
                data.put("text", text);
                emit("systemResult", data);
            }

            @Override
            public void onPartialResults(Bundle partialResults) {
                ArrayList<String> list = partialResults == null ? null : partialResults.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                if (list == null || list.isEmpty() || list.get(0) == null || list.get(0).trim().isEmpty()) return;
                JSObject data = new JSObject();
                data.put("seq", seq);
                data.put("text", list.get(0));
                emit("systemPartial", data);
            }

            @Override
            public void onEvent(int eventType, Bundle params) {}
        });
        try {
            sr.startListening(intent);
        } catch (RuntimeException err) {
            releaseRecognizer();
            call.reject("没能开始识别：" + describe(err), "FAILED");
            return;
        }
        JSObject res = new JSObject();
        res.put("started", true);
        res.put("seq", seq);
        call.resolve(res);
    }

    /** 说完了，让识别把结果交出来（识别服务自己会回调 onResults） */
    @PluginMethod
    public void stopSystemListening(PluginCall call) {
        SpeechRecognizer sr = recognizer;
        if (sr != null) {
            getBridge().executeOnMainThread(() -> {
                try {
                    sr.stopListening();
                } catch (RuntimeException ignored) {
                    // 服务已经不在了；onError 会给页面一个交代
                }
            });
        }
        JSObject res = new JSObject();
        res.put("stopped", sr != null);
        call.resolve(res);
    }

    /** 这一句不要了 */
    @PluginMethod
    public void cancelSystemListening(PluginCall call) {
        getBridge().executeOnMainThread(this::releaseRecognizer);
        call.resolve();
    }

    /** 只能在界面线程上调 */
    private void releaseRecognizer() {
        SpeechRecognizer sr = recognizer;
        recognizer = null;
        if (sr == null) return;
        try {
            sr.stopListening();
        } catch (RuntimeException ignored) {
            // 本来就没在听
        }
        try {
            sr.destroy();
        } catch (RuntimeException ignored) {
            // 已经销毁过
        }
    }

    // ───────────── 朗读 ─────────────

    private void initTts() {
        synchronized (ttsLock) {
            if (tts != null) return;
        }
        try {
            TextToSpeech engine = new TextToSpeech(getContext(), this::onTtsInit);
            synchronized (ttsLock) {
                tts = engine;
            }
        } catch (RuntimeException err) {
            synchronized (ttsLock) {
                ttsStatus = TextToSpeech.ERROR;
            }
        }
    }

    private void onTtsInit(int status) {
        TextToSpeech engine;
        synchronized (ttsLock) {
            engine = tts;
            ttsStatus = status;
        }
        if (engine == null || status != TextToSpeech.SUCCESS) return;
        boolean chinese = engine.setLanguage(Locale.SIMPLIFIED_CHINESE) >= 0;
        engine.setOnUtteranceProgressListener(progress);
        synchronized (ttsLock) {
            ttsChinese = chinese;
        }
        if (!chinese) findChineseEngine(0);
    }

    /** 默认的语音引擎读不了中文时，看看手机里别的引擎行不行 */
    private void findChineseEngine(final int index) {
        TextToSpeech current;
        synchronized (ttsLock) {
            current = tts;
        }
        if (current == null) return;
        List<TextToSpeech.EngineInfo> engines;
        try {
            engines = current.getEngines();
        } catch (RuntimeException err) {
            return;
        }
        if (index >= engines.size()) return;
        String name = engines.get(index).name;
        if (name == null || name.equals(current.getDefaultEngine())) {
            findChineseEngine(index + 1);
            return;
        }
        final TextToSpeech[] candidate = new TextToSpeech[1];
        try {
            candidate[0] = new TextToSpeech(
                getContext(),
                status -> {
                    TextToSpeech tried = candidate[0];
                    if (tried == null) return;
                    boolean ok = false;
                    try {
                        ok = status == TextToSpeech.SUCCESS && tried.setLanguage(Locale.SIMPLIFIED_CHINESE) >= 0;
                    } catch (RuntimeException ignored) {
                        // 这个引擎不配合
                    }
                    if (ok) {
                        tried.setOnUtteranceProgressListener(progress);
                        TextToSpeech old;
                        synchronized (ttsLock) {
                            old = tts;
                            tts = tried;
                            ttsChinese = true;
                        }
                        if (old != null && old != tried) old.shutdown();
                    } else {
                        tried.shutdown();
                        findChineseEngine(index + 1);
                    }
                },
                name
            );
        } catch (RuntimeException err) {
            findChineseEngine(index + 1);
        }
    }

    private final UtteranceProgressListener progress = new UtteranceProgressListener() {
        @Override
        public void onStart(String utteranceId) {}

        @Override
        public void onDone(String utteranceId) {
            finishSpeech(utteranceId, "done");
        }

        @Override
        @SuppressWarnings("deprecation")
        public void onError(String utteranceId) {
            finishSpeech(utteranceId, "error");
        }

        @Override
        public void onStop(String utteranceId, boolean interrupted) {
            finishSpeech(utteranceId, "stopped");
        }
    };

    private void finishSpeech(String utteranceId, String status) {
        boolean current;
        synchronized (ttsLock) {
            current = speaking && utteranceId.equals(speakingId);
            if (current) {
                speaking = false;
                speakingId = null;
            }
        }
        if (!current) return;
        JSObject data = new JSObject();
        data.put("id", utteranceId);
        data.put("status", status);
        emit("speakingDone", data);
    }

    @PluginMethod
    public void speak(PluginCall call) {
        String text = call.getString("text", "");
        TextToSpeech engine;
        Integer status;
        boolean chinese;
        synchronized (ttsLock) {
            engine = tts;
            status = ttsStatus;
            chinese = ttsChinese;
        }
        if (engine == null || status == null) {
            call.reject("手机里的语音引擎还在启动，稍等一下再试", "TTS_LOADING");
            return;
        }
        if (status != TextToSpeech.SUCCESS) {
            call.reject("这台手机的语音引擎用不了，回答只显示文字", "TTS_UNAVAILABLE");
            return;
        }
        if (!chinese) {
            call.reject("手机里没有能读中文的语音引擎，回答只显示文字", "TTS_NO_CHINESE");
            return;
        }
        String spoken = text.trim();
        if (spoken.isEmpty()) {
            call.reject("没有要读的内容", "EMPTY");
            return;
        }
        int limit = TextToSpeech.getMaxSpeechInputLength();
        if (spoken.length() > limit) spoken = spoken.substring(0, limit);
        final String utterance = spoken;
        final TextToSpeech active = engine;
        // 有的引擎只认在界面线程上发起的朗读
        getBridge().executeOnMainThread(() -> {
            String id = "utt-" + (++utteranceSeq);
            int result;
            try {
                active.stop();
                result = active.speak(utterance, TextToSpeech.QUEUE_FLUSH, new Bundle(), id);
            } catch (RuntimeException err) {
                call.reject("没能读出来：" + describe(err), "TTS_FAILED");
                return;
            }
            if (result == TextToSpeech.ERROR) {
                call.reject("没能读出来：语音引擎拒绝了", "TTS_FAILED");
                return;
            }
            synchronized (ttsLock) {
                speaking = true;
                speakingId = id;
            }
            JSObject res = new JSObject();
            res.put("id", id);
            res.put("started", true);
            call.resolve(res);
        });
    }

    /** 不读了。读完或者停下时引擎会回调，页面等的是那一次回调 */
    @PluginMethod
    public void stopSpeaking(PluginCall call) {
        boolean was;
        TextToSpeech engine;
        synchronized (ttsLock) {
            was = speaking;
            engine = tts;
        }
        if (engine != null) {
            try {
                engine.stop();
            } catch (RuntimeException ignored) {
                // 引擎已经不在了
            }
        }
        JSObject res = new JSObject();
        res.put("stopped", was);
        call.resolve(res);
    }

    private void stopSpeechNow() {
        TextToSpeech engine;
        synchronized (ttsLock) {
            engine = tts;
        }
        if (engine != null) {
            try {
                engine.stop();
            } catch (RuntimeException ignored) {
                // 引擎已经不在了
            }
        }
    }
}
