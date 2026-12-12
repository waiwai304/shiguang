// 备份文件的导出与导入：浏览器里是下载和选文件；装成应用后换成系统分享面板和文件选择（由原生层登记）。
export interface BackupFileIO {
  /** 把一份备份交给用户：弹出系统的分享面板 */
  share(fileName: string, text: string): Promise<void>;
}

let io: BackupFileIO | null = null;

export function setBackupFileIO(next: BackupFileIO | null): void {
  io = next;
}

/** 导出一份备份。返回它是被分享出去的，还是作为文件下载的 */
export async function saveBackup(fileName: string, text: string): Promise<"shared" | "downloaded"> {
  if (io) {
    await io.share(fileName, text);
    return "shared";
  }
  const href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = href;
  link.download = fileName;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(href), 1000);
  return "downloaded";
}
