// Isolated parity baseline: raw YSM project -> vendored upstream object + upstream YsmAnimPlayer.
// Deliberately does NOT use G3Scene/YsmCompositePlayer. Dev-only reference until parity is proven.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { buildYsmObject } from "@/preview-3d/model/ysm-object.ts";
import { createYsmAnimPlayer, type YsmAnimPlayer } from "@/preview-3d/model/ysm-animation-player.ts";
import { parseBedrockAnimationJSON, type AnimationClip } from "@/utils/animation/animation.ts";
import { evaluateClip } from "@/utils/animation/animation-evaluator.ts";
import { parseAnimationControllerJSON, type AnimationController } from "@/utils/animation/animation-controller.ts";
import { loadTextures, releaseTextureUrls } from "@/preview-3d/texture/texture-loader.ts";
import { buildPreviewProject, type PreviewProject } from "../core/preview-project.ts";
import { readRawProjectFolder, readRawProjectZip } from "../core/raw-project.ts";

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>("view");
const status = $<HTMLDivElement>("status");
const pick = $<HTMLSelectElement>("clip");
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "high-performance" });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setClearColor(0x191a1c, 1);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 1000);
const controls = new OrbitControls(camera, canvas);
scene.add(new THREE.HemisphereLight(0xffffff, 0x333344, 2.5));
const b = { phase: "idle", name: "", files: 0, clips: 0, controllers: 0, labels: [] as string[], error: null as string | null, frames: 0 };
let object: ReturnType<typeof buildYsmObject> | null = null;
let player: YsmAnimPlayer | null = null;
let baselineClips: AnimationClip[] = [];
let visibleBones = new Map<string, THREE.Object3D>();
let urls: string[] = [];
let raf = 0, last = 0;

function frame(now: number): void {
  raf = 0;
  if (!player || !object) return;
  player.apply(Math.min((now - last) / 1000, 0.1)); last = now; b.frames++;
  // Bottom-layer player only controls channels present in the selected clip. Apply the
  // model's own scale=0 visibility (and parent inheritance) as the mesh host must do.
  const clip = baselineClips[player.currentIndex()];
  const transforms = clip ? evaluateClip(clip, player.getTime()) : new Map();
  for (const [name, node] of visibleBones) {
    const scale = transforms.get(name)?.scale;
    let visible = !(scale && Math.abs(scale[0]) < 1e-7 && Math.abs(scale[1]) < 1e-7 && Math.abs(scale[2]) < 1e-7);
    for (let parent = node.parent; visible && parent && parent !== object.rootGroup; parent = parent.parent) visible = parent.visible;
    node.visible = visible;
  }
  renderer.render(scene, camera);
  raf = requestAnimationFrame(frame);
}
function resize(): void {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h) return;
  renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
}
new ResizeObserver(resize).observe(canvas);

function disposeObject(): void {
  cancelAnimationFrame(raf); raf = 0; player?.dispose(); player = null;
  if (object) { object.removeFromScene(scene); object = null; }
  releaseTextureUrls(urls); urls = [];
}
function fit(): void {
  if (!object) return;
  object.rootGroup.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(object.rootGroup);
  const center = box.getCenter(new THREE.Vector3()), size = box.getSize(new THREE.Vector3());
  const d = Math.max(size.x, size.y, size.z) * 1.47 + 2;
  camera.position.set(center.x, center.y + size.y * 0.04, center.z - d);
  camera.near = Math.max(Math.max(size.x, size.y, size.z) * 0.02, 0.1); camera.far = d + Math.max(size.x, size.y, size.z) * 4;
  camera.updateProjectionMatrix(); controls.target.copy(center); controls.update();
}
async function loadProject(project: PreviewProject, name: string): Promise<boolean> {
  try {
    b.phase = "loading"; b.name = name; b.error = null; disposeObject();
    status.textContent = "加载贴图与上游预览…";
    urls = project.textures.map((tex) => URL.createObjectURL(new Blob([tex.bytes.slice()], { type: tex.mime })));
    const textures = await loadTextures(urls);
    object = buildYsmObject(project.models[0].spec, textures, 0);
    scene.add(object.rootGroup);
    const clips: AnimationClip[] = [], controllers: AnimationController[] = [];
    for (const file of project.animations) clips.push(...parseBedrockAnimationJSON(file.text).clips);
    for (const file of project.controllers) controllers.push(...parseAnimationControllerJSON(file.text).controllers);
    b.clips = clips.length; b.controllers = controllers.length; b.labels = clips.map((c) => c.name); b.files = project.animations.length + project.controllers.length + project.models.length + project.textures.length;
    pick.replaceChildren(...b.labels.map((label, i) => new Option(label, String(i))));
    if (clips.length) {
      const boneByName = new Map<string, THREE.Object3D>();
      for (const bone of project.models[0].spec.models?.flatMap((m) => m.bones ?? []) ?? []) {
        const group = object.boneGroupMap.get(bone.id); if (group) boneByName.set(bone.name, group);
      }
      player = createYsmAnimPlayer(boneByName, clips, b.labels);
      baselineClips = clips; visibleBones = boneByName;
      if (controllers.length) player.setController(controllers[0]);
      if (!player.isPlaying()) player.toggle();
      last = performance.now(); raf = requestAnimationFrame(frame);
    }
    fit(); resize(); renderer.render(scene, camera);
    b.phase = "ready"; status.textContent = `${name} · ${clips.length} clips · ${controllers.length} controller`; return true;
  } catch (error) { b.phase = "error"; b.error = error instanceof Error ? error.message : String(error); status.textContent = b.error; return false; }
}
pick.addEventListener("change", () => player?.selectClip(Number(pick.value)));
$("open-zip").addEventListener("click", () => $("raw-zip").click());
$("open-folder").addEventListener("click", () => $("raw-folder").click());
$("raw-zip").addEventListener("change", async () => { const file = ($("raw-zip") as HTMLInputElement).files?.[0]; if (!file) return; try { const raw = await readRawProjectZip(await file.arrayBuffer()); await loadProject(buildPreviewProject(raw.files, raw.manifestPath), file.name); } catch (e) { b.phase = "error"; b.error = String(e); status.textContent = b.error; } });
$("raw-folder").addEventListener("change", async () => { const files = ($("raw-folder") as HTMLInputElement).files; if (!files?.length) return; try { const raw = await readRawProjectFolder(files); await loadProject(buildPreviewProject(raw.files, raw.manifestPath), raw.manifestPath); } catch (e) { b.phase = "error"; b.error = String(e); status.textContent = b.error; } });
(window as unknown as Record<string, unknown>).__ysmBaseline = { diagnostics: b, loadRawZip: async (bytes: Uint8Array, name: string) => { const raw = await readRawProjectZip(bytes); return loadProject(buildPreviewProject(raw.files, raw.manifestPath), name); }, renderer, scene, camera };
status.textContent = "请选择原始工程 ZIP 或文件夹（上游基线，不经过 G3Scene）";
