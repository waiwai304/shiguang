import { AppError } from "../errors";

/** 本机调试用的地址：只放行回环地址的 http，正式接口仍然只认 https */
function loopback(url: URL): boolean {
  return url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]");
}

/** 只接受 HTTPS API 根地址，避免 Key 跟随到填写的账号、查询参数或其他路径。 */
export function normalizeAiEndpoint(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new AppError("请填写完整的 HTTPS 模型接口地址");
  }
  if ((url.protocol !== "https:" && !loopback(url)) || url.username || url.password || url.search || url.hash) {
    throw new AppError("模型接口地址必须是 HTTPS，且不带账号、密码、查询参数或锚点");
  }
  return url.href.replace(/\/+$/, "");
}

export function sameAiEndpoint(left: string, right: string): boolean {
  try {
    return normalizeAiEndpoint(left) === normalizeAiEndpoint(right);
  } catch {
    return false;
  }
}
