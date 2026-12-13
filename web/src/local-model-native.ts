import { Capacitor, registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import { DEVICE_MODEL, type DeviceRequest } from "../../core/ai/device";

/** 与安卓安装器校验的工件版本一致，浏览器不会下载或加载这个文件。 */
export const localModelArtifact = {
  name: DEVICE_MODEL,
  bytes: 343490560,
  url: "https://huggingface.co/litert-community/Qwen3-0.6B/resolve/2670e142a0d16a1b685be6604e5b4f2b31a826d7/Qwen3-0.6B_dynamic_wi4b32_afp32.litertlm",
  sha256: "bf1aba9ce8d963124407353c6aa4cbf72eba78db21ae133de983eac672ce83e0",
} as const;

export interface LocalModelStatus {
  phase: "unavailable" | "missing" | "downloading" | "verifying" | "ready" | "generating";
  installed: boolean;
  model: string;
  totalBytes: number;
  receivedBytes: number;
  message?: string;
}

interface LocalModelPlugin {
  status(): Promise<LocalModelStatus>;
  install(): Promise<LocalModelStatus>;
  importModel(): Promise<LocalModelStatus>;
  deleteModel(): Promise<LocalModelStatus>;
  cancel(): Promise<void>;
  generate(input: DeviceRequest): Promise<{ text: string }>;
  addListener(name: "progress", listener: (status: LocalModelStatus) => void): Promise<PluginListenerHandle>;
}

const pluginName = "LocalModel";
const plugin = registerPlugin<LocalModelPlugin>(pluginName);
const available = () => Capacitor.getPlatform() === "android" && Capacitor.isPluginAvailable(pluginName);
const unavailable = "这个平台的安装包不支持本机大模型";

export function localModelStatus(): Promise<LocalModelStatus> {
  if (available()) return plugin.status();
  return Promise.resolve({
    phase: "unavailable", installed: false, model: localModelArtifact.name,
    totalBytes: localModelArtifact.bytes, receivedBytes: 0, message: unavailable,
  });
}

function localPlugin(): LocalModelPlugin {
  if (!available()) throw new Error(unavailable);
  return plugin;
}

export async function installLocalModel(): Promise<LocalModelStatus> {
  return localPlugin().install();
}

export async function importLocalModel(): Promise<LocalModelStatus> {
  return localPlugin().importModel();
}

export async function deleteLocalModel(): Promise<LocalModelStatus> {
  return localPlugin().deleteModel();
}

export async function cancelLocalModel(): Promise<void> {
  if (available()) await plugin.cancel();
}

export async function generateLocalText(input: DeviceRequest): Promise<string> {
  return (await localPlugin().generate(input)).text;
}

export function onLocalModelProgress(listener: (status: LocalModelStatus) => void): Promise<PluginListenerHandle> {
  if (!available()) return Promise.resolve({ remove: async () => {} });
  return plugin.addListener("progress", listener);
}

