// 走查用的“云端备份”服务：按 relay-site/README.md 里的协议做一个假的，数据只放在这台电脑的内存里。
// 只有构建时把 VITE_CLOUD_API_BASE 指到这里（.env.local 里写 http://127.0.0.1:8199/api/backup），
// 走查才会跑云端备份那几步；默认构建指向正式地址，那几步会跳过，免得往正式服务器上写测试数据。
import { createServer } from "node:http";

export const FAKE_BACKUP_PORT = 8199;
export const FAKE_BACKUP_BASE = `http://127.0.0.1:${FAKE_BACKUP_PORT}/api/backup`;

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, x-backup-id, x-backup-upload, x-backup-part",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Expose-Headers": "x-backup-sha256",
};

/** 返回 { base, vaults, calls, close }。vaults 以请求头里的编号为键；calls 记着每个请求的路径和请求头 */
export async function startFakeBackupServer() {
  const vaults = new Map();
  const calls = [];
  const server = createServer((request, response) => {
    const chunks = [];
    request.on("data", (part) => chunks.push(part));
    request.on("end", () => {
      const path = new URL(request.url ?? "/", "http://x").pathname;
      // 跨域预检不算一次调用
      if (request.method === "OPTIONS") {
        response.writeHead(204, cors);
        response.end();
        return;
      }
      const id = String(request.headers["x-backup-id"] ?? "");
      const authorization = String(request.headers["authorization"] ?? "");
      calls.push({ path, id, authorization, bytes: Buffer.concat(chunks).length });
      const reply = (status, body) => {
        response.writeHead(status, { "Content-Type": "application/json", ...cors });
        response.end(JSON.stringify(body));
      };
      if (path === "/api/backup/bind.php") {
        const found = vaults.get(id);
        if (found && found.authorization !== authorization) return reply(401, { ok: false, message: "凭证不对" });
        if (!found) vaults.set(id, { authorization, objects: [], pending: new Map() });
        const vault = vaults.get(id);
        return reply(200, { ok: true, vault: { created: !found, backups: vault.objects.length, bytes: vault.objects.reduce((sum, item) => sum + item.size, 0), keep: 10 } });
      }
      const vault = vaults.get(id);
      if (!vault || vault.authorization !== authorization) return reply(401, { ok: false, message: "凭证不对" });
      if (path === "/api/backup/list.php") {
        return reply(200, { ok: true, backups: vault.objects.map(({ bytes, ...rest }) => rest) });
      }
      if (path === "/api/backup/upload.php") {
        const upload = String(request.headers["x-backup-upload"] ?? "");
        if (!vault.pending.has(upload)) vault.pending.set(upload, []);
        vault.pending.get(upload)[Number(request.headers["x-backup-part"])] = Buffer.concat(chunks);
        return reply(200, { ok: true });
      }
      if (path === "/api/backup/commit.php") {
        const body = JSON.parse(Buffer.concat(chunks).toString());
        const bytes = Buffer.concat(vault.pending.get(body.upload) ?? []);
        if (bytes.length !== body.size || bytes.length === 0) return reply(400, { ok: false, message: "备份的长度对不上" });
        const latest = vault.objects[0];
        if (latest && latest.fingerprint === body.fingerprint) {
          vault.pending.delete(body.upload);
          const { bytes: _bytes, ...rest } = latest;
          return reply(200, { ok: true, skipped: true, backup: rest });
        }
        const stored = { id: String(vault.objects.length + 1), createdAt: new Date().toISOString(), size: bytes.length, name: body.name, device: body.device, fingerprint: body.fingerprint, bytes };
        vault.objects.unshift(stored);
        vault.pending.delete(body.upload);
        const { bytes: _bytes, ...rest } = stored;
        return reply(200, { ok: true, backup: rest });
      }
      if (path === "/api/backup/download.php") {
        const stored = vault.objects.find((item) => item.id === JSON.parse(Buffer.concat(chunks).toString()).id);
        if (!stored) return reply(404, { ok: false, message: "这份备份已经不在了" });
        response.writeHead(200, { "Content-Type": "application/octet-stream", ...cors });
        response.end(stored.bytes);
        return;
      }
      if (path === "/api/backup/delete.php") {
        vault.objects = [];
        return reply(200, { ok: true });
      }
      reply(404, { ok: false, message: "没有这个接口" });
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(FAKE_BACKUP_PORT, "127.0.0.1", resolve);
  });
  return { base: FAKE_BACKUP_BASE, vaults, calls, close: () => new Promise((resolve) => server.close(() => resolve())) };
}

/** 构建出来的网页脚本是不是指向本机的假服务（也就是 .env.local 里配过 VITE_CLOUD_API_BASE） */
export async function buildTargetsFakeBackup(distDir, readdir, readFile) {
  const files = (await readdir(distDir).catch(() => [])).filter((name) => name.endsWith(".js"));
  for (const name of files) {
    if ((await readFile(`${distDir}/${name}`, "utf8")).includes(`/127.0.0.1:${FAKE_BACKUP_PORT}/api/backup`)) return true;
  }
  return false;
}
