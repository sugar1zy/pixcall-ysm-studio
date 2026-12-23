import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { buildYsmObject, type YsmObjectHandle } from "@/preview-3d/model/ysm-object.ts";
import { loadTextures, releaseTextureUrls } from "@/preview-3d/texture/texture-loader.ts";
import type { PreviewProject } from "../core/preview-project.ts";
import { YsmCompositePlayer } from "../core/ysm-composite-player.ts";
import { YsmAudioManager } from "../core/ysm-audio-player.ts";
import type { YsmAction, YsmFormGroup } from "../core/ysm-metadata.ts";

export interface G3Diagnostics {
  geometry: { bones: number; cubes: number; rotatedBones: number };
  specBones: number; sceneBones: number; meshes: number; triangles: number;
  textures: Array<{ width: number; height: number; filter: string }>;
  textureRef: string; loadMs: number; rafFrames: number; renderCount: number;
  selectedAction: string; selectedActionLabel: string; speed: number; loop: boolean;
  hiddenBones: string[]; controllerStates: Array<{ name: string; state: string; clip: string }>;
  audioTracks: number; soundTriggers: number;
  warnings: string[]; errors: string[];
}

export class G3Scene {
  readonly diagnostics: G3Diagnostics = {
    geometry: { bones: 0, cubes: 0, rotatedBones: 0 }, specBones: 0, sceneBones: 0, meshes: 0, triangles: 0,
    textures: [], textureRef: "", loadMs: 0, rafFrames: 0, renderCount: 0, selectedAction: "", selectedActionLabel: "",
    speed: 1, loop: true, hiddenBones: [], controllerStates: [], audioTracks: 0, soundTriggers: 0, warnings: [], errors: [],
  };
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(36, 1, 0.05, 2000);
  private readonly controls: OrbitControls;
  private readonly resizeObserver: ResizeObserver;
  private readonly intersectionObserver: IntersectionObserver;
  private readonly reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
  private project: PreviewProject | null = null;
  private object: YsmObjectHandle | null = null;
  private textures: Array<THREE.Texture | null> = [];
  private textureUrls: string[] = [];
  private player: YsmCompositePlayer | null = null;
  private audio: YsmAudioManager | null = null;
  private showcase = false;
  private showcaseSaved: null | { action: YsmAction | null; time: number; playing: boolean; speed: number; loop: boolean; vars: Array<readonly [string, number]> } = null;
  private bones = new Map<string, THREE.Object3D>();
  private intersecting = true;
  private visible = true;
  private raf = 0;
  private last = 0;
  private onState: () => void = () => {};

  constructor(private readonly canvas: HTMLCanvasElement) {
    // Pixel-art YSM atlases use hard alpha masks. With MSAA, alpha-tested cutout edges
    // resolve per-sample coverage against the dark clear color as dotted white/black
    // seams; disabling MSAA produced clean cube boundaries in the same-frame A/B.
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.setClearColor(0x191a1c, 1);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = false;
    this.controls.minPolarAngle = 0.2;
    this.controls.maxPolarAngle = Math.PI - 0.2;
    this.controls.addEventListener("change", () => this.requestFrame());
    canvas.addEventListener("pointerdown", () => this.audio?.unlock(), { passive: true });
    this.scene.add(new THREE.AmbientLight(0xffffff, 1.75));
    const key = new THREE.DirectionalLight(0xffffff, 2.0);
    key.position.set(-40, 80, -90);
    const fill = new THREE.DirectionalLight(0xdde6ff, 0.75);
    fill.position.set(55, 30, 30);
    this.scene.add(key, fill);
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(canvas);
    this.intersectionObserver = new IntersectionObserver(([entry]) => {
      this.intersecting = entry.isIntersecting;
      this.visible = this.intersecting && !document.hidden;
      this.onVisibility();
    }, { threshold: 0.01 });
    this.intersectionObserver.observe(canvas);
    document.addEventListener("visibilitychange", this.onVisibility);
    window.addEventListener("beforeunload", () => this.dispose());
  }

  setStateListener(listener: () => void): void { this.onState = listener; }
  getActions(): ReadonlyArray<YsmAction> { return this.project?.actions ?? []; }
  getFormGroups(): ReadonlyArray<YsmFormGroup> { return this.project?.formGroups ?? []; }
  getTextureRefs(): string[] { return this.project?.textures.map((texture) => texture.ref) ?? []; }
  getCurrentTextureIndex(): number {
    const ref = this.diagnostics.textureRef;
    return Math.max(0, (this.project?.textures ?? []).findIndex((texture) => texture.ref === ref));
  }
  isPlaying(): boolean { return this.player?.isPlaying() ?? false; }
  isReducedMotion(): boolean { return this.reducedMotion; }
  getTime(): number { return this.player?.getTime() ?? 0; }
  getDuration(): number { return this.player?.getDuration() ?? 0; }
  getSpeed(): number { return this.player?.getSpeed() ?? 1; }
  getLoop(): boolean { return this.player?.getLoop() ?? true; }
  getCurrentAction(): YsmAction | null { return this.player?.currentAction ?? null; }
  getVariable(name: string): number { return this.player?.getVariable(name) ?? 0; }
  getBoneVisibility(name: string): boolean | null { return this.player?.getBoneVisibility(name) ?? null; }
  hasDeclaredPreview(): boolean {
    const name = this.project?.properties.preview_animation;
    return typeof name === "string" && !!name && !!this.player?.hasClip(name);
  }
  isShowcaseMode(): boolean { return this.showcase; }
  hasAudio(): boolean { return (this.audio?.trackCount ?? 0) > 0; }
  isSoundEnabled(): boolean { return this.audio?.isEnabled ?? false; }
  setSoundEnabled(enabled: boolean): void {
    this.audio?.setEnabled(enabled);
    if (enabled) this.audio?.unlock();
    this.syncRuntimeDiagnostics();
    this.onState();
  }
  getAudioDebug(): ReturnType<YsmAudioManager["debug"]> | null { return this.audio?.debug() ?? null; }

  async loadProject(project: PreviewProject, startedAt = performance.now()): Promise<void> {
    this.unloadModel();
    try {
      this.project = project;
      this.audio?.dispose();
      this.audio = new YsmAudioManager(project.audio ?? []);
      const urls = project.textures.map((texture) => URL.createObjectURL(new Blob([texture.bytes.slice()], { type: texture.mime })));
      this.textureUrls = urls;
      this.textures = await loadTextures(urls);
      if (this.textures.some((texture) => texture === null)) throw new Error("模型贴图加载失败");
      this.buildObjectAndPlayer(0);
      this.diagnostics.loadMs = performance.now() - startedAt;
      this.last = performance.now();
      this.startPlayback();
      this.resetCamera();
      this.renderOnce();
      this.onState();
    } catch (error) {
      this.unloadModel();
      throw error;
    }
  }

  private buildObjectAndPlayer(textureIndex: number): void {
    const project = this.project!;
    const model = project.models[0];
    const texture = this.textures[textureIndex];
    if (!texture) throw new Error(`贴图变体索引越界：${textureIndex}`);
    this.object = buildYsmObject(model.spec, this.textures, textureIndex);
    this.scene.add(this.object.rootGroup);
    const bones = new Map<string, THREE.Object3D>();
    for (const bone of (model.spec.models ?? []).flatMap((entry) => entry.bones ?? [])) {
      const group = this.object.boneGroupMap.get(bone.id);
      if (group) bones.set(bone.name, group);
    }
    this.bones = bones;
    const configVariables = project.formGroups.flatMap((group) => group.fields.map((field) => field.value));
    const configDefaults: Record<string, number> = {};
    for (const field of project.formGroups.flatMap((group) => group.fields)) {
      if (field.type !== "range") { configDefaults[field.value] = 0; continue; }
      const min = field.min ?? 0, max = field.max ?? 1;
      configDefaults[field.value] = min <= 0 && max >= 0 ? 0 : THREE.MathUtils.clamp(1, min, max);
    }
    const boneParents = new Map<string, string>();
    for (const [child, parent] of Object.entries(model.parents ?? {})) boneParents.set(child, parent);
    for (const modelGroup of model.spec.models ?? []) {
      const names = new Map((modelGroup.bones ?? []).map((bone) => [bone.id, bone.name]));
      const sourceNames = new Set((modelGroup.bones ?? []).map((bone) => bone.name));
      for (const bone of modelGroup.bones ?? []) {
        const parent = bone.parentId ? (names.get(bone.parentId) ?? (sourceNames.has(bone.parentId) ? bone.parentId : undefined)) : undefined;
        if (parent && !boneParents.has(bone.name)) boneParents.set(bone.name, parent);
      }
    }
    this.player = new YsmCompositePlayer(bones, {
      animations: project.animations, controllers: project.controllers, functions: project.functions,
      actions: project.actions, configVariables, configDefaults, boneParents,
      onSound: (event) => this.audio?.trigger(event),
      onSoundReset: () => this.audio?.stopAll(),
    });
    this.diagnostics.geometry = { bones: model.bones, cubes: model.cubes, rotatedBones: model.rotatedBones };
    this.diagnostics.specBones = model.specBones;
    this.diagnostics.sceneBones = bones.size;
    this.diagnostics.textureRef = project.textures[textureIndex].ref;
    const img = texture.image as HTMLImageElement | undefined;
    this.diagnostics.textures = img ? [{ width: img.naturalWidth, height: img.naturalHeight, filter: "NearestFilter" }] : [];
    let meshes = 0, triangles = 0;
    this.object.rootGroup.traverse((node) => {
      if (!(node as THREE.Mesh).isMesh) return;
      meshes++;
      const geometry = (node as THREE.Mesh).geometry;
      triangles += geometry.index ? geometry.index.count / 3 : geometry.attributes.position.count / 3;
    });
    this.diagnostics.meshes = meshes;
    this.diagnostics.triangles = triangles;
    this.diagnostics.errors = [...this.player.diagnostics.errors];
    const warnings = [...this.player.diagnostics.missingControllerAnimations];
    if (this.player.diagnostics.errors.length) warnings.push(`${this.player.diagnostics.errors.length} 条动画/Molang 编译诊断`);
    this.diagnostics.warnings = warnings;
    this.syncRuntimeDiagnostics();
  }



  selectAction(id: string): boolean {
    if (this.showcase) this.restoreShowcaseState();
    if (!this.player || !this.player.setAction(id)) return false;
    this.audio?.setPaused(false);
    this.last = performance.now();
    this.startPlayback();
    this.syncRuntimeDiagnostics();
    this.onState();
    return true;
  }

  togglePlay(): void {
    if (!this.player) return;
    this.player.toggle();
    this.audio?.setPaused(!this.player.isPlaying() || !this.visible);
    if (this.player.isPlaying()) { this.last = performance.now(); this.startPlayback(); }
    this.onState();
  }

  pause(): void { this.player?.pause(); this.audio?.setPaused(true); this.onState(); }
  play(): void { if (!this.player) return; this.player.play(); this.audio?.setPaused(!this.visible); this.last = performance.now(); this.startPlayback(); this.onState(); }

  seek(time: number): void {
    if (!this.player) return;
    this.audio?.stopAll();
    this.player.seek(time);
    this.renderOnce();
    this.onState();
  }

  setSpeed(value: number): void {
    this.player?.setSpeed(value);
    this.syncRuntimeDiagnostics();
    this.onState();
  }

  setLoop(value: boolean): void {
    this.player?.setLoop(value);
    this.syncRuntimeDiagnostics();
    this.onState();
  }

  setVariable(name: string, value: number): void {
    if (!this.player) return;
    this.player.setVariable(name, value);
    this.player.refresh();
    this.renderOnce();
    this.syncRuntimeDiagnostics();
    this.onState();
  }

  applyStatement(statement: string): boolean {
    if (!this.player || !this.player.applyStatement(statement)) return false;
    this.player.refresh();
    this.renderOnce();
    this.syncRuntimeDiagnostics();
    this.onState();
    return true;
  }

  /** Rebuilds the material/texture binding while preserving action, time, playback and form variables. */
  selectTexture(index: number): boolean {
    if (this.showcase) this.restoreShowcaseState();
    const project = this.project, player = this.player;
    if (!project || !player || index < 0 || index >= project.textures.length || index === this.getCurrentTextureIndex()) return false;
    const saved = {
      action: player.currentAction?.id ?? "", time: player.getTime(), playing: player.isPlaying(),
      speed: player.getSpeed(), loop: player.getLoop(),
      variables: project.formGroups.flatMap((group) => group.fields.map((field) => [field.value, player.getVariable(field.value)] as const)),
    };
    this.releaseObjectAndPlayer();
    this.buildObjectAndPlayer(index);
    const next = this.player!;
    this.audio?.setPaused(!saved.playing);
    for (const [name, value] of saved.variables) next.setVariable(name, value);
    if (saved.action) next.setAction(saved.action);
    next.setSpeed(saved.speed);
    next.setLoop(saved.loop);
    next.seek(saved.time);
    if (saved.playing) next.play(); else next.pause();
    this.audio?.setPaused(!next.isPlaying() || !this.visible);
    next.refresh();
    this.syncRuntimeDiagnostics();
    this.renderOnce();
    if (next.isPlaying()) { this.last = performance.now(); this.startPlayback(); }
    this.onState();
    return true;
  }

  toggle(): void { this.togglePlay(); }

  /** Independent preview/showcase mode: play the model's declared preview clip,
   * which may expose the built-in showcase frame that normal idle layers hide. */
  setShowcaseMode(enabled: boolean): boolean {
    const player = this.player;
    if (!player) return false;
    if (enabled === this.showcase) return true;
    if (enabled) {
      const name = this.project?.properties.preview_animation;
      if (typeof name !== "string" || !name || !player.hasClip(name)) return false;
      const names = this.project!.formGroups.flatMap((group) => group.fields.map((field) => field.value));
      this.showcaseSaved = {
        action: player.currentAction, time: player.getTime(), playing: player.isPlaying(), speed: player.getSpeed(), loop: player.getLoop(),
        vars: names.map((key) => [key, player.getVariable(key)] as const),
      };
      const preview: YsmAction = { id: `showcase:${name}`, label: name, group: "预览展示", clipName: name, kind: "extra" };
      if (!player.selectAction(preview)) { this.showcaseSaved = null; return false; }
      this.showcase = true;
      player.setLoop(true); player.play(); this.last = performance.now(); this.startPlayback();
      this.audio?.setPaused(false);
    } else {
      this.restoreShowcaseState();
    }
    this.syncRuntimeDiagnostics(); this.renderOnce(); this.onState();
    return true;
  }

  private restoreShowcaseState(): void {
    const player = this.player, saved = this.showcaseSaved;
    this.showcase = false; this.showcaseSaved = null;
    if (!player || !saved) return;
    if (saved.action) player.setAction(saved.action.id);
    for (const [key, value] of saved.vars) player.setVariable(key, value);
    player.setSpeed(saved.speed); player.setLoop(saved.loop); player.seek(Math.min(saved.time, player.getDuration()));
    if (saved.playing) { player.play(); this.last = performance.now(); this.startPlayback(); } else player.pause();
    this.audio?.setPaused(!saved.playing || !this.visible);
    this.syncRuntimeDiagnostics();
  }

  /** Render a clean square cover from the model viewport only (no DOM controls). */
  captureThumbnail(time = 0, size = 512): string | null {
    const player = this.player;
    if (!player) return null;
    const wasPlaying = player.isPlaying();
    player.pause();
    player.seek(time);
    this.renderOnce();
    const source = this.renderer.domElement;
    const crop = Math.min(source.width, source.height);
    const out = document.createElement("canvas");
    out.width = out.height = size;
    const context = out.getContext("2d");
    if (!context || !crop) return null;
    context.fillStyle = "#191a1c";
    context.fillRect(0, 0, size, size);
    context.imageSmoothingEnabled = false;
    context.drawImage(source, (source.width - crop) / 2, (source.height - crop) / 2, crop, crop, 0, 0, size, size);
    if (wasPlaying) this.play();
    return out.toDataURL("image/png");
  }

  /** Use the model-declared preview pose as its cover, then restore live playback state. */
  captureDeclaredPreviewThumbnail(size = 512): string | null {
    const player = this.player;
    const name = this.project?.properties.preview_animation;
    if (!player || typeof name !== "string" || !name || !player.hasClip(name)) return null;
    const savedAction = player.currentAction;
    const saved = { time: player.getTime(), playing: player.isPlaying(), speed: player.getSpeed(), loop: player.getLoop() };
    this.audio?.setPaused(true);
    const names = this.project!.formGroups.flatMap((group) => group.fields.map((field) => field.value));
    const vars = names.map((key) => [key, player.getVariable(key)] as const);
    const preview: YsmAction = { id: `cover-preview:${name}`, label: name, group: "封面预览", clipName: name, kind: "extra" };
    if (!player.selectAction(preview)) return null;
    player.pause();
    const url = this.captureThumbnail(0.2, size);
    if (savedAction) player.setAction(savedAction.id);
    for (const [key, value] of vars) player.setVariable(key, value);
    player.setSpeed(saved.speed); player.setLoop(saved.loop);
    player.seek(Math.min(saved.time, player.getDuration()));
    if (saved.playing) { player.play(); this.last = performance.now(); this.startPlayback(); } else player.pause();
    this.audio?.setPaused(!saved.playing || !this.visible);
    this.syncRuntimeDiagnostics(); this.renderOnce(); this.onState();
    return url;
  }

  resetCamera(): void {
    if (!this.object) return;
    this.object.rootGroup.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(this.object.rootGroup);
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z) || 1;
    const distance = maxDim * 1.47 + 2;
    this.camera.position.set(center.x, center.y + size.y * 0.04, center.z - distance);
    // Keep depth precision concentrated around the model. A fixed 0.05 near plane
    // with a ~50x model-size far plane makes thin YSM layers z-fight while animating.
    this.camera.near = Math.max(maxDim * 0.02, 0.1);
    this.camera.far = Math.max(distance + maxDim * 4, maxDim * 10);
    this.camera.updateProjectionMatrix();
    this.applyPanelFraming();
    this.controls.target.copy(center);
    this.controls.minDistance = maxDim * 0.12;
    this.controls.maxDistance = maxDim * 12;
    this.controls.update();
    this.renderOnce();
  }

  getDebugSnapshot(): Record<string, unknown> {
    const player = this.player;
    if (!player) return { player: null };
    const vars: Record<string, number> = {};
    for (const [key, value] of Object.entries(player.getVariables())) {
      if (key.startsWith("variable.roaming.") || ["variable.jm", "variable.jc", "variable.ey", "variable.jl", "variable.jr"].includes(key)) vars[key] = value;
    }
    return {
      action: player.currentAction, time: player.getTime(), duration: player.getDuration(), playing: player.isPlaying(),
      speed: player.getSpeed(), loop: player.getLoop(), hiddenBones: player.getHiddenBones(), variables: vars,
      controllers: player.getActiveControllers(), bones: { Mouth1: player.getBoneVisibility("Mouth1"), Mouth2: player.getBoneVisibility("Mouth2") },
    };
  }

  private syncRuntimeDiagnostics(): void {
    const player = this.player;
    if (!player) return;
    this.diagnostics.selectedAction = player.currentAction?.id ?? "";
    this.diagnostics.selectedActionLabel = player.currentAction?.label ?? "";
    this.diagnostics.speed = player.getSpeed();
    this.diagnostics.loop = player.getLoop();
    this.diagnostics.hiddenBones = player.getHiddenBones();
    this.diagnostics.controllerStates = player.getActiveControllers();
    const audio = this.audio?.debug();
    this.diagnostics.audioTracks = audio?.trackCount ?? 0;
    this.diagnostics.soundTriggers = audio?.history.length ?? 0;
  }

  private onVisibility = (): void => {
    if (!this.player) return;
    this.audio?.setPaused(!this.visible || !this.player.isPlaying());
    if (this.visible) { if (this.player.isPlaying()) { this.last = performance.now(); this.startPlayback(); } else this.requestFrame(); }
  };

  private startPlayback(): void {
    if (!this.player?.isPlaying() || !this.visible) return;
    this.last = performance.now();
    if (!this.raf) this.raf = requestAnimationFrame(this.tick);
  }

  private tick = (now: number): void => {
    this.raf = 0;
    if (!this.visible || !this.player) { this.onState(); return; }
    this.diagnostics.rafFrames++;
    this.player.advance(Math.min((now - this.last) / 1000, 0.1));
    this.last = now;
    this.renderOnce();
    this.syncRuntimeDiagnostics();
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

  private renderOnce(): void { this.renderer.render(this.scene, this.camera); this.diagnostics.renderCount++; }

  /** Keep the model centred in the canvas area left visible beside the floating panel. */
  private applyPanelFraming(): void {
    const css = this.canvas.getBoundingClientRect();
    const panel = document.querySelector<HTMLElement>(".panel");
    let shift = 0;
    if (css.width > 720 && panel && !panel.hidden) {
      const rect = panel.getBoundingClientRect();
      if (rect.width > 0 && rect.left > css.left && rect.left < css.right && rect.top < css.bottom) {
        shift = Math.min((css.right - rect.left + 8) / 2, css.width / 2);
      }
    }
    this.camera.projectionMatrix.elements[8] = css.width > 0 ? (2 * shift) / css.width : 0;
    this.camera.projectionMatrixInverse.copy(this.camera.projectionMatrix).invert();
  }

  /** Recompute viewport centring after showing/hiding the overlay panel. */
  refreshFraming(): void {
    this.applyPanelFraming();
    this.requestFrame();
  }

  private resize(): void {
    const width = this.canvas.clientWidth, height = this.canvas.clientHeight;
    if (!width || !height) return;
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.applyPanelFraming();
    this.requestFrame();
  }

  private releaseObjectAndPlayer(): void {
    this.showcase = false; this.showcaseSaved = null;
    this.audio?.stopAll();
    this.player?.dispose();
    this.player = null;
    if (this.object) { this.object.removeFromScene(this.scene); this.object = null; }
    this.bones.clear();
  }

  unloadModel(): void {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.releaseObjectAndPlayer();
    this.audio?.dispose();
    this.audio = null;
    this.textures = [];
    releaseTextureUrls(this.textureUrls);
    for (const url of this.textureUrls) URL.revokeObjectURL(url);
    this.textureUrls = [];
    this.project = null;
    this.diagnostics.geometry = { bones: 0, cubes: 0, rotatedBones: 0 };
    this.diagnostics.specBones = this.diagnostics.sceneBones = this.diagnostics.meshes = this.diagnostics.triangles = 0;
    this.diagnostics.textures = []; this.diagnostics.textureRef = ""; this.diagnostics.hiddenBones = [];
    this.diagnostics.controllerStates = []; this.diagnostics.selectedAction = ""; this.diagnostics.selectedActionLabel = "";
    this.diagnostics.audioTracks = 0; this.diagnostics.soundTriggers = 0;
    this.diagnostics.warnings = []; this.diagnostics.errors = [];
    this.onState();
  }

  dispose(): void {
    cancelAnimationFrame(this.raf); this.raf = 0;
    this.resizeObserver.disconnect();
    this.intersectionObserver.disconnect();
    document.removeEventListener("visibilitychange", this.onVisibility);
    this.unloadModel();
    this.controls.dispose();
    this.renderer.dispose();
  }
}
