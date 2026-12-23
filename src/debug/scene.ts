import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { buildYsmObject, type YsmObjectHandle } from "@/preview-3d/model/ysm-object.ts";
import { loadTextures, releaseTextureUrls } from "@/preview-3d/texture/texture-loader.ts";
import { type AnimationClip, parseBedrockAnimationJSON } from "@/utils/animation/animation.ts";
import { createYsmAnimPlayer, type YsmAnimPlayer } from "@/preview-3d/model/ysm-animation-player.ts";
import { fetchRawMikuProject, type PreviewProject } from "../core/preview-project.ts";

export interface ClipEntry {
  label: string;
  clip: AnimationClip;
}

export interface G1Diagnostics {
  upstreamCommit: string;
  geometry: { bones: number; cubes: number; rotatedBones: number };
  specBones: number;
  sceneBones: number;
  meshes: number;
  triangles: number;
  textures: Array<{ width: number; height: number; filter: string }>;
  clips: string[];
  selected: string;
  rafFrames: number;
  renderCount: number;
  loadMs: number;
  errors: string[];
}

export class G1Scene {
  readonly diagnostics: G1Diagnostics = {
    upstreamCommit: "d74f850ff3f1ca30af20195ecb77a5f7785f770e",
    geometry: { bones: 0, cubes: 0, rotatedBones: 0 },
    specBones: 0, sceneBones: 0, meshes: 0, triangles: 0, textures: [], clips: [],
    selected: "", rafFrames: 0, renderCount: 0, loadMs: 0, errors: [],
  };
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(36, 1, 0.05, 2000);
  private readonly controls: OrbitControls;
  private readonly reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
  private object: YsmObjectHandle | null = null;
  private textureUrls: string[] = [];
  private player: YsmAnimPlayer | null = null;
  private clips: ClipEntry[] = [];
  private visible = true;
  private raf = 0;
  private last = 0;
  private started = 0;
  private current = -1;
  private onState: () => void = () => {};

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.setClearColor(0x1c1c1c, 1);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = false;
    this.controls.addEventListener("change", () => this.requestFrame());
    this.scene.add(new THREE.AmbientLight(0xffffff, 1.7));
    const key = new THREE.DirectionalLight(0xffffff, 2.1);
    key.position.set(-40, 80, -90);
    const fill = new THREE.DirectionalLight(0xdde6ff, 0.8);
    fill.position.set(55, 30, 30);
    this.scene.add(key, fill);
    new ResizeObserver(() => this.resize()).observe(canvas);
    new IntersectionObserver(([entry]) => {
      this.visible = entry.isIntersecting && !document.hidden;
      if (this.visible) this.requestFrame();
    }).observe(canvas);
    document.addEventListener("visibilitychange", () => {
      this.visible = !document.hidden;
      if (this.visible) this.requestFrame();
    });
    window.addEventListener("beforeunload", () => this.dispose());
  }

  async load(): Promise<void> {
    const t0 = performance.now();
    const project = await fetchRawMikuProject();
    await this.loadProject(project, t0);
  }

  /** Shared G1/G2 rendering path; project preparation happens outside this Three.js scene. */
  async loadProject(project: PreviewProject, startedAt = performance.now()): Promise<void> {
    this.unloadModel();
    try {
      const model = project.models[0];
      if (!model) throw new Error("项目没有可渲染模型");
      this.diagnostics.errors = [];
      this.diagnostics.geometry = { bones: model.bones, cubes: model.cubes, rotatedBones: model.rotatedBones };
      const urls = project.textures.map((texture) => URL.createObjectURL(new Blob([texture.bytes.slice()], { type: texture.mime })));
      this.textureUrls = urls;
      const tex = await loadTextures(urls);
      if (tex.some((texture) => texture === null)) throw new Error("模型贴图加载失败");
      this.object = buildYsmObject(model.spec, tex, 0);
      this.scene.add(this.object.rootGroup);
      this.diagnostics.specBones = model.specBones;
      this.diagnostics.textures = tex.flatMap((texture) => {
        const img = texture?.image as HTMLImageElement | undefined;
        return texture && img ? [{ width: img.naturalWidth, height: img.naturalHeight, filter: "NearestFilter" }] : [];
      });
      for (const animation of project.animations) {
        const result = parseBedrockAnimationJSON(animation.text);
        this.diagnostics.errors.push(...result.errors.map((error) => `${animation.ref}: ${error}`));
        const base = animation.ref.split("/").pop()!.replace(".animation.json", "");
        this.clips.push(...result.clips.map((clip) => ({ label: `${base} / ${clip.name}`, clip })));
      }
      if (!this.clips.length) throw new Error("no animation clips parsed");
      const boneByName = new Map<string, THREE.Object3D>();
      for (const bone of (model.spec.models ?? []).flatMap((entry) => entry.bones ?? [])) {
        const group = this.object.boneGroupMap.get(bone.id);
        if (group) boneByName.set(bone.name, group);
      }
      this.diagnostics.sceneBones = boneByName.size;
      this.player = createYsmAnimPlayer(boneByName, this.clips.map((clip) => clip.clip), this.clips.map((clip) => clip.label));
      const idle = this.clips.findIndex((clip) => clip.clip.name === "idle");
      this.select(idle >= 0 ? idle : 0);
      this.rootTraverse();
      this.renderOnce();
      this.resize();
      this.diagnostics.loadMs = performance.now() - startedAt;
      console.info(`[G1/G2] ready in ${this.diagnostics.loadMs.toFixed(1)} ms`);
    } catch (error) {
      this.unloadModel();
      throw error;
    }
  }

  setStateListener(fn: () => void): void { this.onState = fn; }
  getClips(): ReadonlyArray<ClipEntry> { return this.clips; }
  getCurrentIndex(): number { return this.current; }
  getTime(): number { return this.player?.getTime() ?? 0; }
  getDuration(): number { return this.player?.getDuration() ?? 0; }
  isPlaying(): boolean { return this.player?.isPlaying() ?? false; }
  isReducedMotion(): boolean { return this.reducedMotion; }

  select(index: number): void {
    if (!this.player || index < 0 || index >= this.clips.length) return;
    this.player.selectClip(index);
    this.current = index;
    this.diagnostics.selected = this.clips[index].label;
    this.controls.enabled = true;
    this.resetCamera();
    this.startPlayback();
    this.onState();
  }

  toggle(): void {
    if (!this.player) return;
    this.player.toggle();
    if (this.player.isPlaying()) this.startPlayback();
    else this.requestFrame();
    this.onState();
  }

  seek(time: number): void {
    if (!this.player || this.current < 0) return;
    const wasPlaying = this.player.isPlaying();
    const clip = this.clips[this.current].clip;
    const target = Math.max(0, Math.min(time, clip.length || time));
    this.player.selectClip(this.current);
    // selectClip restarts at 0 with the blend weight reset. Advancing by one
    // full loop plus target keeps the requested phase while settling the blend,
    // so a paused scrub (including t=0) redraws the actual sampled pose.
    const advance = clip.loop && clip.length > 0 ? clip.length + target : target;
    this.player.apply(advance);
    if (!wasPlaying && this.player.isPlaying()) this.player.toggle();
    this.renderOnce();
    this.onState();
  }

  resetCamera(): void {
    if (!this.object) return;
    this.object.rootGroup.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(this.object.rootGroup);
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z) || 1;
    const dist = maxDim * 1.5 + 2;
    this.camera.position.set(center.x, center.y, center.z - dist);
    this.camera.near = 0.05;
    this.camera.far = maxDim * 50;
    this.camera.updateProjectionMatrix();
    this.controls.target.copy(center);
    this.controls.minDistance = maxDim * 0.1;
    this.controls.maxDistance = maxDim * 12;
    this.controls.update();
    this.requestFrame();
  }

  private rootTraverse(): void {
    this.object?.rootGroup.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) {
        const g = (o as THREE.Mesh).geometry;
        this.diagnostics.meshes++;
        this.diagnostics.triangles += g.index ? g.index.count / 3 : g.attributes.position.count / 3;
      }
    });
    this.diagnostics.clips = this.clips.map((c) => c.label);
  }

  private startPlayback(): void {
    if (!this.player?.isPlaying()) return;
    this.last = performance.now();
    if (!this.started) this.started = this.last;
    if (!this.raf && this.visible) this.raf = requestAnimationFrame(this.tick);
  }

  private tick = (now: number): void => {
    this.raf = 0;
    this.diagnostics.rafFrames++;
    if (!this.visible || !this.player) { this.onState(); return; }
    this.player.apply(Math.min((now - this.last) / 1000, 0.1));
    this.last = now;
    this.renderOnce();
    this.onState();
    if (this.player.isPlaying()) this.raf = requestAnimationFrame(this.tick);
  };

  private requestFrame(): void {
    if (this.raf || !this.visible || !this.object) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      if (!this.visible) return;
      this.diagnostics.rafFrames++;
      this.renderOnce();
      if (this.player?.isPlaying()) this.startPlayback();
    });
  }

  private renderOnce(): void {
    this.renderer.render(this.scene, this.camera);
    this.diagnostics.renderCount++;
  }

  private resize(): void {
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.requestFrame();
  }

  /** Removes the current model and returns textures/player references before another load or close. */
  unloadModel(): void {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.player?.dispose();
    this.player = null;
    if (this.object) { this.object.removeFromScene(this.scene); this.object = null; }
    releaseTextureUrls(this.textureUrls);
    for (const url of this.textureUrls) URL.revokeObjectURL(url);
    this.textureUrls = [];
    this.clips = [];
    this.current = -1;
    this.diagnostics.geometry = { bones: 0, cubes: 0, rotatedBones: 0 };
    this.diagnostics.specBones = this.diagnostics.sceneBones = this.diagnostics.meshes = this.diagnostics.triangles = 0;
    this.diagnostics.textures = [];
    this.diagnostics.clips = [];
    this.diagnostics.selected = "";
    this.diagnostics.errors = [];
    this.onState();
  }

  dispose(): void {
    this.unloadModel();
    this.controls.dispose();
    this.renderer.dispose();
  }
}
