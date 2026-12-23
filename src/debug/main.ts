import "./style.css";
import { G1Scene } from "./scene.ts";

const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing element #${id}`);
  return el as T;
};
const canvas = $<HTMLCanvasElement>("view");
const play = $<HTMLButtonElement>("play");
const reset = $<HTMLButtonElement>("reset");
const anim = $<HTMLSelectElement>("anim");
const time = $<HTMLInputElement>("time");
const clock = $<HTMLOutputElement>("clock");
const status = $<HTMLDivElement>("status");
const diag = $<HTMLPreElement>("diag");
const runtime = $<HTMLSpanElement>("runtime");
const scene = new G1Scene(canvas);
(window as unknown as { __ysmG1: G1Scene }).__ysmG1 = scene;
play.disabled = true;
anim.disabled = true;
time.disabled = true;

function sync(): void {
  const d = scene.diagnostics;
  play.textContent = scene.isPlaying() ? "暂停" : "播放";
  time.max = String(scene.getDuration() || 1);
  if (document.activeElement !== time) time.value = String(scene.getTime());
  clock.value = `${scene.getTime().toFixed(2)}s`;
  diag.textContent = JSON.stringify(d, null, 2);
  runtime.textContent = `${d.upstreamCommit.slice(0, 7)} · rAF ${d.rafFrames} · draw ${d.renderCount}`;
  if (!play.disabled) {
    status.textContent = scene.isPlaying()
      ? `播放中 · ${d.selected} · ${scene.getTime().toFixed(2)} / ${scene.getDuration().toFixed(2)} s`
      : `已暂停 · ${d.selected} · ${scene.getTime().toFixed(2)} / ${scene.getDuration().toFixed(2)} s`;
  }
}
scene.setStateListener(sync);

play.addEventListener("click", () => scene.toggle());
reset.addEventListener("click", () => scene.resetCamera());
anim.addEventListener("change", () => scene.select(anim.selectedIndex));
time.addEventListener("input", () => {
  const wasPlaying = scene.isPlaying();
  if (wasPlaying) scene.toggle();
  scene.seek(Number(time.value));
  if (wasPlaying) scene.toggle();
  clock.value = `${Number(time.value).toFixed(2)}s`;
});

scene.load().then(() => {
  for (const [i, clip] of scene.getClips().entries()) {
    const option = document.createElement("option");
    option.value = String(i);
    option.textContent = clip.label;
    anim.append(option);
  }
  anim.selectedIndex = scene.getCurrentIndex();
  play.disabled = anim.disabled = time.disabled = false;
  if (scene.isReducedMotion() && scene.isPlaying()) scene.toggle();
  status.classList.remove("error");
  runtime.textContent = `${scene.diagnostics.upstreamCommit.slice(0, 7)} · rAF 0 · draw ${scene.diagnostics.renderCount}`;
  sync();
  document.documentElement.dataset.g1 = "ready";
}).catch((err: unknown) => {
  status.classList.add("error");
  status.textContent = `加载失败：${String(err)}`;
  diag.textContent = err instanceof Error ? err.stack ?? err.message : String(err);
  document.documentElement.dataset.g1 = "error";
});
