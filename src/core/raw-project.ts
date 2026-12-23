// Raw YSM project sources (ZIP or folder). These bypass encrypted geometry reconstruction.
export interface RawProjectFiles {
  files: Map<string, Uint8Array>;
  manifestPath: string;
}

const MAX_ARCHIVE_BYTES = 256 * 1024 * 1024;
const MAX_UNCOMPRESSED_BYTES = 128 * 1024 * 1024;
const MAX_TOTAL_BYTES = 256 * 1024 * 1024;
const MAX_ENTRIES = 2048;

function cleanPath(value: string): string {
  const path = value.replaceAll("\\", "/").replace(/^\.\//, "").replace(/^\/+/, "");
  if (!path || path.split("/").some((part) => part === "..")) throw new Error(`工程包含无效资源路径：${value}`);
  return path;
}

function discoverManifest(files: ReadonlyMap<string, Uint8Array>): string | null {
  const candidates = [...files.keys()].filter((path) => path.split("/").pop()?.toLowerCase() === "ysm.json");
  candidates.sort((a, b) => a.split("/").length - b.split("/").length || a.length - b.length);
  // Legacy raw packs can legitimately consist only of main.json/arm.json plus texture.
  // preview-project synthesizes their manifest; only reject if no recognizable model exists.
  if (!candidates[0] && ![...files.keys()].some((path) => path.split("/").pop()?.toLowerCase() === "main.json")) {
    throw new Error("压缩包/文件夹中没有可识别的 ysm.json 或 main.json 原始工程文件");
  }
  return candidates[0] ?? "";
}

async function inflateRaw(bytes: Uint8Array): Promise<Uint8Array> {
  const source = new Blob([new Uint8Array(bytes)]).stream();
  const inflated = source.pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(inflated).arrayBuffer());
}

/** ZIP names without the UTF-8 flag are legacy code-page bytes. Many Chinese
 * Windows archives store GBK/GB18030 here while keeping JSON content UTF-8. */
function decodeZipName(bytes: Uint8Array, flags: number): string {
  if ((flags & 0x800) !== 0) return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  for (const encoding of ["utf-8", "gb18030"]) {
    try { return new TextDecoder(encoding, { fatal: true }).decode(bytes); } catch { /* try next legacy code page */ }
  }
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return text;
}

/** Extract a conventional ZIP project in memory. ZIP64 and encrypted archives are rejected explicitly. */
export async function readRawProjectZip(input: ArrayBuffer | Uint8Array): Promise<RawProjectFiles> {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.byteLength > MAX_ARCHIVE_BYTES) throw new Error("工程 ZIP 超过 256 MB 上限");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let at = bytes.byteLength - 22; at >= Math.max(0, bytes.byteLength - 65557); at--) {
    if (view.getUint32(at, true) === 0x06054b50) { eocd = at; break; }
  }
  if (eocd < 0) throw new Error("不是有效的 ZIP 工程包：找不到中央目录");
  const count = view.getUint16(eocd + 10, true);
  const size = view.getUint32(eocd + 12, true);
  let cursor = view.getUint32(eocd + 16, true);
  if (count === 0xffff || size === 0xffffffff || cursor === 0xffffffff) throw new Error("暂不支持 ZIP64 工程包");
  if (count > MAX_ENTRIES || cursor + size > bytes.byteLength) throw new Error("ZIP 中央目录损坏或条目过多");
  const files = new Map<string, Uint8Array>();
  let total = 0;
  for (let index = 0; index < count; index++) {
    if (cursor + 46 > bytes.byteLength || view.getUint32(cursor, true) !== 0x02014b50) throw new Error("ZIP 中央目录条目损坏");
    const flags = view.getUint16(cursor + 8, true);
    const method = view.getUint16(cursor + 10, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    const localOffset = view.getUint32(cursor + 42, true);
    if ((flags & 1) !== 0) throw new Error("不支持带密码的 ZIP 工程包");
    if (uncompressedSize > MAX_UNCOMPRESSED_BYTES || total + uncompressedSize > MAX_TOTAL_BYTES) throw new Error("工程解压后超过安全上限");
    const name = cleanPath(decodeZipName(bytes.subarray(cursor + 46, cursor + 46 + nameLength), flags));
    cursor += 46 + nameLength + extraLength + commentLength;
    if (name.endsWith("/")) continue;
    if (localOffset + 30 > bytes.byteLength || view.getUint32(localOffset, true) !== 0x04034b50) throw new Error(`ZIP 本地文件头损坏：${name}`);
    const dataStart = localOffset + 30 + view.getUint16(localOffset + 26, true) + view.getUint16(localOffset + 28, true);
    const end = dataStart + compressedSize;
    if (end > bytes.byteLength) throw new Error(`ZIP 文件数据越界：${name}`);
    const packed = bytes.subarray(dataStart, end);
    let plain: Uint8Array;
    if (method === 0) plain = packed.slice();
    else if (method === 8) plain = await inflateRaw(packed);
    else throw new Error(`ZIP 使用了不支持的压缩方式 ${method}：${name}`);
    if (plain.byteLength !== uncompressedSize) throw new Error(`ZIP 解压长度不符：${name}`);
    total += plain.byteLength;
    files.set(name, plain);
  }
  return { files, manifestPath: discoverManifest(files)! };
}

/** Read a directory chosen with <input webkitdirectory>; paths keep their relative structure. */
export async function readRawProjectFolder(list: ArrayLike<File>): Promise<RawProjectFiles> {
  const files = new Map<string, Uint8Array>();
  let total = 0;
  if (list.length > MAX_ENTRIES) throw new Error("工程文件夹文件过多");
  for (const file of Array.from(list)) {
    if (!file.name || file.name === ".DS_Store" || file.name === "Thumbs.db") continue;
    if (file.size > MAX_UNCOMPRESSED_BYTES || total + file.size > MAX_TOTAL_BYTES) throw new Error("工程文件夹超过大小上限");
    const path = cleanPath(file.webkitRelativePath || file.name);
    if (files.has(path)) throw new Error(`工程文件夹包含重名文件：${path}`);
    files.set(path, new Uint8Array(await file.arrayBuffer()));
    total += file.size;
  }
  return { files, manifestPath: discoverManifest(files)! };
}
