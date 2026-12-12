// 下载内置离线识别用的中文小模型，解到安卓工程的 assets 里：npm run model
// 模型解出来有 68 MB，是第三方做好的现成文件，所以不放进代码仓库。克隆下来之后，想要离线语音识别的，
// 打包前跑一次；不跑也能打包，只是那个安装包里没有“离线识别”这一条路。
// 用法：npm run model                  解到 android/app/src/main/assets/models/
//       npm run model -- --out <目录>  解到别的目录（一般用不着）
// 下载地址可以换：设环境变量 SHIGUANG_MODEL_URL（比如自己存了一份镜像）。地址可以换，校验值不放宽。
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, inflateRawSync } from "node:zlib";

const NAME = "vosk-model-small-cn-0.22";
const URL = process.env.SHIGUANG_MODEL_URL || `https://alphacephei.com/vosk/models/${NAME}.zip`;
// 官网不公布校验值，这两个数是第一次下载后自己量的。换模型版本时，地址和这两个数一起改
const SIZE = 43898754;
const SHA256 = "3af8b0e7e0f835ae9d414ce5df580237a3cfb08d586c9fbbb0f7ff29ad5b14ba";
/** 那台服务器一个连接只有十几 KB/s，所以分成几段同时下 */
const PARTS = 12;
const TRIES = 4;
/** 不是限制总时长：只要一直有数据进来就不算超时，停住超过这么久才放弃这一段 */
const IDLE_MS = 60_000;

const fail = (message) => {
  console.error(`\n${message}`);
  process.exit(1);
};

const args = process.argv.slice(2);
const outFlag = args.indexOf("--out");
if (outFlag >= 0 && !args[outFlag + 1]) fail("--out 后面要跟一个目录。");
const outDir = path.resolve(outFlag >= 0 ? args[outFlag + 1] : path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "android", "app", "src", "main", "assets", "models"));
const target = path.join(outDir, NAME);

if (existsSync(path.join(target, "am", "final.mdl")) && existsSync(path.join(target, "conf", "model.conf"))) {
  console.log(`模型已经在了：${target}`);
  process.exit(0);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 到目前为止收到的字节数，用来显示进度 */
let received = 0;
let shown = 0;
function showProgress() {
  const percent = Math.min(100, (received / SIZE) * 100);
  const line = `已下载 ${(received / 1048576).toFixed(1)} / ${(SIZE / 1048576).toFixed(1)} MB（${percent.toFixed(0)}%）`;
  if (process.stdout.isTTY) process.stdout.write(`\r${line}`);
  else if (percent >= shown + 10 || percent >= 100) {
    shown = Math.floor(percent / 10) * 10;
    console.log(line);
  }
}

/** 要一个字节，看服务器怎么答：回 206 说明认得分段，回 200 说明只肯整个给。顺便拿到文件长度 */
async function probe() {
  const res = await fetch(URL, { headers: { Range: "bytes=0-0" }, signal: AbortSignal.timeout(30_000) }).catch((err) => fail(`连不上 ${URL}：${err.message}`));
  if (res.status !== 206 && res.status !== 200) fail(`下载地址没有响应（HTTP ${res.status}）：${URL}`);
  await res.body?.cancel();
  if (res.status === 206) {
    const total = /\/(\d+|\*)$/.exec(res.headers.get("content-range") || "");
    return { ranged: true, length: total && total[1] !== "*" ? Number(total[1]) : 0 };
  }
  return { ranged: false, length: Number(res.headers.get("content-length")) };
}

/** 下载从 start 到 end 的这一段（两头都算）。服务器不理会分段、把整个文件送回来时，从中截取要的那一段 */
async function fetchRange(start, end) {
  const controller = new AbortController();
  let idle = setTimeout(() => controller.abort(), IDLE_MS);
  let got = 0;
  try {
    const res = await fetch(URL, { headers: { Range: `bytes=${start}-${end}` }, signal: controller.signal });
    if (res.status !== 206 && res.status !== 200) {
      await res.body?.cancel();
      throw new Error(`HTTP ${res.status}`);
    }
    const pieces = [];
    for await (const piece of res.body) {
      clearTimeout(idle);
      idle = setTimeout(() => controller.abort(), IDLE_MS);
      pieces.push(Buffer.from(piece));
      got += piece.length;
      received += piece.length;
    }
    const data = Buffer.concat(pieces);
    return data.length === end - start + 1 ? data : data.subarray(start, end + 1);
  } catch (err) {
    // 这一段没下完，把刚才数进去的字节退回来
    received -= got;
    throw err;
  } finally {
    clearTimeout(idle);
  }
}

async function download(ranged, length) {
  if (length !== SIZE) fail(`下载地址上的文件是 ${length || "未知"} 字节，预期的模型是 ${SIZE} 字节。换过地址的话，核对一下是不是同一个模型。`);
  if (!ranged) console.log("这台服务器不支持分段下载，只能用一个连接慢慢下。");
  const count = ranged ? PARTS : 1;
  const cuts = Array.from({ length: count }, (_, i) => [Math.floor((SIZE * i) / count), Math.floor((SIZE * (i + 1)) / count) - 1]);
  const parts = new Array(count);
  const ticker = setInterval(showProgress, 1000);
  try {
    await Promise.all(
      cuts.map(async ([start, end], i) => {
        for (let attempt = 1; ; attempt += 1) {
          try {
            parts[i] = await fetchRange(start, end);
            return;
          } catch (err) {
            if (attempt >= TRIES) throw err;
            await sleep(1500 * attempt);
          }
        }
      }),
    );
  } finally {
    clearInterval(ticker);
  }
  showProgress();
  if (process.stdout.isTTY) process.stdout.write("\n");
  return Buffer.concat(parts);
}

/** 压缩包的目录：每个文件的名字、压缩方式、校验值、大小和在包里的位置 */
function listZip(zip) {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) fail("下载到的内容不是 zip 压缩包。");
  let at = zip.readUInt32LE(end + 16);
  const entries = [];
  for (let i = 0, total = zip.readUInt16LE(end + 10); i < total; i += 1) {
    if (zip.readUInt32LE(at) !== 0x02014b50) fail("zip 的目录读不出来。");
    const nameLength = zip.readUInt16LE(at + 28);
    const packed = zip.readUInt32LE(at + 20);
    const size = zip.readUInt32LE(at + 24);
    if (packed === 0xffffffff || size === 0xffffffff) fail("这个压缩包用了 zip64 格式，脚本还不认。");
    entries.push({
      name: zip.subarray(at + 46, at + 46 + nameLength).toString("utf8"),
      method: zip.readUInt16LE(at + 10),
      crc: zip.readUInt32LE(at + 16),
      packed,
      size,
      local: zip.readUInt32LE(at + 42),
    });
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return entries;
}

/** 先解到一个临时目录，全部解完、核对过再换到正式位置，免得留下解了一半的模型 */
function unpack(zip, entries) {
  const staging = `${target}.part`;
  rmSync(staging, { recursive: true, force: true });
  let files = 0;
  try {
    for (const entry of entries) {
      // 包里还有一个说明文件（README），引擎用不着，不带进安装包
      if (entry.name.endsWith("/") || entry.name === `${NAME}/README`) continue;
      // 包里有一个和模型同名的顶层目录，去掉它
      const relative = entry.name.startsWith(`${NAME}/`) ? entry.name.slice(NAME.length + 1) : entry.name;
      if (!relative || path.isAbsolute(relative) || relative.split("/").includes("..")) fail(`压缩包里有一个不该有的路径：${entry.name}`);
      const start = entry.local + 30 + zip.readUInt16LE(entry.local + 26) + zip.readUInt16LE(entry.local + 28);
      const packed = zip.subarray(start, start + entry.packed);
      if (entry.method !== 0 && entry.method !== 8) fail(`压缩包用了不认识的压缩方式（${entry.method}）：${relative}`);
      const data = entry.method === 8 ? inflateRawSync(packed) : packed;
      if (data.length !== entry.size || (crc32(data) >>> 0) !== entry.crc) fail(`${relative} 解出来和压缩包里记的对不上。`);
      const file = path.join(staging, relative);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, data);
      files += 1;
    }
    rmSync(target, { recursive: true, force: true });
    renameSync(staging, target);
  } catch (err) {
    rmSync(staging, { recursive: true, force: true });
    throw err;
  }
  return files;
}

console.log(`下载 ${URL}`);
const { ranged, length } = await probe();
const zip = await download(ranged, length);
const digest = createHash("sha256").update(zip).digest("hex");
if (zip.length !== SIZE || digest !== SHA256) fail(`下载到的文件和预期的不一样（${zip.length} 字节，SHA-256 ${digest}），没有解压。`);
console.log("压缩包核对无误，正在解压……");
mkdirSync(outDir, { recursive: true });
const files = unpack(zip, listZip(zip));
console.log(`好了：${files} 个文件，解到了 ${target}`);
