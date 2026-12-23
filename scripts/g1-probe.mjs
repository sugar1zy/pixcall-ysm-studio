// Reproducible G1 browser probe: starts an isolated headless Edge + CDP session.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "docs", "g1-artifacts");
const edge = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const port = 9341;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ysm-g1-edge-"));
fs.mkdirSync(out, { recursive: true });
const browser = spawn(edge, [
  "--headless=new", "--disable-gpu", "--enable-unsafe-swiftshader", `--remote-debugging-port=${port}`,
  "--remote-allow-origins=*", `--user-data-dir=${profile}`, "--window-size=1440,1000",
  "--no-first-run", "--hide-scrollbars", "about:blank",
], { detached: false, stdio: "ignore" });
process.on("exit", () => { try { browser.kill(); } catch {} });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitJson(url, method = "GET") {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(url, { method }); if (r.ok) return await r.json(); } catch {}
    await sleep(200);
  }
  throw new Error(`CDP endpoint unavailable: ${url}`);
}

const version = await waitJson(`http://127.0.0.1:${port}/json/version`);
const ws = new WebSocket(version.webSocketDebuggerUrl);
await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
let seq = 0;
const pending = new Map();
const events = [];
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); }
  else if (["Runtime.exceptionThrown", "Runtime.consoleAPICalled", "Log.entryAdded"].includes(m.method)) events.push(m);
};
function send(method, params = {}, sessionId) {
  return new Promise((resolve, reject) => {
    const id = ++seq; pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
}

let session;
let result = { errors: [], screenshots: [], url: "http://127.0.0.1:5178/g1.html" };
try {
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  await send("Target.activateTarget", { targetId });
  session = (await send("Target.attachToTarget", { targetId, flatten: true })).sessionId;
  await send("Page.enable", {}, session);
  await send("Runtime.enable", {}, session);
  await send("Log.enable", {}, session);
  await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false }, session);
  await send("Page.navigate", { url: result.url }, session);
  const evaluate = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, session);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  for (let i = 0; i < 100; i++) {
    if (["ready", "error"].includes(await evaluate("document.documentElement.dataset.g1 || ''"))) break;
    await sleep(150);
  }
  result.ready = await evaluate("document.documentElement.dataset.g1 || ''");
  result.status = await evaluate("document.getElementById('status').textContent");
  result.initial = await evaluate("window.__ysmG1 && window.__ysmG1.diagnostics");
  const shot = async (name) => {
    const r = await send("Page.captureScreenshot", { format: "png", fromSurface: true }, session);
    const file = path.join(out, name);
    fs.writeFileSync(file, Buffer.from(r.data, "base64"));
    result.screenshots.push(file);
  };
  const wait = async (ms) => { await sleep(ms); };
  if (result.ready === "ready") {
    result.playbackRate = await evaluate("new Promise(resolve => { const f = __ysmG1.diagnostics.rafFrames, t = performance.now(); setTimeout(() => resolve({ frames: __ysmG1.diagnostics.rafFrames - f, ms: performance.now() - t, time: __ysmG1.getTime(), playing: __ysmG1.isPlaying() }), 2000) })");
    await shot("g1-1440-front-idle.png");
    result.afterPlay = await evaluate("({time:__ysmG1.getTime(), frames:__ysmG1.diagnostics.rafFrames, playing:__ysmG1.isPlaying()})");
    // Real DOM pause -> idle rAF must stop.
    await evaluate("document.getElementById('play').click()");
    await wait(150);
    const paused0 = await evaluate("__ysmG1.diagnostics.rafFrames");
    await wait(700);
    const paused1 = await evaluate("__ysmG1.diagnostics.rafFrames");
    result.paused = { rafDelta: paused1 - paused0, playing: await evaluate("__ysmG1.isPlaying()"), time: await evaluate("__ysmG1.getTime()") };
    // Drag the real time control while paused: frame must redraw at the requested sample.
    await evaluate("(()=>{const t=document.getElementById('time'); t.value='0'; t.dispatchEvent(new Event('input'))})()");
    await wait(200);
    await shot("g1-1440-idle-time0-paused.png");
    await evaluate("(()=>{const t=document.getElementById('time'); t.value='1.3'; t.dispatchEvent(new Event('input'))})()");
    await wait(200);
    await shot("g1-1440-idle-time1.3-paused.png");
    result.seek = { time: await evaluate("__ysmG1.getTime()"), playing: await evaluate("__ysmG1.isPlaying()") };
    // Orbit with real pointer input, then let the single redraw settle.
    await send("Input.dispatchMouseEvent", { type: "mousePressed", x: 820, y: 380, button: "left", clickCount: 1 }, session);
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 590, y: 390, button: "left", buttons: 1 }, session);
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: 590, y: 390, button: "left", clickCount: 1 }, session);
    await wait(250);
    const orbit0 = await evaluate("__ysmG1.diagnostics.rafFrames");
    await wait(500);
    result.orbitPaused = { rafDelta: (await evaluate("__ysmG1.diagnostics.rafFrames")) - orbit0 };
    await shot("g1-1440-orbit-paused.png");
    // Change clip through the visible select; resume and capture a later pose.
    await evaluate("document.getElementById('reset').click()");
    await evaluate("(()=>{const s=document.getElementById('anim'); s.value=String(__ysmG1.getClips().findIndex(c=>c.clip.name==='walk')>=0?__ysmG1.getClips().findIndex(c=>c.clip.name==='walk'):0); s.dispatchEvent(new Event('change'))})()");
    await wait(1100);
    await shot("g1-1440-walk-mid.png");
    result.afterSwitch = await evaluate("({selected:__ysmG1.diagnostics.selected,time:__ysmG1.getTime(),frames:__ysmG1.diagnostics.rafFrames})");
    // Narrow viewport, same live model.
    await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }, session);
    await wait(500);
    await shot("g1-390-walk.png");
    result.narrow = await evaluate("({sw:document.documentElement.scrollWidth,cw:document.documentElement.clientWidth,sh:document.documentElement.scrollHeight,ch:document.documentElement.clientHeight})");
    // Put this page in the background and ensure playback stops scheduling frames.
    const otherTab = await send("Target.createTarget", { url: "about:blank" });
    await send("Target.activateTarget", { targetId: otherTab.targetId });
    await wait(300);
    const hidden0 = await evaluate("__ysmG1.diagnostics.rafFrames");
    await wait(600);
    result.hidden = { rafDelta: (await evaluate("__ysmG1.diagnostics.rafFrames")) - hidden0, hidden: await evaluate("document.hidden") };
    await send("Target.activateTarget", { targetId });
    result.final = await evaluate("__ysmG1.diagnostics");
  }
} catch (error) {
  result.errors.push(String(error?.stack ?? error));
} finally {
  result.console = events.map((e) => e.method === "Runtime.consoleAPICalled"
    ? `${e.params.type}: ${e.params.args.map((a) => a.value ?? a.description ?? "").join(" ")}`
    : e.method === "Log.entryAdded" ? `${e.params.entry.level}: ${e.params.entry.text}` : JSON.stringify(e.params.exceptionDetails).slice(0, 500));
  try { await send("Browser.close"); } catch {}
  ws.close();
  await sleep(600);
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
}
fs.writeFileSync(path.join(out, "g1-result.json"), JSON.stringify(result, null, 2));
process.stdout.write(JSON.stringify(result, null, 2) + "\n");
process.exit(result.errors.length || result.ready !== "ready" ? 1 : 0);
