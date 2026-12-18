import { useEffect, useState } from "react";
import { Cpu, Download, FileUp, Trash2 } from "lucide-react";
import { testDeviceModel } from "../../../core/ai/device";
import {
  cancelLocalModel, deleteLocalModel, importLocalModel, installLocalModel,
  localModelArtifact, localModelStatus, onLocalModelProgress, type LocalModelStatus,
} from "../local-model-native";
import { Button, Hint, Note, toast, useConfirm } from "./ui";

interface Props {
  selected: boolean;
  dirty: boolean;
  switchTo: (provider: "device" | "demo") => Promise<boolean>;
}

export function DeviceModelSettings({ selected, dirty, switchTo }: Props) {
  const confirm = useConfirm();
  const [state, setState] = useState<LocalModelStatus>();
  const [job, setJob] = useState<"install" | "import" | "test" | "delete" | "switch" | null>(null);
  const [notice, setNotice] = useState<{ text: string; error?: boolean }>();
  useEffect(() => {
    let alive = true;
    const update = (next: LocalModelStatus) => { if (alive) setState(next); };
    const listener = onLocalModelProgress(update).catch(() => null);
    const refresh = () => void localModelStatus().then(update).catch(() => {
      if (alive) setNotice({ text: "无法获取模型状态，请重新打开设置。", error: true });
    });
    refresh();
    document.addEventListener("visibilitychange", refresh);
    return () => {
      alive = false;
      document.removeEventListener("visibilitychange", refresh);
      void listener.then((handle) => handle?.remove()).catch(() => undefined);
    };
  }, []);

  const phase = state?.phase;
  const transfer = phase === "downloading" || phase === "verifying";
  const running = transfer || phase === "generating";
  const busy = running || !!job;
  const progress = state && state.totalBytes ? Math.min(100, Math.floor(100 * state.receivedBytes / state.totalBytes)) : 0;

  const run = async (action: NonNullable<typeof job>) => {
    if (busy) return;
    if (action === "delete" && !(await confirm({
      title: "删除本机模型？", message: selected ? "切换到本机规则，删除模型和缓存。对话和生活记录都会保留。" : "只删除模型和缓存，保留对话和生活记录。",
      confirmText: "删除", danger: true,
    }))) return;
    setJob(action);
    setNotice(undefined);
    try {
      if (action === "test") {
        const result = await testDeviceModel();
        setNotice({ text: result.ok ? `本机回复 · ${result.message}` : result.message, error: !result.ok });
      } else if (action === "switch") {
        await switchTo("device");
      } else if (action === "delete") {
        if (selected && !(await switchTo("demo"))) return;
        setState(await deleteLocalModel());
        toast("已删除本机模型", "success");
      } else {
        const next = await (action === "install" ? installLocalModel() : importLocalModel());
        setState(next);
        if (next.installed) setNotice({ text: selected ? "校验通过，可直接离线对话。" : "校验通过。点「使用本机模型」后，助手才会切换。" });
      }
    } catch (error) {
      setNotice({ text: error instanceof Error ? error.message : "操作没有完成，请重试。", error: true });
    } finally {
      setJob(null);
      void localModelStatus().then(setState).catch(() => undefined);
    }
  };

  if (phase === "unavailable" && !selected) {
    return <p className="text-[12px] text-ink-faint">本机大模型可在 64 位 ARM 安卓版中安装。</p>;
  }
  return (
    <section data-testid="device-model" className="space-y-3 rounded-[20px] border border-line bg-paper/65 p-4">
      <div className="flex items-center gap-3">
        <span className="grid size-10 place-items-center rounded-full bg-card text-accent"><Cpu className="size-5" /></span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <h3 className="text-[15px] font-semibold">本机模型 · {localModelArtifact.name}</h3>
            <Hint about="本机模型" text="开放式对话在手机上生成。排程、提醒和记账仍由本机规则处理。仅支持文字，无法识图，不会自动改用云端。" />
          </div>
          <p className="mt-0.5 text-[12px] text-ink-soft">
            {running ? state?.message : phase === "ready" ? (selected ? "正在使用 · 离线文字对话" : "已安装 · 尚未启用") :
              phase === "unavailable" ? "不支持本机模型，当前只用本机规则" : phase === "missing" ? "未安装 · 约 344 MB" : "正在检查模型…"}
          </p>
        </div>
      </div>
      {phase === "missing" && <>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" disabled={busy} onClick={() => void run("install")}><Download className="size-4" />下载模型</Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void run("import")}><FileUp className="size-4" />从文件导入</Button>
          <span className="text-[12px] text-ink-soft">约 830 MB，用 Wi-Fi；下载时保持应用打开，安装后可先测试再切换</span>
        </div>
        <details className="text-[12px] text-ink-soft">
          <summary className="cursor-pointer">手动下载与校验</summary>
          <p className="mt-2">从 Hugging Face 下载指定的 LiteRT-LM 文件，导入时会核对大小和 SHA-256。模型不随个人备份导出。</p>
          <p className="mt-2 select-text break-all">{localModelArtifact.url}</p>
          <p className="mt-2 select-text break-all">SHA-256 · {localModelArtifact.sha256}</p>
        </details>
      </>}
      {transfer && <div role="progressbar" aria-label="模型安装进度" aria-valuenow={progress} className="h-1.5 overflow-hidden rounded-full bg-paper-deep">
        <div className="h-full rounded-full bg-accent" style={{ width: `${progress}%` }} />
      </div>}
      {running && job !== "delete" && <div className="flex items-center justify-between text-[12px] text-ink-soft">
        <span>{transfer ? `${progress}%` : "首次加载可能需要一些时间"}</span>
        <Button variant="ghost" size="sm" onClick={() => void cancelLocalModel().catch(() => toast("暂时无法取消", "error"))}>取消</Button>
      </div>}
      {phase === "ready" && <div className="flex flex-wrap items-center gap-2">
        {!selected && <Button size="sm" disabled={busy || dirty} onClick={() => void run("switch")}>使用本机模型</Button>}
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void run("test")}>测试本机模型</Button>
        <Button size="sm" variant="ghost" disabled={busy || dirty} onClick={() => void run("delete")}><Trash2 className="size-4" />删除模型</Button>
      </div>}
      {dirty && phase === "ready" && <p className="text-[12px] text-ink-soft">请先保存下面的设置，再切换或删除模型。</p>}
      {notice && <div role="status"><Note tone={notice.error ? "warn" : "info"}>{notice.text}</Note></div>}
    </section>
  );
}
