import "./debug/g3.css";
import pixcall from "pixcall";
import { G3Scene } from "./debug/g3-scene.ts";
import { YsmDecoderClient } from "./core/decoder-client.ts";
import { DECODER_RUNTIME_VERSION, PARSER_VERSION, type DecodeResult } from "./core/decoder-protocol.ts";
import { buildPreviewProject } from "./core/preview-project.ts";
import { readRawProjectFolder, readRawProjectZip, type RawProjectFiles } from "./core/raw-project.ts";
import { readDecodeCache, writeDecodeCache } from "./core/decode-cache.ts";
import type { YsmAction, YsmFormField } from "./core/ysm-metadata.ts";

type Phase = "idle" | "loading" | "ready" | "error";
const $ = <T extends HTMLElement>(id: string): T => {
  const element = document.getElementById(id);
  if (!element) throw new Error(`missing element #${id}`);
  return element as T;
};
const canvas = $<HTMLCanvasElement>("view");
const panel = $<HTMLElement>("panel");
const panelToggle = $<HTMLButtonElement>("panel-toggle");
const play = $<HTMLButtonElement>("play");
const reset = $<HTMLButtonElement>("reset");
const speed = $<HTMLSelectElement>("speed");
const progress = $<HTMLInputElement>("progress");
const clock = $<HTMLOutputElement>("clock");
const loop = $<HTMLInputElement>("loop");
const showcase = $<HTMLInputElement>("showcase");
const sound = $<HTMLInputElement>("sound");
const textureWrap = $<HTMLDivElement>("texture-wrap");
const textureSelect = $<HTMLSelectElement>("texture");
const actionsHost = $<HTMLDivElement>("actions");
const formsHost = $<HTMLDivElement>("forms");
const actionCount = $<HTMLSpanElement>("action-count");
const lookCount = $<HTMLSpanElement>("look-count");
const status = $<HTMLDivElement>("status");
const runtime = $<HTMLSpanElement>("runtime");
const modelName = $<HTMLSpanElement>("model-name");
const rawZipInput = $<HTMLInputElement>("raw-zip");
const rawFolderInput = $<HTMLInputElement>("raw-folder");
const openZip = $<HTMLButtonElement>("open-zip");
const openFolder = $<HTMLButtonElement>("open-folder");

const scene = new G3Scene(canvas);
const decoder = new YsmDecoderClient();
let phase: Phase = "idle";
let disposed = false;
let hostEntryId: string | null = null;
let hostRawZip = false;
let coverTicket = 0;
let scrubWasPlaying = false;
let actionButtons: Array<{ id: string; button: HTMLButtonElement }> = [];
let boundFields: Array<{ field: YsmFormField; inputs: HTMLInputElement[]; output?: HTMLOutputElement }> = [];
const studio = {
  runtimeVersion: DECODER_RUNTIME_VERSION as string, parserVersion: PARSER_VERSION as string, phase: phase as Phase,
  sourceKind: "encrypted" as "encrypted" | "raw-zip" | "raw-folder",
  input: null as { name: string; bytes: number | null } | null, decode: null as null | { decodeMs: number; totalMs: number; files: number },
  project: null as null | { actions: number; formGroups: number; fields: number; functions: number; controllers: number; textures: number },
  cache: { hit: false, lookupMs: 0, stored: false },
  thumbnail: null as null | { generated: boolean; error?: string },
  scene: scene.diagnostics, error: null as string | null,
};

function themeFrom(preferences?: { colorMode?: string }): void {
  const mode = preferences?.colorMode ?? "system";
  const dark = mode === "dark" || (mode === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
}

function numberText(value: number, step = 0.1): string {
  const digits = step >= 1 ? 0 : step >= 0.1 ? 1 : 2;
  return value.toFixed(digits).replace(/\.?0+$/, "") || "0";
}

function refreshFields(): void {
  for (const bound of boundFields) {
    const value = scene.getVariable(bound.field.value);
    if (bound.field.type === "checkbox") bound.inputs[0].checked = Math.abs(value) > 1e-9;
    else if (bound.field.type === "range" && bound.inputs[0] !== document.activeElement) {
      bound.inputs[0].value = String(value);
      if (bound.output) bound.output.value = numberText(value, bound.field.step);
    } else if (bound.field.type === "radio") {
      const selected = Math.round(value);
      bound.inputs.forEach((input, index) => { input.checked = index === selected; });
    }
  }
}

function sync(): void {
  const ready = phase === "ready";
  play.disabled = reset.disabled = speed.disabled = progress.disabled = loop.disabled = !ready;
  showcase.disabled = !ready || !scene.hasDeclaredPreview();
  showcase.checked = scene.isShowcaseMode();
  sound.disabled = !ready || !scene.hasAudio();
  sound.checked = scene.isSoundEnabled();
  play.textContent = scene.isPlaying() ? "暂停" : "播放";
  const duration = scene.getDuration();
  progress.max = String(duration || 1);
  if (document.activeElement !== progress) progress.value = String(scene.getTime());
  clock.value = `${scene.getTime().toFixed(2)} / ${duration.toFixed(2)} s`;
  runtime.textContent = `${DECODER_RUNTIME_VERSION} · rAF ${scene.diagnostics.rafFrames} · draw ${scene.diagnostics.renderCount}`;
  for (const entry of actionButtons) entry.button.setAttribute("aria-pressed", String(entry.id === scene.getCurrentAction()?.id));
  if (ready) refreshFields();
}
scene.setStateListener(sync);

function describeError(error: unknown): string { return error instanceof Error ? `${error.name}: ${error.message}` : String(error); }
function fail(error: unknown): void {
  phase = "error"; studio.phase = phase; studio.error = describeError(error);
  document.documentElement.dataset.studio = "error";
  status.hidden = false; status.classList.add("error"); status.textContent = `模型预览失败：${studio.error}`;
  sync();
}

function buildActions(actions: ReadonlyArray<YsmAction>): void {
  actionsHost.replaceChildren(); actionButtons = [];
  actionCount.textContent = String(actions.length);
  if (!actions.length) { const empty = document.createElement("p"); empty.className = "empty"; empty.textContent = "该模型没有声明可切换的用户动作。"; actionsHost.append(empty); return; }
  const groups = new Map<string, YsmAction[]>();
  for (const action of actions) { const list = groups.get(action.group) ?? []; list.push(action); groups.set(action.group, list); }
  for (const [group, entries] of groups) {
    const section = document.createElement("div"); section.className = "action-group";
    const title = document.createElement("h3"); title.textContent = group; section.append(title);
    const list = document.createElement("div"); list.className = "action-list";
    for (const action of entries) {
      const button = document.createElement("button"); button.type = "button"; button.className = "action"; button.textContent = action.label; button.title = `${group} · ${action.clipName}`;
      button.setAttribute("aria-pressed", "false");
      button.addEventListener("click", () => { if (scene.selectAction(action.id)) sync(); });
      list.append(button); actionButtons.push({ id: action.id, button });
    }
    section.append(list); actionsHost.append(section);
  }
}

function buildForms(): void {
  formsHost.replaceChildren(); boundFields = [];
  const groups = scene.getFormGroups();
  const refs = scene.getTextureRefs();
  textureWrap.hidden = refs.length <= 1;
  textureSelect.replaceChildren();
  refs.forEach((ref, index) => { const option = document.createElement("option"); option.value = String(index); option.textContent = ref.split("/").pop() ?? ref; textureSelect.append(option); });
  textureSelect.value = String(scene.getCurrentTextureIndex());
  const fields = groups.flatMap((group) => group.fields);
  lookCount.textContent = fields.length ? `${fields.length} 项可调` : "";
  if (!groups.length) { const empty = document.createElement("p"); empty.className = "empty"; empty.textContent = "该模型未声明额外外观变量。"; formsHost.append(empty); sync(); return; }
  let serial = 0;
  for (const group of groups) {
    const section = document.createElement("section"); section.className = "form-group";
    const heading = document.createElement("h3"); heading.textContent = group.name; section.append(heading);
    for (const field of group.fields) {
      const wrap = document.createElement("div"); wrap.className = "field"; wrap.dataset.field = field.value; serial++;
      if (field.type === "checkbox") {
        const label = document.createElement("label"); label.className = "check-row";
        const input = document.createElement("input"); input.type = "checkbox"; input.id = `f-${serial}`; input.setAttribute("aria-label", field.title);
        input.addEventListener("change", () => { scene.setVariable(field.value, input.checked ? 1 : 0); });
        const text = document.createElement("span"); text.textContent = field.title; label.append(input, text); wrap.append(label);
        if (field.description) { const desc = document.createElement("p"); desc.className = "field-desc"; desc.textContent = field.description; wrap.append(desc); }
        boundFields.push({ field, inputs: [input] });
      } else if (field.type === "range") {
        const head = document.createElement("div"); head.className = "field-head";
        const label = document.createElement("label"); label.className = "field-title"; label.htmlFor = `f-${serial}`; label.textContent = field.title;
        const output = document.createElement("output"); output.className = "field-value"; output.htmlFor = `f-${serial}`;
        const input = document.createElement("input"); input.type = "range"; input.id = `f-${serial}`; input.min = String(field.min); input.max = String(field.max); input.step = String(field.step); input.setAttribute("aria-label", field.title);
        input.addEventListener("input", () => { scene.setVariable(field.value, Number(input.value)); if (output) output.value = numberText(Number(input.value), field.step); });
        head.append(label, output); wrap.append(head, input);
        if (field.description) { const desc = document.createElement("p"); desc.className = "field-desc"; desc.textContent = field.description; wrap.append(desc); }
        boundFields.push({ field, inputs: [input], output });
      } else {
        const fieldset = document.createElement("fieldset"); fieldset.className = "radio-group";
        const legend = document.createElement("legend"); legend.className = "field-title"; legend.textContent = field.title; fieldset.append(legend);
        if (field.description) { const desc = document.createElement("p"); desc.className = "field-desc"; desc.textContent = field.description; fieldset.append(desc); }
        const options = document.createElement("div"); options.className = "radio-options";
        const inputs: HTMLInputElement[] = [];
        field.options?.forEach((option, index) => {
          const label = document.createElement("label"); label.className = "radio-row";
          const input = document.createElement("input"); input.type = "radio"; input.name = `radio-${serial}`; input.id = `f-${serial}-${index}`; input.value = String(index);
          input.addEventListener("click", () => { scene.applyStatement(option.statement); });
          const text = document.createElement("span"); text.textContent = option.label; label.append(input, text); options.append(label); inputs.push(input);
        });
        fieldset.append(options); wrap.append(fieldset); boundFields.push({ field, inputs });
      }
      section.append(wrap);
    }
    formsHost.append(section);
  }
  sync();
}

async function loadModelBytes(bytes: Uint8Array, name: string): Promise<boolean> {
  try {
    phase = "loading"; studio.phase = phase; studio.sourceKind = "encrypted"; studio.input = { name, bytes: bytes.byteLength }; studio.decode = null; studio.project = null; studio.error = null;
    scene.unloadModel(); modelName.textContent = name; modelName.title = name; document.documentElement.dataset.studio = "loading";
    status.hidden = false; status.classList.remove("error"); status.textContent = "正在解密并解析模型…"; sync();
    const lookupStarted = performance.now();
    const cached = await readDecodeCache(bytes, decoder.runtimeVersion);
    const lookupMs = performance.now() - lookupStarted;
    if (disposed) return false;
    let decoded: DecodeResult;
    if (cached) {
      decoded = { files: cached.files, decodeMs: 0, totalMs: performance.now() - lookupStarted, runtimeVersion: decoder.runtimeVersion, parserVersion: decoder.parserVersion };
      studio.cache = { hit: true, lookupMs, stored: true };
    } else {
      decoded = await decoder.decode(bytes);
      if (disposed) return false;
      const stored = await writeDecodeCache(bytes, decoder.runtimeVersion, decoded.files);
      studio.cache = { hit: false, lookupMs, stored };
    }
    if (disposed) return false;
    studio.decode = { decodeMs: decoded.decodeMs, totalMs: decoded.totalMs, files: decoded.files.length };
    status.textContent = "正在构建材质与动画…"; sync();
    const started = performance.now();
    const project = buildPreviewProject(new Map(decoded.files.map((file) => [file.path, file.bytes])));
    studio.project = { actions: project.actions.length, formGroups: project.formGroups.length, fields: project.formGroups.reduce((count, group) => count + group.fields.length, 0), functions: project.functions.length, controllers: project.controllers.length, textures: project.textures.length };
    await scene.loadProject(project, started);
    if (disposed) return false;
    buildActions(project.actions); buildForms();
    if (scene.isReducedMotion() && scene.isPlaying()) scene.pause();
    phase = "ready"; studio.phase = phase; document.documentElement.dataset.studio = "ready"; status.hidden = true; sync();
    return true;
  } catch (error) { fail(error); return false; }
}

async function loadRawFiles(raw: RawProjectFiles, name: string, kind: "raw-zip" | "raw-folder"): Promise<boolean> {
  try {
    phase = "loading"; studio.phase = phase; studio.sourceKind = kind; studio.input = { name, bytes: null }; studio.decode = null; studio.project = null; studio.error = null; studio.cache = { hit: false, lookupMs: 0, stored: false };
    scene.unloadModel(); modelName.textContent = name; modelName.title = name; document.documentElement.dataset.studio = "loading";
    status.hidden = false; status.classList.remove("error"); status.textContent = "正在读取原始工程（不经过加密反推）…"; sync();
    const started = performance.now();
    const project = buildPreviewProject(raw.files, raw.manifestPath);
    studio.project = { actions: project.actions.length, formGroups: project.formGroups.length, fields: project.formGroups.reduce((count, group) => count + group.fields.length, 0), functions: project.functions.length, controllers: project.controllers.length, textures: project.textures.length };
    await scene.loadProject(project, started);
    if (disposed) return false;
    buildActions(project.actions); buildForms();
    if (scene.isReducedMotion() && scene.isPlaying()) scene.pause();
    phase = "ready"; studio.phase = phase; document.documentElement.dataset.studio = "ready"; status.hidden = true; sync();
    return true;
  } catch (error) { fail(error); return false; }
}

async function publishFirstFrameCover(): Promise<void> {
  if (!hostEntryId) return;
  try {
    const [entry] = await pixcall.entries.getByIds([hostEntryId]);
    if (!entry) return;
    const marker = `first-frame-cover:declared-v1:${hostEntryId}`;
    let seen: string | null = null;
    try { seen = await pixcall.storage.get(marker); } catch (error) { studio.thumbnail = { generated: false, error: describeError(error) }; }
    if (seen === entry.contentHash) return;
    // Packs imported before 0.4.1 already carry the host's generic YSM/YSM icon as
    // a thumbnail, so entry.hasThumb is true even though the user never chose a
    // cover. Generate once whenever this plugin has no marker, then leave all later
    // manual replacements untouched.
    const ticket = ++coverTicket;
    // Time 0 is often the closed-eye start of an idle blink (大肥鱼 is closed at
    // t≈0.12 and open by t≈0.33). Let the live auto/blink layers advance before
    // freezing the frame, instead of seeking the main clip back to frame zero.
    await new Promise((resolve) => setTimeout(resolve, 480));
    if (disposed || ticket !== coverTicket) return;
    const dataUrl = scene.captureDeclaredPreviewThumbnail(512) ?? scene.captureThumbnail(scene.getTime(), 512);
    if (!dataUrl) return;
    await pixcall.entries.customizeThumb(dataUrl);
    studio.thumbnail = { generated: true };
    try { await pixcall.storage.set(marker, entry.contentHash ?? entry.id); } catch (error) { studio.thumbnail = { generated: true, error: describeError(error) }; }
  } catch (error) { studio.thumbnail = { generated: false, error: describeError(error) }; }
}

async function resolveSource(): Promise<{ url: string; name: string }> {
  const params = new URLSearchParams(location.search);
  const devSrc = params.get("src");
  if (devSrc) return { url: devSrc, name: params.get("name") ?? decodeURIComponent(devSrc.split(/[/\\]/).pop()?.split("?")[0] ?? "sample.ysm") };
  const context = await pixcall.getContext();
  themeFrom(context?.preferences);
  const url = context?.current?.masterUrl ?? context?.current?.originalUrl;
  if (!url) throw new Error("宿主没有提供当前 .ysm 文件地址，请在 Pixcall 中选中加密模型后打开 YSM Studio。");
  hostEntryId = context?.current?.entry?.id ?? null;
  hostRawZip = (context?.current?.fileName ?? "").toLowerCase().endsWith(".zip");
  return { url, name: context?.current?.fileName ?? "当前 YSM 模型" };
}

play.addEventListener("click", () => scene.togglePlay());
reset.addEventListener("click", () => scene.resetCamera());
speed.addEventListener("change", () => scene.setSpeed(Number(speed.value)));
loop.addEventListener("change", () => scene.setLoop(loop.checked));
showcase.addEventListener("change", () => { if (!scene.setShowcaseMode(showcase.checked)) { showcase.checked = false; sync(); } });
sound.addEventListener("change", () => { scene.setSoundEnabled(sound.checked); sync(); });
progress.addEventListener("pointerdown", () => { scrubWasPlaying = scene.isPlaying(); if (scrubWasPlaying) scene.pause(); });
progress.addEventListener("input", () => { if (scene.isPlaying()) { scrubWasPlaying = true; scene.pause(); } scene.seek(Number(progress.value)); });
progress.addEventListener("change", () => { scene.seek(Number(progress.value)); if (scrubWasPlaying) scene.play(); scrubWasPlaying = false; sync(); });
textureSelect.addEventListener("change", () => { if (scene.selectTexture(Number(textureSelect.value))) sync(); });
panelToggle.addEventListener("click", () => { panel.hidden = !panel.hidden; panelToggle.setAttribute("aria-expanded", String(!panel.hidden)); scene.refreshFraming(); });
openZip.addEventListener("click", () => rawZipInput.click());
openFolder.addEventListener("click", () => rawFolderInput.click());
rawZipInput.addEventListener("change", async () => {
  const file = rawZipInput.files?.[0]; if (!file) return;
  try { await loadRawFiles(await readRawProjectZip(await file.arrayBuffer()), file.name, "raw-zip"); }
  catch (error) { fail(error); }
  rawZipInput.value = "";
});
rawFolderInput.addEventListener("change", async () => {
  const list = rawFolderInput.files; if (!list?.length) return;
  const name = (list[0].webkitRelativePath || list[0].name).split("/")[0];
  try { await loadRawFiles(await readRawProjectFolder(list), name, "raw-folder"); }
  catch (error) { fail(error); }
  rawFolderInput.value = "";
});

function dispose(): void {
  if (disposed) return;
  disposed = true;
  decoder.dispose(); scene.dispose();
}
window.addEventListener("beforeunload", dispose);
window.addEventListener("pagehide", dispose);
(window as unknown as Record<string, unknown>).__ysmStudio = { diagnostics: studio, scene, decoder, loadBytes: loadModelBytes, loadRawZip: async (bytes: Uint8Array, name: string) => loadRawFiles(await readRawProjectZip(bytes), name, "raw-zip"), dispose, setTheme: themeFrom };

async function boot(): Promise<void> {
  themeFrom();
  try {
    const off = pixcall.preferences.onDidChange(({ key, value }) => { if (key === "colorMode") themeFrom({ colorMode: String(value) }); });
    window.addEventListener("beforeunload", off);
  } catch { /* standalone dev preview has no host preference stream */ }
  try {
    const source = await resolveSource();
    studio.input = { name: source.name, bytes: null };
    modelName.textContent = source.name; modelName.title = source.name;
    phase = "loading"; studio.phase = phase; document.documentElement.dataset.studio = "loading";
    status.hidden = false; status.classList.remove("error"); status.textContent = "正在读取模型文件…"; sync();
    const response = await fetch(source.url);
    if (!response.ok) throw new Error(`模型文件请求失败：HTTP ${response.status}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    const loaded = hostRawZip ? await loadRawFiles(await readRawProjectZip(bytes), source.name, "raw-zip") : await loadModelBytes(bytes, source.name);
    if (loaded && hostEntryId) void publishFirstFrameCover();
  } catch (error) { fail(error); }
}
void boot();
