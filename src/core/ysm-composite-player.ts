// G3 single-model YSM player built on the vendored upstream parser/evaluator/Molang/controller runtime.
// Layer order follows the official YSM parallel-animation rules: pre_parallel0..7 < main
// < controller post layers < parallel0..7; parallel rotations add, position/scale override.
import * as THREE from "three";
import { parseBedrockAnimationJSON, type AnimationClip, type SoundEffectEvent, type Vec3 } from "@/utils/animation/animation.ts";
import { evaluateClip, executeTimeline } from "@/utils/animation/animation-evaluator.ts";
import {
  AnimationControllerRuntime, parseAnimationControllerJSON, type AnimationController,
} from "@/utils/animation/animation-controller.ts";
import { createMolangParser, type MolangFn, type MolangParser, type MolangParserOptions } from "@/utils/animation/molang.ts";
import type { PreviewFunction } from "./preview-project.ts";
import type { YsmAction } from "./ysm-metadata.ts";

interface Pose { rotation?: Vec3; position?: Vec3; scale?: Vec3; }
interface LayerCursor { time: number; prev: number; }
interface ControllerCursor { runtime: AnimationControllerRuntime; name: string; active: string; resolved: string; cursor: LayerCursor; }
interface SpringState { y: number; yd: number; xPrev: number; serial: number; }
interface DisplayBone { position: THREE.Vector3; quaternion: THREE.Quaternion; scale: THREE.Vector3; visible: boolean; }

export interface CompositeDiagnostics { clips: number; controllers: number; functions: number; errors: string[]; missingControllerAnimations: string[]; }
export interface YsmSoundEvent extends SoundEffectEvent { clip: string; }
export interface CompositeInit {
  animations: Array<{ key: string; ref: string; text: string }>;
  controllers: Array<{ ref: string; text: string }>;
  functions: PreviewFunction[];
  actions: YsmAction[];
  configVariables: string[];
  configDefaults?: Record<string, number>;
  /** Original skeleton parent names. Baked render groups may be flattened, so visibility
   * cannot rely on THREE.Object3D ancestry alone. */
  boneParents?: ReadonlyMap<string, string>;
  onSound?: (event: YsmSoundEvent) => void;
  onSoundReset?: () => void;
}

function normVar(name: string): string {
  return name.startsWith("v.") ? `variable${name.slice(1)}` : name.startsWith("variable.") ? name : `variable.${name}`;
}
const loopTime = (time: number, length: number): number => length > 0 ? ((time % length) + length) % length : 0;

/** Bedrock permits a bare string/number/vector as an entire channel; the upstream keyframe parser expects
 * timestamp-keyed channels. Desugar that form to the equivalent constant at time 0 without changing values. */
function desugarShorthandChannels(text: string): string {
  try {
    const root = JSON.parse(text) as { animations?: Record<string, { bones?: Record<string, Record<string, unknown>> }> };
    for (const clip of Object.values(root.animations ?? {})) {
      for (const bone of Object.values(clip.bones ?? {})) {
        for (const channel of ["rotation", "position", "scale"] as const) {
          const value = bone[channel];
          if (value === undefined || value === null || typeof value === "string" || typeof value === "number" || Array.isArray(value)) {
            if (value !== undefined && value !== null) bone[channel] = { "0": value };
            continue;
          }
          if (typeof value === "object") {
            const keys = Object.keys(value as Record<string, unknown>);
            if (keys.some((key) => key === "post" || key === "pre" || key === "lerp_mode")) bone[channel] = { "0": value };
          }
        }
      }
    }
    return JSON.stringify(root);
  } catch { return text; }
}

export class YsmCompositePlayer {
  readonly diagnostics: CompositeDiagnostics = { clips: 0, controllers: 0, functions: 0, errors: [], missingControllerAnimations: [] };
  private readonly clips = new Map<string, AnimationClip>();
  private readonly basePose = new Map<string, { pos: THREE.Vector3; quat: THREE.Quaternion; scale: THREE.Vector3 }>();
  private readonly boneParents: ReadonlyMap<string, string>;
  private readonly onSound?: (event: YsmSoundEvent) => void;
  private readonly onSoundReset?: () => void;
  private readonly ownVisible = new Map<string, boolean>();
  private readonly vars: Record<string, number> = {};
  private readonly configKeys = new Set<string>();
  private readonly controls: Record<string, number> = {};
  private readonly auto = new Map<string, LayerCursor>();
  private controllers: ControllerCursor[] = [];
  private readonly functionFns: Array<{ event: string; fn: MolangFn }> = [];
  private readonly springs = new Map<string, SpringState>();
  private readonly statementFns = new Map<string, MolangFn | null>();
  private statementParser: MolangParser;
  private readonly euler = new THREE.Euler(0, 0, 0, "ZYX");
  private action: YsmAction | null = null;
  private mainClip: AnimationClip | null = null;
  private mainCursor: LayerCursor = { time: 0, prev: -1 };
  private blendFrom: Map<string, DisplayBone> | null = null;
  private blendElapsed = 0;
  private blendDuration = 0;
  private initialized = false;
  private evaluatingController: ControllerCursor | null = null;
  private playing = false;
  private ready = false;
  private needsPrime = true;
  private speed = 1;
  private loop = true;
  private time = 0;
  private lifeTime = 0;
  private lastStep = 0;
  private serial = 0;

  constructor(private readonly bones: Map<string, THREE.Object3D>, init: CompositeInit) {
    this.actionsSource = init.actions;
    this.boneParents = init.boneParents ?? new Map();
    this.onSound = init.onSound;
    this.onSoundReset = init.onSoundReset;
    // Built-in YSM player variable used in Molang such as `v.player_size??1`.
    // It defaults to 1; leaving it undefined becomes numeric 0 in the evaluator
    // and collapses the entire Root bone (BA_Hoshino Battle appeared invisible).
    this.vars["variable.player_size"] = 1;
    for (const [name, node] of bones) this.basePose.set(name, { pos: node.position.clone(), quat: node.quaternion.clone(), scale: node.scale.clone() });
    for (const variable of init.configVariables) { const key = normVar(variable); this.configKeys.add(key); this.vars[key] = init.configDefaults?.[variable] ?? 0; }
    const options: MolangParserOptions = { resolve: (key, context, args, animTime) => this.resolve(key, context, args, animTime) };
    for (const animation of init.animations) {
      const parser = createMolangParser(options);
      parser.setScope(this.vars);
      const parsed = parseBedrockAnimationJSON(desugarShorthandChannels(animation.text), parser, options);
      this.diagnostics.errors.push(...parsed.errors.map((error) => `${animation.ref}: ${error}`));
      for (const clip of parsed.clips) {
        if (!this.clips.has(clip.name)) this.clips.set(clip.name, clip);
        clip.molangParser?.setScope(this.vars);
      }
    }
    this.diagnostics.clips = this.clips.size;
    for (const file of init.controllers) {
      const parsed = parseAnimationControllerJSON(file.text, options);
      this.diagnostics.errors.push(...parsed.errors.map((error) => `${file.ref}: ${error}`));
      for (const controller of parsed.controllers) this.controllers.push(this.createControllerCursor(controller));
    }
    this.diagnostics.controllers = this.controllers.length;
    for (const fn of init.functions) {
      if (fn.event !== "player_init" && fn.event !== "player_update") continue;
      const parser = createMolangParser(options);
      parser.setScope(this.vars);
      const compiled = parser.compileMolang(fn.source);
      if (compiled) this.functionFns.push({ event: fn.event, fn: compiled });
      else this.diagnostics.errors.push(`${fn.ref}: function compile failed`);
    }
    this.diagnostics.functions = this.functionFns.length;
    this.statementParser = createMolangParser(options);
    this.statementParser.setScope(this.vars);
    this.ready = true;
    this.runFunctions("player_init");
    const first = init.actions.find((action) => action.clipName === "idle") ?? init.actions[0];
    if (first) this.setAction(first.id);
  }

  private createControllerCursor(controller: AnimationController): ControllerCursor {
    const runtime = new AnimationControllerRuntime(controller);
    runtime.setMolangScope(this.vars);
    for (const state of controller.states.values()) for (const rawName of state.animations) {
      if (typeof rawName !== "string") continue;
      if (!this.clips.has(rawName) && !this.diagnostics.missingControllerAnimations.includes(rawName)) this.diagnostics.missingControllerAnimations.push(rawName);
    }
    const active = runtime.currentAnimation;
    return { runtime, name: controller.name, active: this.clips.has(active) ? active : "", resolved: active, cursor: { time: 0, prev: -1 } };
  }

  get currentAction(): YsmAction | null { return this.action; }
  isPlaying(): boolean { return this.playing; }
  play(): void { if (this.mainClip) this.playing = true; }
  pause(): void { this.playing = false; }
  toggle(): void { this.playing = !this.playing; }
  setSpeed(value: number): void { this.speed = THREE.MathUtils.clamp(Number(value) || 1, 0.1, 4); }
  getSpeed(): number { return this.speed; }
  setLoop(value: boolean): void { this.loop = value; }
  getLoop(): boolean { return this.loop; }
  getTime(): number { return this.time; }
  getDuration(): number { return this.mainClip?.length || 0; }
  /** Whether a parsed clip can be selected (including non-wheel preview poses). */
  hasClip(name: string): boolean { return this.clips.has(name); }
  getVariable(name: string): number { return this.vars[normVar(name)] ?? 0; }
  getVariables(): Readonly<Record<string, number>> { return this.vars; }
  getBoneVisibility(name: string): boolean | null { return this.bones.get(name)?.visible ?? null; }
  getHiddenBones(): string[] {
    const hidden: string[] = [];
    for (const [name, node] of this.bones) if (!node.visible) hidden.push(name);
    return hidden;
  }
  getActiveControllers(): Array<{ name: string; state: string; clip: string }> {
    return this.controllers.map((ctrl) => ({ name: ctrl.name, state: ctrl.runtime.current_state, clip: ctrl.active }));
  }

  setAction(id: string): boolean {
    const action = this.actionsSource?.find((entry) => entry.id === id);
    return action ? this.selectAction(action) : false;
  }
  private actionsSource: YsmAction[] = [];
  private companionClips: string[] = [];
  set actions(actions: YsmAction[]) { this.actionsSource = actions; }

  selectAction(action: YsmAction): boolean {
    const clip = this.clips.get(action.clipName);
    if (!clip) return false;
    if (this.ready) this.onSoundReset?.();
    this.action = action;
    this.mainClip = clip;
    // Elaina-style flight packs split one logical action across fly + fly1 + fly2.
    // fly exposes the broom but fly2 rotates it horizontal for riding; without the
    // companion layers the character floats above a vertical broom.
    // Flight is one semantic family: creative flight and elytra flight share the
    // model's full riding-pose layer when the pack provides it. Do not special-case
    // a character name; models without these clips simply keep their base clip.
    this.companionClips = ["fly", "elytra_fly"].includes(action.clipName) ? ["fly2"].filter((name) => !!this.clips.get(name)) : [];
    this.playing = true;
    this.resetTransientState(0.2);
    if (this.companionClips.length) {
      for (const name of this.companionClips) this.auto.set(`parallel:${name}`, { time: 0, prev: -1 });
      if (this.ready) this.refresh(false);
    }
    return true;
  }

  private captureDisplayedPose(): Map<string, DisplayBone> {
    const pose = new Map<string, DisplayBone>();
    for (const [name, node] of this.bones) pose.set(name, {
      position: node.position.clone(), quaternion: node.quaternion.clone(), scale: node.scale.clone(), visible: node.visible,
    });
    return pose;
  }

  private beginBlend(duration: number): void {
    if (!this.initialized || !(duration > 0)) return;
    this.blendFrom = this.captureDisplayedPose();
    this.blendElapsed = 0;
    this.blendDuration = duration;
  }

  private resetTransientState(blendDuration = 0): void {
    const shouldBlend = this.initialized && blendDuration > 0;
    const from = shouldBlend ? this.captureDisplayedPose() : null;
    for (const key of Object.keys(this.vars)) if (!this.configKeys.has(key)) delete this.vars[key];
    this.vars["variable.player_size"] = 1;
    this.auto.clear();
    this.mainCursor = { time: 0, prev: -1 };
    this.time = 0;
    this.lifeTime = 0;
    this.springs.clear();
    this.needsPrime = true;
    for (const ctrl of this.controllers) { ctrl.runtime.reset(); ctrl.cursor = { time: 0, prev: -1 }; const current = ctrl.runtime.currentAnimation; ctrl.resolved = current; ctrl.active = this.clips.has(current) ? current : ""; }
    for (const key of Object.keys(this.controls)) delete this.controls[key];
    this.blendFrom = from;
    this.blendElapsed = 0;
    this.blendDuration = shouldBlend ? blendDuration : 0;
    if (this.ready) { this.runFunctions("player_init"); this.refresh(!shouldBlend); }
    this.initialized = true;
  }

  seek(time: number): void {
    if (!this.mainClip) return;
    const target = THREE.MathUtils.clamp(time, 0, this.mainClip.length || 0);
    this.time = target;
    this.mainCursor.time = target;
    this.mainCursor.prev = Math.max(-1, target - 1e-5);
    this.needsPrime = false;
    this.refresh();
  }

  setVariable(name: string, value: number): void { this.vars[normVar(name)] = Number.isFinite(value) ? value : 0; }
  applyStatement(statement: string): boolean {
    let fn = this.statementFns.get(statement);
    if (fn === undefined) { fn = this.statementParser.compileMolang(statement); this.statementFns.set(statement, fn); }
    if (!fn) return false;
    fn(0);
    return true;
  }

  advance(dt: number): void {
    if (!this.mainClip) return;
    const step = this.playing ? Math.max(0, dt) * this.speed : 0;
    this.lastStep = step;
    this.serial++;
    if (step > 0) {
      this.time += step;
      this.lifeTime += step;
      if (this.loop) this.time = loopTime(this.time, this.mainClip.length);
      else if (this.time >= this.mainClip.length) { this.time = this.mainClip.length; this.playing = false; }
    }
    const fire = step > 0 || this.needsPrime;
    this.setControlVars();
    this.advanceMainAndAuto(step, fire);
    this.runFunctions("player_update");
    this.updateControllers(step, fire);
    if (this.blendDuration > 0 && step > 0) this.blendElapsed += step;
    this.evaluateLayers(step);
    this.needsPrime = false;
  }

  /** Re-evaluate the current pose (config changes / paused scrub) without advancing time. */
  refresh(applyImmediately = true): void {
    this.lastStep = 0;
    this.serial++;
    this.setControlVars();
    this.advanceMainAndAuto(0, this.needsPrime);
    this.runFunctions("player_update");
    this.updateControllers(0, false);
    if (applyImmediately) { this.blendFrom = null; this.blendDuration = 0; this.blendElapsed = 0; }
    this.evaluateLayers(0, applyImmediately);
    this.needsPrime = false;
  }

  private advanceMainAndAuto(step: number, fire: boolean): void {
    if (!this.mainClip) return;
    this.mainCursor.prev = this.mainCursor.prev < 0 && fire ? -1 : this.mainCursor.time;
    if (step > 0) {
      if (!this.loop && this.time >= this.mainClip.length) this.mainCursor.time = Math.max(0, this.mainClip.length - 1e-6);
      else this.mainCursor.time = this.time;
    }
    this.mainCursor.time = this.mainCursor.prev < 0 ? this.time : this.mainCursor.time;
    this.fireClipEvents(this.mainClip, this.mainCursor, fire, this.loop);
    for (let i = 0; i < 8; i++) this.advanceAuto(`pre_parallel${i}`, step, fire, "pre");
    for (let i = 0; i < 8; i++) this.advanceAuto(`parallel${i}`, step, fire, "parallel");
    for (const name of this.companionClips) this.advanceAuto(name, step, fire, "parallel");
  }

  private advanceAuto(clipName: string, step: number, fire: boolean, prefix: string, cursor?: LayerCursor): void {
    const clip = this.clips.get(clipName);
    const key = cursor ? `${prefix}:${clipName}` : `${prefix}:${clipName}`;
    let state = cursor ?? this.auto.get(key);
    if (!clip) return;
    if (!state) { state = { time: 0, prev: -1 }; if (!cursor) this.auto.set(key, state); }
    if (step > 0) { state.prev = state.prev < 0 ? state.prev : state.time; state.time = loopTime(state.time + step, clip.length); }
    if (fire) this.fireClipEvents(clip, state, fire, true);
  }

  private fireClipEvents(clip: AnimationClip, cursor: LayerCursor, fire: boolean, wrapped: boolean): void {
    const before = cursor.prev;
    this.fireSoundEffects(clip, cursor, before, fire, wrapped);
    this.fireTimeline(clip, cursor, fire, wrapped);
    if (fire) cursor.prev = wrapped && clip.length > 0 ? loopTime(cursor.time, clip.length) : cursor.time;
  }

  private fireSoundEffects(clip: AnimationClip, cursor: LayerCursor, before: number, fire: boolean, wrapped: boolean): void {
    if (!fire || !this.onSound || !clip.sounds?.length) return;
    const length = clip.length || 0;
    const current = wrapped && length > 0 ? loopTime(cursor.time, length) : cursor.time;
    const ranges: Array<{ from: number; to: number; includeFrom: boolean }> = [];
    if (before < 0) ranges.push({ from: 0, to: current, includeFrom: true });
    else if (wrapped && before > current) {
      ranges.push({ from: before, to: length, includeFrom: false });
      ranges.push({ from: 0, to: current, includeFrom: true });
    } else if (current >= before) ranges.push({ from: before, to: current, includeFrom: false });
    for (const event of clip.sounds) {
      const hit = ranges.some(({ from, to, includeFrom }) => (includeFrom ? event.time >= from : event.time > from) && event.time <= to + 1e-7);
      if (hit) this.onSound({ ...event, clip: clip.name });
    }
  }

  private fireTimeline(clip: AnimationClip, cursor: LayerCursor, fire: boolean, wrapped: boolean): void {
    if (!fire || !clip.timeline?.length) return;
    const prev = cursor.prev < 0 ? -1 : cursor.prev;
    let current = cursor.time;
    if (wrapped && clip.length > 0) current = loopTime(current, clip.length);
    executeTimeline(clip.timeline, Math.min(prev, clip.length || prev), current);
    cursor.prev = current;
  }

  private updateControllers(step: number, fire: boolean): void {
    for (const ctrl of this.controllers) {
      const before = ctrl.runtime.current_state;
      this.evaluatingController = ctrl;
      try { ctrl.runtime.update(step); }
      finally { this.evaluatingController = null; }
      const switched = ctrl.runtime.current_state !== before;
      const active = ctrl.runtime.currentAnimation;
      const exists = active ? this.clips.get(active) ?? null : null;
      const changed = switched || active !== ctrl.resolved;
      if (changed) {
        this.beginBlend(ctrl.runtime.blendTransition);
        ctrl.resolved = active; ctrl.cursor = { time: 0, prev: -1 }; ctrl.active = exists ? active : "";
      }
      if (!ctrl.active) continue;
      if (!exists && active && !this.diagnostics.missingControllerAnimations.includes(active)) this.diagnostics.missingControllerAnimations.push(active);
      const clip = this.clips.get(ctrl.active);
      if (!clip) { ctrl.active = ""; continue; }
      if (step > 0 && !changed) { ctrl.cursor.prev = ctrl.cursor.prev < 0 ? ctrl.cursor.prev : ctrl.cursor.time; ctrl.cursor.time = clip.loop ? loopTime(ctrl.cursor.time + step, clip.length) : Math.min(clip.length, ctrl.cursor.time + step); }
      if (fire) this.fireClipEvents(clip, ctrl.cursor, true, clip.loop);
    }
  }

  private controllerCategory(name: string): "pre" | "post" | "parallel" | null {
    if (/^player\.pre_parallel_\d+$/.test(name)) return "pre";
    if (/^player\.parallel_\d+$/.test(name)) return "parallel";
    if (name === "player.post_main" || name.startsWith("player.post_main_") || name === "player.main") return "post";
    return null;
  }

  private setControlVars(): void {
    for (const key of Object.keys(this.controls)) delete this.controls[key];
    const name = this.action?.clipName ?? "idle";
    if (this.action?.kind === "standard") this.controls[`ctrl.${name}`] = 1;
    this.controls["ctrl.playing_extra_animation"] = this.action?.kind === "extra" ? 1 : 0;
  }

  private resolve(key: string, _context: Record<string, unknown>, args: Array<number | string>, animTime: number): number | undefined {
    if (key === "query.anim_time" || key === "q.anim_time") return animTime;
    if (key === "query.life_time" || key === "q.life_time") return this.lifeTime;
    if (key === "query.delta_time" || key === "q.delta_time") return this.lastStep;
    if (key === "query.all_animations_finished" || key === "q.all_animations_finished") return this.controllerAnimationQuery(true);
    if (key === "query.any_animation_finished" || key === "q.any_animation_finished") return this.controllerAnimationQuery(false);
    if (key === "query.is_sneaking" || key === "q.is_sneaking") return this.controls["ctrl.sneak"] || this.controls["ctrl.sneaking"] || 0;
    if (key === "query.is_jumping" || key === "q.is_jumping") return this.controls["ctrl.jump"] ?? 0;
    if (key === "query.is_swimming" || key === "q.is_swimming") return this.controls["ctrl.swim"] ?? 0;
    if (key === "query.is_riding" || key === "q.is_riding") return this.controls["ctrl.ride"] ?? 0;
    if (key === "query.is_first_person" || key === "q.is_first_person") return 0;
    if (key === "ysm.is_close_eyes") return 0;
    if (key === "ysm.second_order") return this.ready ? this.secondOrder(args) : 0;
    if (key === "ysm.first_order") return this.ready ? this.firstOrder(args) : 0;
    if (key.startsWith("ysm.") || key.startsWith("query.") || key.startsWith("q.")) return key === "query.position_delta" || key === "q.position_delta" ? 0 : 0;
    if (key.startsWith("ctrl.")) return this.controls[key] ?? 0;
    const known = this.vars[normVar(key)];
    return typeof known === "number" ? known : undefined;
  }

  private secondOrder(args: Array<number | string>): number {
    const name = String(args[0] ?? "");
    const input = Number(args[1]) || 0;
    const frequency = Math.max(1e-4, Number(args[2]) || 1);
    const damping = Math.max(1e-4, Number(args[3]) || 1);
    const response = Number(args[4]) || 0;
    let state = this.springs.get(name);
    if (!state) { state = { y: input, yd: 0, xPrev: input, serial: -1 }; this.springs.set(name, state); return state.y; }
    if (state.serial === this.serial) return state.y;
    state.serial = this.serial;
    const dt = Math.min(this.lastStep, 0.1);
    if (dt <= 0) return state.y;
    const steps = Math.max(1, Math.ceil(dt / 0.02));
    const h = dt / steps;
    const k1 = damping / (Math.PI * frequency);
    const k2 = 1 / ((2 * Math.PI * frequency) ** 2);
    const k3 = response * damping / (2 * Math.PI * frequency);
    for (let i = 0; i < steps; i++) {
      const xd = (input - state.xPrev) / h;
      state.xPrev = input;
      state.yd += h * (input + k3 * xd - state.y - k1 * state.yd) / k2;
      state.y += h * state.yd;
    }
    return state.y;
  }

  /** Controller completion query for the single active clip of the controller currently being updated. */
  private controllerAnimationQuery(all: boolean): number {
    const ctrl = this.evaluatingController;
    if (!ctrl || !ctrl.active) return all ? 1 : 0;
    const clip = this.clips.get(ctrl.active);
    if (!clip) return all ? 1 : 0;
    const finished = !clip.loop && ctrl.cursor.time >= Math.max(0, clip.length - 1e-6);
    return finished ? 1 : 0;
  }

  private firstOrder(args: Array<number | string>): number {
    const name = String(args[0] ?? "");
    const input = Number(args[1]) || 0;
    const response = Math.max(0, Number(args[2]) || 1);
    const key = `first:${name}`;
    let state = this.springs.get(key);
    if (!state) { state = { y: input, yd: 0, xPrev: input, serial: -1 }; this.springs.set(key, state); return input; }
    if (state.serial === this.serial) return state.y;
    state.serial = this.serial;
    const dt = Math.min(this.lastStep, 0.1);
    if (dt > 0) state.y += (input - state.y) * Math.min(1, response * dt);
    return state.y;
  }

  private runFunctions(event: "player_init" | "player_update"): void {
    for (const entry of this.functionFns) if (entry.event === event) entry.fn(this.lifeTime);
  }

  private evaluateLayers(step: number, applyImmediately = false): void {
    void step;
    const targets = new Map<string, Pose>();
    const targetPosition = new THREE.Vector3();
    const targetQuaternion = new THREE.Quaternion();
    const targetScale = new THREE.Vector3();
    const override = (clip: AnimationClip, time: number): void => {
      for (const [bone, transform] of evaluateClip(clip, time)) {
        const pose = targets.get(bone) ?? {};
        if (transform.rotation) pose.rotation = transform.rotation;
        if (transform.position) pose.position = transform.position;
        if (transform.scale) pose.scale = transform.scale;
        targets.set(bone, pose);
      }
    };
    const parallel = (clip: AnimationClip, time: number): void => {
      for (const [bone, transform] of evaluateClip(clip, time)) {
        const pose = targets.get(bone) ?? {};
        if (transform.rotation) {
          const previous = pose.rotation;
          pose.rotation = previous ? [previous[0] + transform.rotation[0], previous[1] + transform.rotation[1], previous[2] + transform.rotation[2]] : transform.rotation;
        }
        if (transform.position) pose.position = transform.position;
        if (transform.scale) pose.scale = transform.scale;
        targets.set(bone, pose);
      }
    };
    for (let i = 0; i < 8; i++) { const name = `pre_parallel${i}`; const clip = this.clips.get(name); const cursor = this.auto.get(`pre:${name}`); if (clip && cursor) override(clip, cursor.time); }
    for (const ctrl of this.controllers) if (this.controllerCategory(ctrl.name) === "pre" && ctrl.active) { const clip = this.clips.get(ctrl.active); if (clip) override(clip, ctrl.cursor.time); }
    if (this.mainClip) override(this.mainClip, this.mainCursor.time);
    for (const ctrl of this.controllers) if (this.controllerCategory(ctrl.name) !== "pre" && this.controllerCategory(ctrl.name) !== "parallel" && ctrl.active) { const clip = this.clips.get(ctrl.active); if (clip) override(clip, ctrl.cursor.time); }
    for (let i = 0; i < 8; i++) { const name = `parallel${i}`; const clip = this.clips.get(name); const cursor = this.auto.get(`parallel:${name}`); if (clip && cursor) parallel(clip, cursor.time); }
    for (const ctrl of this.controllers) if (this.controllerCategory(ctrl.name) === "parallel" && ctrl.active) { const clip = this.clips.get(ctrl.active); if (clip) parallel(clip, ctrl.cursor.time); }
    // fly2 is a complete riding pose, not an additive delta. Apply it over fly as an
    // override so fly still exposes saozhou (scale=1), while fly2 supplies the final
    // horizontal broom rotation and body pose without adding rotations twice.
    for (const name of this.companionClips) { const clip = this.clips.get(name), cursor = this.auto.get(`parallel:${name}`); if (clip && cursor) override(clip, cursor.time); }
    const blending = !applyImmediately && this.blendFrom !== null && this.blendDuration > 0;
    const alpha = blending ? THREE.MathUtils.clamp(this.blendElapsed / this.blendDuration, 0, 1) : 1;
    for (const [name, node] of this.bones) {
      const base = this.basePose.get(name)!;
      const pose = targets.get(name);
      if (pose?.position) targetPosition.set(base.pos.x - pose.position[0], base.pos.y + pose.position[1], base.pos.z + pose.position[2]);
      else targetPosition.copy(base.pos);
      if (pose?.rotation) {
        // Bedrock/YSM keyframes are deltas on top of the bone's authored rest
        // rotation. Replacing base.quat loses rest rotations (e.g. Sanae's arms
        // have ±35° rest Z, so walk/sneak collapsed both hands to chest center).
        targetQuaternion.setFromEuler(this.euler.set(pose.rotation[0], pose.rotation[1], pose.rotation[2], "ZYX"));
        targetQuaternion.multiply(base.quat);
      }
      else targetQuaternion.copy(base.quat);
      if (pose?.scale) targetScale.set(pose.scale[0], pose.scale[1], pose.scale[2]);
      else targetScale.copy(base.scale);
      const targetVisible = !(Math.abs(targetScale.x) < 1e-7 && Math.abs(targetScale.y) < 1e-7 && Math.abs(targetScale.z) < 1e-7);
      const from = blending ? this.blendFrom!.get(name) : undefined;
      if (from) {
        node.position.copy(from.position).lerp(targetPosition, alpha);
        node.quaternion.copy(from.quaternion).slerp(targetQuaternion, alpha);
        node.scale.copy(from.scale).lerp(targetScale, alpha);
        this.ownVisible.set(name, alpha >= 1 ? targetVisible : (from.visible || targetVisible));
      } else {
        node.position.copy(targetPosition);
        node.quaternion.copy(targetQuaternion);
        node.scale.copy(targetScale);
        this.ownVisible.set(name, targetVisible);
      }
    }
    // Baked render groups are often flattened under comp_N rather than nested below
    // their original bones. Propagate a hidden parent through the source skeleton:
    // e.g. 枫璃 pre_parallel2 scales Gui to 0, and its GuiText child must hide too.
    for (const [name, node] of this.bones) {
      let visible = this.ownVisible.get(name) ?? true;
      let parent = this.boneParents.get(name);
      const guard = new Set<string>();
      while (visible && parent && !guard.has(parent)) {
        guard.add(parent);
        if (!(this.ownVisible.get(parent) ?? true)) visible = false;
        parent = this.boneParents.get(parent);
      }
      node.visible = visible;
    }
    if (blending && alpha >= 1) { this.blendFrom = null; this.blendDuration = 0; this.blendElapsed = 0; }
  }

  dispose(): void {
    this.playing = false;
    this.springs.clear();
    this.auto.clear();
    this.controllers = [];
    this.functionFns.length = 0;
  }
}
