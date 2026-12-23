import "./style.css";
import "./g2.css";
import { G1Scene, type G1Diagnostics } from "./scene.ts";
import { YsmDecoderClient } from "../core/decoder-client.ts";
import { DECODER_RUNTIME_VERSION, PARSER_VERSION } from "../core/decoder-protocol.ts";
import { buildPreviewProject } from "../core/preview-project.ts";

const SAMPLES = ["小鎖那.ysm", "大肥鱼.ysm", "初音.ysm", "魔女之旅.伊蕾娜 v1.3.ysm"];
type Phase = "idle" | "loading" | "ready" | "error";

const $ = <T extends HTMLElement>(id: string): T => {
  const element = document.getElementById(id);
  if (!element) throw new Error(`missing element #${id}`);
  return element as T;
};
const canvas = $<HTMLCanvasElement>("view");
const play = $<HTMLButtonElement>("play");
const reset = $<HTMLButtonElement>("reset");
const anim = $<HTMLSelectElement>("anim");
const sample = $<HTMLSelectElement>("sample");
const fileInput = $<HTMLInputElement>("file");
const time = $<HTMLInputElement>("time");
const clock = $<HTMLOutputElement>("clock");
const status = $<HTMLDivElement>("status");
const diag = $<HTMLPreElement>("diag");
const runtime = $<HTMLSpanElement>("runtime");

const scene = new G1Scene(canvas);
const decoder = new YsmDecoderClient();
let attempt = 0;
let phase: Phase = "idle";
const g2 = {
  runtimeVersion: DECODER_RUNTIME_VERSION as string, parserVersion: PARSER_VERSION as string, phase: phase as Phase,
  input: null as { name: string; bytes: number | null } | null,
  decode: null as null | {
    decodeMs: number; totalMs: number; files: Array<{ path: string; bytes: number }>;
  },
  project: null as null | {
    buildMs: number; manifestPath: string; controllerCount: number;
    models: Array<{ ref: string; bones: number; cubes: number; rotatedBones: number; specBones: number }>;
    textures: Array<{ ref: string; bytes: number }>; animations: string[];
  },
  scene: scene.diagnostics as G1Diagnostics,
  worker: { created: 0, terminated: 0, alive: false },
  loadedSamples: [] as string[],
  error: null as string | null,
};

for (const name of SAMPLES) {
  const option = document.createElement("option");
  option.value = name;
  option.textContent = name;
  sample.append(option);
}

function sync(): void {
  const d = scene.diagnostics;
  play.disabled = phase !== "ready";
  anim.disabled = phase !== "ready";
  time.disabled = phase !== "ready";
  reset.disabled = phase !== "ready";
  play.textContent = scene.isPlaying() ? "暂停" : "播放";
  time.max = String(scene.getDuration() || 1);
  if (document.activeElement !== time) time.value = String(scene.getTime());
  clock.value = `${scene.getTime().toFixed(2)}s`;
  g2.worker = { created: decoder.workerCreations, terminated: decoder.workerTerminations, alive: decoder.workerCreations > decoder.workerTerminations };
  diag.textContent = JSON.stringify(g2, null, 2);
  runtime.textContent = `${DECODER_RUNTIME_VERSION} · rAF ${d.rafFrames} · draw ${d.renderCount}`;
  status.classList.toggle("error", phase === "error");
  if (phase === "ready") {
    status.textContent = `${g2.input?.name ?? ""} · ${scene.isPlaying() ? "播放中" : "已暂停"} · ${d.selected} · ${scene.getTime().toFixed(2)} / ${scene.getDuration().toFixed(2)} s`;
  } else if (phase === "error") {
    status.textContent = `解密/渲染失败：${g2.error ?? "未知错误"}`;
  }
}
scene.setStateListener(sync);

function describeError(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

function begin(name: string, bytes: number | null, run: number): void {
  phase = "loading";
  g2.phase = phase;
  g2.input = { name, bytes };
  g2.decode = null;
  g2.project = null;
  g2.error = null;
  scene.unloadModel();
  document.documentElement.dataset.g2 = "loading";
  status.textContent = `正在 Worker 中解密 ${name}…`;
  sync();
  if (run !== attempt) throw new Error("stale load");
}

function fail(error: unknown, run: number): false {
  if (run !== attempt) return false;
  phase = "error";
  g2.phase = phase;
  g2.error = describeError(error);
  document.documentElement.dataset.g2 = "error";
  sync();
  return false;
}

async function execute(bytes: Uint8Array, name: string, run: number): Promise<boolean> {
  try {
    begin(name, bytes.byteLength, run);
    const decoded = await decoder.decode(bytes);
    if (run !== attempt) return false;
    g2.runtimeVersion = decoded.runtimeVersion;
    g2.parserVersion = decoded.parserVersion;
    g2.decode = {
      decodeMs: decoded.decodeMs, totalMs: decoded.totalMs,
      files: decoded.files.map((file) => ({ path: file.path, bytes: file.bytes.byteLength })),
    };
    sync();
    const started = performance.now();
    const files = new Map(decoded.files.map((file) => [file.path, file.bytes]));
    const project = buildPreviewProject(files);
    const buildMs = performance.now() - started;
    const renderStarted = performance.now();
    await scene.loadProject(project, renderStarted);
    if (run !== attempt) return false;
    g2.project = {
      buildMs, manifestPath: project.manifestPath, controllerCount: project.controllerCount,
      models: project.models.map(({ ref, bones, cubes, rotatedBones, specBones }) => ({ ref, bones, cubes, rotatedBones, specBones })),
      textures: project.textures.map(({ ref, bytes: data }) => ({ ref, bytes: data.byteLength })),
      animations: project.animations.map(({ ref }) => ref),
    };
    if (!g2.loadedSamples.includes(name)) g2.loadedSamples.push(name);
    phase = "ready";
    g2.phase = phase;
    document.documentElement.dataset.g2 = "ready";
    if (scene.isReducedMotion() && scene.isPlaying()) scene.toggle();
    sync();
    return true;
  } catch (error) {
    return fail(error, run);
  }
}

function loadBytes(bytes: Uint8Array, name: string): Promise<boolean> {
  return execute(bytes, name, ++attempt);
}

async function loadSample(name: string): Promise<boolean> {
  const run = ++attempt;
  try { begin(name, null, run); }
  catch { return false; }
  try {
    const response = await fetch(`/__g2/sample/${encodeURIComponent(name)}`, { cache: "no-store" });
    if (!response.ok) throw new Error(`样本请求失败：HTTP ${response.status}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (run !== attempt) return false;
    return execute(bytes, name, run);
  } catch (error) {
    return fail(error, run);
  }
}

play.addEventListener("click", () => { scene.toggle(); sync(); });
reset.addEventListener("click", () => scene.resetCamera());
anim.addEventListener("change", () => scene.select(anim.selectedIndex));
time.addEventListener("input", () => {
  const wasPlaying = scene.isPlaying();
  if (wasPlaying) scene.toggle();
  scene.seek(Number(time.value));
  if (wasPlaying) scene.toggle();
  clock.value = `${Number(time.value).toFixed(2)}s`;
  sync();
});
sample.addEventListener("change", () => { void loadSample(sample.value); });
fileInput.addEventListener("change", async () => {
  const file = fileInput.files?.[0];
  if (!file) return;
  try { await loadBytes(new Uint8Array(await file.arrayBuffer()), file.name); }
  catch (error) { fail(error, attempt); }
  fileInput.value = "";
});
let disposed = false;
function dispose(): void {
  if (disposed) return;
  disposed = true;
  decoder.dispose();
  scene.dispose();
}
window.addEventListener("beforeunload", dispose);

(window as unknown as Record<string, unknown>).__ysmG2 = {
  diagnostics: g2, scene, decoder, loadBytes, loadSample, dispose,
  getAttempt: () => attempt,
};
const requested = new URLSearchParams(location.search).get("sample");
const first = requested && SAMPLES.includes(requested) ? requested : SAMPLES[0];
sample.value = first;
void loadSample(first);
