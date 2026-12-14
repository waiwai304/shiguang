// 只用于已校验的离线模型和本机编译出的 APK。读取选中的条目，不写到磁盘。
import { crc32, inflateRawSync } from "node:zlib";

/** 压缩包的目录：每个文件的名字、压缩方式、校验值、大小和在包里的位置 */
export function listZip(zip) {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) throw new Error("文件不是 zip 压缩包。");
  let at = zip.readUInt32LE(end + 16);
  const entries = [];
  for (let i = 0, total = zip.readUInt16LE(end + 10); i < total; i += 1) {
    if (zip.readUInt32LE(at) !== 0x02014b50) throw new Error("zip 的目录读不出来。");
    const nameLength = zip.readUInt16LE(at + 28);
    const packed = zip.readUInt32LE(at + 20);
    const size = zip.readUInt32LE(at + 24);
    if (packed === 0xffffffff || size === 0xffffffff) throw new Error("这个压缩包用了 zip64 格式，脚本还不认。");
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

export function readEntry(zip, entry) {
  if (zip.readUInt32LE(entry.local) !== 0x04034b50) throw new Error(`压缩包条目损坏：${entry.name}`);
  const start = entry.local + 30 + zip.readUInt16LE(entry.local + 26) + zip.readUInt16LE(entry.local + 28);
  const packed = zip.subarray(start, start + entry.packed);
  if (entry.method !== 0 && entry.method !== 8) throw new Error(`压缩包用了不认识的压缩方式（${entry.method}）：${entry.name}`);
  const data = entry.method === 8 ? inflateRawSync(packed) : packed;
  if (data.length !== entry.size || (crc32(data) >>> 0) !== entry.crc) throw new Error(`${entry.name} 解出来和压缩包里记的对不上。`);
  return data;
}
