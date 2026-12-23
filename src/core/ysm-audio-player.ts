import type { PreviewAudio } from "./preview-project.ts";
import type { SoundEffectEvent } from "@/utils/animation/animation.ts";

export interface YsmSoundTrigger extends SoundEffectEvent {
  clip: string;
}

export interface AudioHistoryEntry {
  sequence: number;
  clip: string;
  effect: string;
  time: number;
  resolved: string | null;
  blocked?: boolean;
  failed?: string;
}

const trimSlash = (value: string): string => value.replaceAll("\\", "/").replace(/^\.\//, "").replace(/^\/+/, "").toLowerCase();
const stem = (value: string): string => value.replace(/\.(ogg|wav|mp3|m4a|flac)$/, "");

/** Plays local sound_effects assets bundled in a YSM archive. This is deliberately
 * independent from Minecraft's sound registry / resource packs. */
export class YsmAudioManager {
  private readonly urls: string[] = [];
  private readonly tracks = new Map<string, { url: string; ref: string }>();
  private readonly active = new Map<HTMLAudioElement, string>();
  private readonly history: AudioHistoryEntry[] = [];
  private enabled = true;
  private paused = false;
  private sequence = 0;
  private pending: { event: YsmSoundTrigger; at: number } | null = null;

  constructor(assets: readonly PreviewAudio[]) {
    for (const asset of assets) {
      const url = URL.createObjectURL(new Blob([asset.bytes.slice()], { type: asset.mime }));
      this.urls.push(url);
      const ref = trimSlash(asset.ref);
      const full = stem(ref), base = full.split("/").pop()!;
      this.tracks.set(full, { url, ref });
      this.tracks.set(`sounds/${base}`, { url, ref });
      if (!this.tracks.has(base)) this.tracks.set(base, { url, ref });
    }
  }

  get trackCount(): number { return this.urls.length; }
  get isEnabled(): boolean { return this.enabled; }
  get isPaused(): boolean { return this.paused; }
  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) this.stopAll();
  }
  setPaused(paused: boolean): void {
    if (paused === this.paused) return;
    this.paused = paused;
    for (const el of this.active.keys()) {
      if (paused) el.pause();
      else void el.play().catch(() => this.cleanup(el));
    }
  }
  stopAll(): void {
    this.pending = null;
    for (const el of this.active.keys()) { el.pause(); el.currentTime = 0; }
    this.active.clear();
  }

  private resolve(effect: string): { url: string; ref: string } | null {
    let name = trimSlash(effect.trim());
    if (name.includes(":")) name = name.slice(name.lastIndexOf(":") + 1);
    name = stem(name);
    const base = name.split("/").pop() ?? name;
    return this.tracks.get(name) ?? this.tracks.get(`sounds/${name}`) ?? this.tracks.get(base) ?? null;
  }

  trigger(event: YsmSoundTrigger): void {
    const track = this.resolve(event.effect);
    const entry: AudioHistoryEntry = {
      sequence: ++this.sequence, clip: event.clip, effect: event.effect, time: event.time,
      resolved: track?.ref ?? null,
    };
    this.history.push(entry);
    if (this.history.length > 40) this.history.shift();
    if (!this.enabled || this.paused || !track) return;
    // A looping clip may replay the same effect before a long track ends.
    // Restart that track instead of layering two copies of the same audio.
    for (const [old, url] of this.active) if (url === track.url) this.cleanup(old);
    const el = new Audio(track.url);
    el.volume = Math.min(1, Math.max(0, event.volume));
    el.playbackRate = Math.min(4, Math.max(0.25, event.pitch || 1));
    this.active.set(el, track.url);
    el.addEventListener("ended", () => this.cleanup(el), { once: true });
    const result = el.play();
    if (result?.catch) void result.catch((error: unknown) => {
      const name = (error as { name?: string })?.name ?? "";
      // pause() rejects an in-flight play() promise with AbortError. That is an
      // expected transport pause, not a decode/playback failure: keep the clip
      // so setPaused(false) can resume it from its current position.
      if (name === "AbortError") return;
      this.cleanup(el);
      if (name === "NotAllowedError") {
        entry.blocked = true;
        this.pending = { event, at: performance.now() };
      } else entry.failed = String((error as { message?: string })?.message ?? error);
    });
  }

  /** Retry the latest autoplay-blocked event from a user gesture. */
  unlock(): void {
    const pending = this.pending;
    this.pending = null;
    if (pending && this.enabled && !this.paused && performance.now() - pending.at < 2500) this.trigger(pending.event);
  }

  private cleanup(el: HTMLAudioElement): void {
    el.pause();
    el.currentTime = 0;
    this.active.delete(el);
  }

  dispose(): void {
    this.stopAll();
    for (const url of this.urls) URL.revokeObjectURL(url);
    this.urls.length = 0;
    this.tracks.clear();
  }

  debug(): { enabled: boolean; paused: boolean; trackCount: number; active: number; states: Array<{ paused: boolean; time: number; duration: number; ended: boolean }>; history: AudioHistoryEntry[] } {
    return {
      enabled: this.enabled, paused: this.paused, trackCount: this.trackCount, active: this.active.size,
      states: [...this.active.keys()].map((el) => ({ paused: el.paused, time: el.currentTime, duration: Number.isFinite(el.duration) ? el.duration : 0, ended: el.ended })),
      history: this.history.map((entry) => ({ ...entry })),
    };
  }
}
