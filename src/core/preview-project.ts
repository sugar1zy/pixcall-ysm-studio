// Data adapter from raw Bedrock/YSM project files to the existing G1 renderer.
// pnpm-free, pure data preparation: no Three.js scene or animation semantics live here.
import { buildSpecFromGeometryJSON } from "@/preview-3d/model/spec-builder.ts";
import type { Spec3D } from "@/preview-3d/mesh/model3d.ts";
import { extractYsmFeatures, type YsmAction, type YsmFormGroup } from "./ysm-metadata.ts";

type JsonRecord = Record<string, unknown>;
const record = (value: unknown): JsonRecord | null =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as JsonRecord : null;

export interface PreviewModel {
  ref: string;
  spec: Spec3D;
  bones: number;
  cubes: number;
  rotatedBones: number;
  specBones: number;
  /** Authoritative parent names from raw geometry; spec conversion may omit some. */
  parents?: Record<string, string>;
}
export interface PreviewTexture { ref: string; bytes: Uint8Array; mime: string; }
export interface PreviewAnimation { key: string; ref: string; text: string; }
export interface PreviewController { ref: string; text: string; }
export interface PreviewFunction { ref: string; name: string; event: string; source: string; }
export interface PreviewAudio { ref: string; bytes: Uint8Array; mime: string; }
export interface PreviewProject {
  manifestPath: string;
  models: PreviewModel[];
  textures: PreviewTexture[];
  animations: PreviewAnimation[];
  controllerCount: number;
  controllers: PreviewController[];
  functions: PreviewFunction[];
  /** Bundled OGG/WAV/MP3/M4A/FLAC assets, addressed by animation sound_effects names. */
  audio?: PreviewAudio[];
  properties: JsonRecord;
  defaultTexture: string | null;
  actions: YsmAction[];
  formGroups: YsmFormGroup[];
}

function cleanRef(ref: string): string {
  const normalized = ref.replaceAll("\\", "/").replace(/^\.\//, "").replace(/^\/+/, "");
  if (normalized.split("/").some((part) => part === ".." || part === ".")) throw new Error(`不安全或无效的资源路径：${ref}`);
  return normalized;
}

function itemRef(value: unknown): string | null {
  if (typeof value === "string") return cleanRef(value);
  const obj = record(value);
  for (const key of ["path", "uv", "model", "file"]) {
    if (typeof obj?.[key] === "string") return cleanRef(obj[key] as string);
  }
  return null;
}

function primaryModel(value: unknown): string {
  if (typeof value === "string") return cleanRef(value);
  const obj = record(value);
  if (obj) {
    if (typeof obj.main === "string") return cleanRef(obj.main);
    for (const candidate of Object.values(obj)) {
      const ref = itemRef(candidate);
      if (ref) return ref;
    }
  }
  const ref = itemRef(value);
  if (ref) return ref;
  throw new Error("ysm.json 的 files.player.model 没有可用模型");
}

function refs(value: unknown): string[] {
  if (typeof value === "string") return [cleanRef(value)];
  if (Array.isArray(value)) return value.flatMap((item) => { const ref = itemRef(item); return ref ? [ref] : []; });
  const obj = record(value);
  if (!obj) return [];
  return Object.values(obj).map((item) => itemRef(item)).filter((ref): ref is string => ref !== null);
}

function resolveFile(files: ReadonlyMap<string, Uint8Array>, ref: string, folder: string): string {
  if (files.has(ref)) return ref;
  const prefixed = cleanRef(`${folder}/${ref}`);
  if (files.has(prefixed)) return prefixed;
  throw new Error(`解密产物缺少清单声明的文件：${ref}`);
}

function decodeUtf8(bytes: Uint8Array, label: string): string {
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { throw new Error(`文件不是有效的 UTF-8：${label}`); }
}

function decodeJson(bytes: Uint8Array, label: string): unknown {
  const text = decodeUtf8(bytes, label).replace(/^\uFEFF/, "");
  try { return JSON.parse(text); }
  catch (error) {
    if (error instanceof SyntaxError) {
      // Some community exports leave // or /* */ annotations in ysm.json.
      // Strip comments only outside quoted strings, then accept standard JSONC.
      let out = "", quoted = false, escaped = false;
      for (let i = 0; i < text.length; i++) {
        const c = text[i], next = text[i + 1];
        if (quoted) { out += c; if (escaped) escaped = false; else if (c === "\\") escaped = true; else if (c === '"') quoted = false; continue; }
        if (c === '"') { quoted = true; out += c; continue; }
        if (c === "/" && next === "/") { while (i < text.length && text[i] !== "\n") i++; out += "\n"; continue; }
        if (c === "/" && next === "*") { i += 2; while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++; i++; continue; }
        out += c;
      }
      try { return JSON.parse(out); } catch { throw new Error(`${label} JSON 解析失败：${error.message}`); }
    }
    throw error;
  }
}

function normalizeGeometry(input: unknown): { text: string; bones: number; cubes: number; rotatedBones: number; parents: Record<string, string> } {
  const copy = structuredClone(input) as {
    "minecraft:geometry"?: Array<{ bones?: Array<{ cubes?: Array<{ uv?: unknown }>; rotation?: number[] }> }>;
  };
  const bones = copy["minecraft:geometry"]?.[0]?.bones;
  if (!Array.isArray(bones)) throw new Error("模型 JSON 缺少 minecraft:geometry[0].bones");
  let cubes = 0;
  let rotatedBones = 0;
  const parents: Record<string, string> = {};
  for (const bone of bones) {
    const raw = bone as { name?: unknown; parent?: unknown };
    if (typeof raw.name === "string" && typeof raw.parent === "string") parents[raw.name] = raw.parent;
    if (bone.rotation?.some((value) => Math.abs(value) > 1e-9)) rotatedBones++;
    for (const cube of bone.cubes ?? []) {
      cubes++;
      if (cube.uv && typeof cube.uv === "object" && !Array.isArray(cube.uv)) cube.uv = JSON.stringify(cube.uv);
    }
  }
  return { text: JSON.stringify(copy), bones: bones.length, cubes, rotatedBones, parents };
}

function discoverManifest(source: ReadonlyMap<string, Uint8Array>): string {
  const candidates = Array.from(source.keys()).map(cleanRef).filter((path) => path.split("/").pop()?.toLowerCase() === "ysm.json");
  candidates.sort((a, b) => a.split("/").length - b.split("/").length || a.length - b.length);
  if (!candidates[0]) throw new Error("解密产物中没有 ysm.json 清单");
  return candidates[0];
}

/** Very old decrypted packs contain bare main.json/arm.json/texture.png and no ysm.json.
 * Build the same normalized manifest in memory from recognized files beside main.json. */
function synthesizeLegacyManifest(source: ReadonlyMap<string, Uint8Array>): { files: Map<string, Uint8Array>; manifestPath: string } | null {
  const paths = [...source.keys()].map(cleanRef);
  const main = paths.filter((path) => path.split("/").pop()?.toLowerCase() === "main.json")
    .sort((a, b) => a.split("/").length - b.split("/").length || a.length - b.length)[0];
  if (!main) return null;
  const root = main.includes("/") ? main.slice(0, main.lastIndexOf("/") + 1) : "";
  const siblings = paths.filter((path) => path.startsWith(root)).map((path) => path.slice(root.length));
  const textures = siblings.filter((path) => /\.(png|jpg|jpeg|webp)$/i.test(path) && !path.includes("/"))
    .sort((a, b) => {
      const preferred = (name: string) => /^(texture|skin|main)\./i.test(name) ? 0 : 1;
      return preferred(a) - preferred(b);
    });
  if (!textures.length) return null;
  const animations: Record<string, string> = {};
  for (const path of siblings) {
    const match = path.match(/^([^/]+)\.animation\.json$/i);
    if (match) animations[match[1]] = path;
  }
  const manifest = {
    format_version: "1.12.0", properties: {}, metadata: {},
    files: { player: { model: { main: "main.json" }, animation: animations, animation_controllers: [], texture: textures } },
  };
  const manifestPath = `${root}ysm.json`;
  const files = new Map(source);
  files.set(manifestPath, new TextEncoder().encode(JSON.stringify(manifest)));
  return { files, manifestPath };
}

/** Builds the renderable subset from a complete relative file map and the root ysm.json path. */
export function buildPreviewProject(source: ReadonlyMap<string, Uint8Array>, requestedManifest?: string): PreviewProject {
  let filesSource = source;
  let manifestPath: string;
  if (requestedManifest) manifestPath = requestedManifest;
  else {
    try { manifestPath = discoverManifest(source); }
    catch (error) {
      const legacy = synthesizeLegacyManifest(source);
      if (!legacy) throw error;
      filesSource = legacy.files; manifestPath = legacy.manifestPath;
    }
  }
  const root = manifestPath.includes("/") ? manifestPath.slice(0, manifestPath.lastIndexOf("/") + 1) : "";
  const prefix = cleanRef(root).replace(/\/?$/, root ? "/" : "");
  const files = new Map<string, Uint8Array>();
  for (const [path, bytes] of filesSource) {
    const clean = cleanRef(path);
    if (prefix && !clean.startsWith(prefix)) continue;
    files.set(prefix ? clean.slice(prefix.length) : clean, bytes);
  }
  const manifest = record(decodeJson(files.get(cleanRef(manifestPath).slice(prefix.length))!, manifestPath));
  if (!manifest) throw new Error("ysm.json 根节点不是对象");
  const player = record(record(manifest.files)?.player);
  if (!player) throw new Error("ysm.json 缺少 files.player");

  const modelRef = resolveFile(files, primaryModel(player.model), "models");
  const geometry = normalizeGeometry(decodeJson(files.get(modelRef)!, modelRef));
  const spec = JSON.parse(buildSpecFromGeometryJSON(geometry.text)) as Spec3D;
  if (!spec.models?.length) throw new Error(`${modelRef} 未能生成任何模型`);
  const specBones = spec.models.reduce((count, model) => count + (model.bones?.length ?? 0), 0);
  const models: PreviewModel[] = [{ ref: modelRef, spec, bones: geometry.bones, cubes: geometry.cubes, rotatedBones: geometry.rotatedBones, specBones, parents: geometry.parents }];

  const properties = record(manifest.properties) ?? {};
  const defaultTexture = typeof properties.default_texture === "string" ? properties.default_texture : null;
  const textures: PreviewTexture[] = refs(player.texture).map((ref) => {
    const resolved = resolveFile(files, ref, "textures");
    const lower = resolved.toLowerCase();
    const mime = lower.endsWith(".jpg") || lower.endsWith(".jpeg") ? "image/jpeg" : "image/png";
    return { ref: resolved, bytes: files.get(resolved)!, mime };
  });
  if (!textures.length) throw new Error("ysm.json 没有声明玩家纹理");
  if (defaultTexture) {
    const base = defaultTexture.replaceAll("\\", "/").split("/").pop()?.toLowerCase();
    const index = textures.findIndex((texture) => texture.ref.split("/").pop()?.toLowerCase() === base);
    if (index > 0) textures.unshift(...textures.splice(index, 1));
  }
  const animationMap = record(player.animation);
  const animationDecls: Array<[string, string]> = animationMap
    ? Object.entries(animationMap).map(([key, value]) => [key, itemRef(value) ?? ""]).filter((entry): entry is [string, string] => entry[1] !== "")
    : refs(player.animation).map((ref, index) => [ref.split("/").pop()?.replace(/\.animation\.json$/i, "") ?? `animation${index}`, ref]);
  const animations: PreviewAnimation[] = animationDecls.map(([key, ref]) => {
    const resolved = resolveFile(files, ref, "animations");
    return { key, ref: resolved, text: decodeUtf8(files.get(resolved)!, resolved) };
  });
  const controllerRefs = refs(player.animation_controllers);
  const controllers: PreviewController[] = controllerRefs.map((ref) => {
    const resolved = resolveFile(files, ref, "controller");
    return { ref: resolved, text: decodeUtf8(files.get(resolved)!, resolved) };
  });
  const functions: PreviewFunction[] = [];
  for (const [ref, bytes] of files) {
    if (!ref.startsWith("functions/") || !ref.toLowerCase().endsWith(".molang")) continue;
    const stem = ref.split("/").pop()!.replace(/\.molang$/i, "");
    const [name, event = "player_update"] = stem.split("@");
    functions.push({ ref, name, event, source: decodeUtf8(bytes, ref) });
  }
  const parsedNames = new Set<string>();
  for (const animation of animations) {
    try {
      const entries = record(record(JSON.parse(animation.text))?.animations);
      if (entries) for (const name of Object.keys(entries)) parsedNames.add(name);
    } catch { /* malformed animation files surface through the parser diagnostics */ }
  }
  const features = extractYsmFeatures(properties, parsedNames);
  const audio: PreviewAudio[] = [];
  for (const [ref, bytes] of files) {
    const lower = ref.toLowerCase();
    const ext = lower.match(/\.(ogg|wav|mp3|m4a|flac)$/)?.[1];
    if (!ext || ref.split("/").some((part) => part.startsWith("."))) continue;
    const mime = ext === "ogg" ? "audio/ogg" : ext === "wav" ? "audio/wav" : ext === "mp3" ? "audio/mpeg" : ext === "m4a" ? "audio/mp4" : "audio/flac";
    audio.push({ ref, bytes, mime });
  }
  return {
    manifestPath: cleanRef(manifestPath), models, textures, animations, controllerCount: controllerRefs.length,
    controllers, functions, audio, properties, defaultTexture, actions: features.actions, formGroups: features.formGroups,
  };
}

/** G1 keeps its original read-only dev fixture route; fetch into the same normalized project format. */
export async function fetchRawMikuProject(base = "/__g1/miku"): Promise<PreviewProject> {
  const manifestResponse = await fetch(`${base}/ysm.json`);
  if (!manifestResponse.ok) throw new Error(`原始 miku 清单 HTTP ${manifestResponse.status}`);
  const manifestText = await manifestResponse.text();
  const manifest = record(JSON.parse(manifestText));
  const player = record(record(manifest?.files)?.player);
  if (!player) throw new Error("原始 miku 清单缺少 files.player");
  const paths = Array.from(new Set([
    primaryModel(player.model), ...refs(player.model).slice(0, 1), ...refs(player.texture),
    ...refs(player.animation), ...refs(player.animation_controllers),
  ]));
  const fetched = await Promise.all(paths.map(async (ref) => {
    const response = await fetch(`${base}/${ref}`);
    if (!response.ok) throw new Error(`原始 miku 文件 ${ref}: HTTP ${response.status}`);
    return [ref, new Uint8Array(await response.arrayBuffer())] as const;
  }));
  const files = new Map<string, Uint8Array>(fetched);
  files.set("ysm.json", new TextEncoder().encode(manifestText));
  return buildPreviewProject(files, "ysm.json");
}
