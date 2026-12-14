// 假的安卓原生桥：按 Capacitor 真桥（native-bridge.js）的约定工作，给没有安卓设备时的应用内模式走查用。
// 用法：await context.addInitScript(installFakeBridge)，必须在页面的脚本之前装上。

/** 在页面自己的脚本之前运行：装上一个假的安卓原生桥 */
export function installFakeBridge() {
  const win = window;
  const calls = [];
  const callbacks = new Map();
  // 假的“系统状态”，测试里可以随时改
  const flags = {
    modelInstalled: false,
    modelFail: false,
    permission: "prompt",
    ignoring: false,
    shareCancel: false,
    httpStatus: 200,
    // 语音对话：麦克风权限、在不在录、听写接口回什么、有没有在读
    mic: "granted",
    recording: false,
    recordingSeq: 0,
    speakingOut: false,
    tts: "ready",
    transcript: { status: 200, text: JSON.stringify({ text: "记一笔午饭 20" }) },
    transcribeRequest: null,
    spoken: [],
    // 听写的另外两条路。这台“假手机”默认像国行机：没有系统自带的识别，安装包里带了离线模型
    recognizer: false,
    offline: true,
    offlineReady: false,
    /** 离线引擎加载不了的原因；null 表示能加载 */
    offlineFail: null,
    /** 这一秒录音是不是交给离线引擎认的 */
    recordingOffline: false,
    /** 假装离线引擎认出来的几段话（词之间有空格、没有标点，和真引擎给的一样） */
    heard: ["记 一笔", "午饭 二十 块"],
    /** 手里的录音被改交给离线引擎认了几回（模型接口不支持听写时） */
    offlineFallbacks: 0,
    systemListening: false,
    systemSeq: 0,
    // 模型接口每来一个请求就取走一条作为回复，只剩最后一条时反复用它
    chatScript: [{ content: "正常" }],
    /** 应用是被“分享到拾光”打开时，启动意图里带着的那段文字；null 表示不是 */
    sharedText: null,
  };
  let seq = 0;

  const toolCall = (id, name, args) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });
  const uriFor = (name) => `file:///data/user/0/app.shiguang.assistant/cache/${name}`;
  const scheduled = (o) => ({ notifications: (o.notifications ?? []).map((n) => ({ id: n.id })) });
  const completion = (message, model) => ({
    status: 200,
    headers: { "content-type": "application/json" },
    data: {
      id: "chatcmpl-mock",
      object: "chat.completion",
      model,
      choices: [{ index: 0, message, finish_reason: message.tool_calls?.length ? "tool_calls" : "stop" }],
      usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
    },
  });

  // 每个插件在安卓那一侧有的方法。没列出的调用会被拒绝，这样页面多调了什么一眼就能看见
  const modelStatus = () => ({
    phase: flags.modelInstalled ? "ready" : "missing", model: "Qwen3 0.6B", installed: flags.modelInstalled,
    totalBytes: 343490560, receivedBytes: flags.modelInstalled ? 343490560 : 0,
  });
  let cancelInstall;
  const stubs = {
    LocalModel: {
      status: modelStatus,
      removeListener: ({ callbackId }) => { callbacks.delete(String(callbackId)); return {}; },
      install: async () => {
        win.__native.emit("LocalModel", "progress", { ...modelStatus(), phase: "downloading", receivedBytes: 171745280, message: "正在下载模型" });
        if (flags.waitForCancel) await new Promise((_, reject) => { cancelInstall = () => reject(new Error("已取消下载")); });
        flags.modelInstalled = true;
        return modelStatus();
      },
      cancel: () => { cancelInstall?.(); cancelInstall = undefined; return {}; },
      importModel: () => {
        if (flags.modelFail) throw new Error("模型文件不完整或版本不符");
        flags.modelInstalled = true;
        return modelStatus();
      },
      generate: (o) => {
        if (!flags.modelInstalled || flags.modelFail) throw new Error("本机可用内存不足");
        if (!o.prompt) throw new Error("缺少提示词");
        return { text: o.system ? "可以在窗边坐一会儿。" : "本机问候成功" };
      },
      deleteModel: () => { flags.modelInstalled = false; return modelStatus(); },
    },
    LocalNotifications: {
      createChannel: () => ({}),
      checkPermissions: () => ({ display: flags.permission }),
      requestPermissions: () => ((flags.permission = "granted"), { display: "granted" }),
      cancelAll: () => ({}),
      cancel: () => ({}),
      schedule: scheduled,
    },
    App: { minimizeApp: () => ({}) },
    // 系统栏图标的颜色跟着主题换；走查里只要求这个调用存在
    SystemBars: { setStyle: () => ({}) },
    Filesystem: { writeFile: (o) => ({ uri: uriFor(o.path), path: o.path }) },
    Share: {
      // 用户在分享面板里取消时，安卓插件拒绝时用的原话
      share: () => {
        if (flags.shareCancel) throw new Error("Share canceled");
        return { activityType: "com.tencent.mm" };
      },
    },
    // 几页系统设置的入口
    SystemInfo: {
      openAppDetails: () => ({ opened: true }),
      openAppNotificationSettings: () => ({ opened: true }),
      power: () => ({ ignoring: flags.ignoring }),
      openBatterySettings: () => ((flags.ignoring = true), { opened: true }),
    },
    CapacitorHttp: {
      request: async (o) => {
        if (!/\/chat\/completions$/.test(String(o.url))) throw new Error(`unexpected url ${o.url}`);
        const body = JSON.parse(o.data);
        if (flags.httpStatus !== 200) return { status: flags.httpStatus, data: { error: { message: "invalid api key", code: "1002" } } };
        const message = flags.chatScript.length > 1 ? flags.chatScript.shift() : flags.chatScript[0];
        return completion(message, body.model);
      },
    },
    // 语音对话：录音、听写、朗读。真的那套在安卓那一侧，这里只模拟“录到了、听成了什么、读完了”
    Voice: {
      removeListener: ({ callbackId }) => { callbacks.delete(String(callbackId)); return {}; },
      status: () => ({
        recording: flags.recording,
        speaking: flags.speakingOut,
        tts: flags.tts,
        maxMs: 28_000,
        mic: flags.mic,
        recognizer: flags.recognizer,
        offline: flags.offline,
        offlineReady: flags.offlineReady,
      }),
      requestPermissions: () => ((flags.mic = "granted"), { mic: flags.mic }),
      checkPermissions: () => ({ mic: flags.mic }),
      startRecording: async (options = {}) => {
        if (flags.micDelay) await new Promise((resolve) => setTimeout(resolve, flags.micDelay));
        if (options.offline && !flags.offline) throw Object.assign(new Error("这个安装包里没有内置的识别模型"), { code: "UNAVAILABLE" });
        if (flags.mic !== "granted") throw Object.assign(new Error("拾光要用麦克风才能听你说话。到系统设置里允许“麦克风”后再试"), { code: "PERMISSION" });
        flags.recording = true;
        flags.recordingOffline = options.offline === true;
        flags.recordingSeq += 1;
        return { started: true, maxMs: 28_000, seq: flags.recordingSeq, waitMs: flags.recordingOffline ? 20_000 : 0 };
      },
      stopRecording: () => ((flags.recording = false), { stopped: true }),
      cancelRecording: () => ((flags.recording = false), undefined),
      // 听写：把这次要发的东西记下来，回复由 flags.transcript 决定
      transcribe: (options) => ((flags.transcribeRequest = options), flags.transcript),
      clearRecording: () => undefined,
      // 离线引擎：加载得起来取决于 flags.offline / flags.offlineFail；认出来的字来自 flags.heard
      warmOffline: () => {
        if (!flags.offline) throw Object.assign(new Error("这个安装包里没有内置的识别模型"), { code: "UNAVAILABLE" });
        if (flags.offlineFail) throw Object.assign(new Error(flags.offlineFail), { code: "OFFLINE_FAILED" });
        flags.offlineReady = true;
        return { ready: true, cold: true };
      },
      transcribeOffline: () => {
        if (flags.offlineFail) throw Object.assign(new Error(flags.offlineFail), { code: "OFFLINE_FAILED" });
        flags.offlineFallbacks += 1;
        return { segments: flags.heard };
      },
      // 手机自带的识别：这台“假手机”有没有，取决于 flags.recognizer
      startSystemListening: () => {
        if (!flags.recognizer) throw Object.assign(new Error("这台手机没有自带的语音识别服务"), { code: "UNAVAILABLE" });
        flags.systemListening = true;
        flags.systemSeq += 1;
        return { started: true, seq: flags.systemSeq };
      },
      stopSystemListening: () => ({ stopped: flags.systemListening }),
      cancelSystemListening: () => ((flags.systemListening = false), undefined),
      speak: (options) => {
        flags.spoken.push(options.text);
        flags.speakingOut = true;
        return { id: `utt-${flags.spoken.length}`, started: true };
      },
      stopSpeaking: () => ((flags.speakingOut = false), { stopped: true }),
    },
    // 别的应用分享来的文字：和真插件一样，启动时带着的那段只交得出一次
    ShareIn: {
      removeListener: ({ callbackId }) => { callbacks.delete(String(callbackId)); return {}; },
      take: () => {
        const text = flags.sharedText ?? "";
        flags.sharedText = null;
        return { text };
      },
    },
  };

  const cap = (win.Capacitor = win.Capacitor || {});
  cap.PluginHeaders = Object.keys(stubs).map((name) => ({
    name,
    methods: [...new Set(["addListener", "removeListener", ...Object.keys(stubs[name])])].map((method) => ({ name: method, rtype: method === "addListener" ? "callback" : "promise" })),
  }));
  // 页面就是靠这个对象认出“自己在安卓里”的
  win.androidBridge = { postMessage() {} };

  cap.fromNative = (result) => {
    const stored = callbacks.get(result.callbackId);
    if (!stored) return;
    if (typeof stored.callback === "function") stored.callback(result.success ? result.data : null, result.error);
    else if (stored.resolve) {
      if (result.success) stored.resolve(result.data);
      // 和真桥一样：失败时交还给页面的是一个 Error，属性照搬过来
      else stored.reject(Object.assign(new Error(result.error?.message ?? ""), result.error));
      callbacks.delete(result.callbackId);
    }
    if (result.save === false) callbacks.delete(result.callbackId);
  };

  const toNative = (pluginId, methodName, options, stored) => {
    const callbackId = String(++seq);
    // 真桥传给原生的是序列化之后的值，这里照做
    const record = { pluginId, methodName, options: options === undefined ? undefined : JSON.parse(JSON.stringify(options)) };
    calls.push(record);
    // 和真桥一样：先记下这次调用在等什么（一次性 Promise，还是一直留着的监听），结果回来时才找得到
    if (typeof stored.callback === "function" || typeof stored.resolve === "function") {
      callbacks.set(callbackId, { ...stored, pluginId, methodName, eventName: options?.eventName });
    }
    if (methodName === "addListener") return callbackId;
    Promise.resolve()
      .then(() => {
        const fn = stubs[pluginId]?.[methodName];
        if (typeof fn !== "function") throw new Error(`"${pluginId}.${methodName}()" is not implemented on android`);
        return fn(options ?? {});
      })
      .then(
        (data) => {
          record.result = data === undefined ? undefined : JSON.parse(JSON.stringify(data));
          cap.fromNative({ callbackId, success: true, data, save: false });
        },
        (err) => cap.fromNative({ callbackId, success: false, error: { message: String(err?.message ?? err), ...(err?.code ? { code: err.code } : {}) }, save: false }),
      );
    return callbackId;
  };
  cap.nativePromise = (pluginId, methodName, options) => new Promise((resolve, reject) => toNative(pluginId, methodName, options, { resolve, reject }));
  cap.nativeCallback = (pluginId, methodName, options, callback) => toNative(pluginId, methodName, options, { callback });

  win.__native = {
    calls,
    flags,
    toolCall,
    /** 模拟原生层推来一个事件，比如用户按了返回键 */
    emit(pluginId, eventName, data) {
      for (const [callbackId, stored] of callbacks) {
        if (stored.pluginId === pluginId && stored.methodName === "addListener" && stored.eventName === eventName) {
          cap.fromNative({ callbackId, success: true, data, save: true });
        }
      }
    },
    /**
     * 说完一句：原生推“录音停了”，页面接着去听写（模型接口那条路），或者直接拿到认出来的字（离线那条路）。
     * seq 不用管，默认是刚才那一段。
     */
    finishSpeech(reason = "autospeech", durationMs = 1600) {
      flags.recording = false;
      const event = { seq: flags.recordingSeq, reason, durationMs };
      if (flags.recordingOffline) {
        event.segments = reason === "nospeech" ? [] : flags.heard;
        if (flags.offlineFail) {
          event.reason = "error";
          event.error = flags.offlineFail;
        }
      }
      win.__native.emit("Voice", "recordingStopped", event);
    },
    /** 离线引擎边听边认：认出来的字变了 */
    recordingPartial(segments = flags.heard) {
      win.__native.emit("Voice", "recordingPartial", { seq: flags.recordingSeq, segments });
    },
    /** 录音停了，离线引擎还在加载 */
    recordingWaiting() {
      win.__native.emit("Voice", "recordingWaiting", { seq: flags.recordingSeq });
    },
    /** 手机自带的识别听出了一句 */
    systemResult(text = "记一笔午饭二十块") {
      flags.systemListening = false;
      win.__native.emit("Voice", "systemResult", { seq: flags.systemSeq, text });
    },
    /** 手机自带的识别认到一半 */
    systemPartial(text) {
      win.__native.emit("Voice", "systemPartial", { seq: flags.systemSeq, text });
    },
    /** 手机自带的识别没听成：错误码是 android.speech.SpeechRecognizer 的那一套（6 没听到、7 没听清……） */
    systemError(code = 7) {
      flags.systemListening = false;
      win.__native.emit("Voice", "systemError", { seq: flags.systemSeq, code });
    },
    /** 一句回答读完了（或者被停下） */
    speechDone(status = "done") {
      flags.speakingOut = false;
      win.__native.emit("Voice", "speakingDone", { id: `utt-${flags.spoken.length}`, status });
    },
    /** 模拟麦克风听到的音量 */
    voiceLevel(level) {
      win.__native.emit("Voice", "recordingLevel", { level, speaking: level > 0.4 });
    },
    /** 应用开着的时候，别的应用又分享了一段文字过来（冷启动的情况见 flags.sharedText） */
    shareText(text) {
      win.__native.emit("ShareIn", "sharedText", { text });
    },
  };
}
