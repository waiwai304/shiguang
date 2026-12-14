// 只检查已知的旧功能是否回到成品，不替代手机安全软件的检测。
import { readFileSync } from "node:fs";
import { listZip, readEntry } from "./zip.mjs";

const removed = [
  "NotificationWatch", "NotificationListenerService", "BIND_NOTIFICATION_LISTENER_SERVICE",
  "android.settings.ACTION_NOTIFICATION_LISTENER_SETTINGS", "onNotificationPosted",
  "FloatingBall", "MediaProjectionManager", "手机通知监听", "屏幕助手", "watchLog",
];

export function checkApkCode(file) {
  const zip = readFileSync(file);
  let dex = 0;
  let scripts = 0;
  for (const entry of listZip(zip)) {
    if (/^classes\d*\.dex$/.test(entry.name)) dex++;
    else if (entry.name.startsWith("assets/public/") && entry.name.endsWith(".js")) scripts++;
    else continue;
    const code = readEntry(zip, entry);
    const match = removed.find((marker) => code.includes(marker));
    if (match) throw new Error(`APK 的 ${entry.name} 中发现已移除功能的标记 ${match}，请检查构建内容。`);
  }
  if (!dex || !scripts) throw new Error("APK 中缺少 DEX 或网页脚本，无法完成检查。");
  return { dex, scripts };
}
