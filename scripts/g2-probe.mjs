// Reproducible G2 browser probe. Requires `npm run dev` on 127.0.0.1:5178.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "docs", "g2-artifacts");
const edge = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const base = "http://127.0.0.1:5178";
const port = 9342;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ysm-g2-edge-"));
fs.mkdirSync(out, { recursive: true });
const browser = spawn(edge, [
  "--headless=new", "--disable-gpu", "--enable-unsafe-swiftshader", `--remote-debugging-port=${port}`,
  "--remote-allow-origins=*", `--user-data-dir=${profile}`, "--window-size=1440,1000",
  "--no-first-run", "--hide-scrollbars", "about:blank",
], { detached: false, stdio: "ignore" });
process.on("exit", () => { try { browser.kill(); } catch {} });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitJson(url) {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(url); if (r.ok) return await r.json(); } catch {}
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
ws.onmessage = (event) => {
  const message = JSON.parse(event.data);
  if (message.id) {
    const entry = pending.get(message.id); pending.delete(message.id);
    message.error ? entry.reject(new Error(JSON.stringify(message.error))) : entry.resolve(message.result);
  } else if (["Runtime.exceptionThrown", "Runtime.consoleAPICalled", "Log.entryAdded"].includes(message.method)) events.push(message);
};
const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
  const id = ++seq; pending.set(id, { resolve, reject });
  ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
});

const cases = [
  { name: "小鎖那.ysm", key: "xiaosuona" }, { name: "大肥鱼.ysm", key: "dafeiyu" },
  { name: "初音.ysm", key: "miku" }, { name: "魔女之旅.伊蕾娜 v1.3.ysm", key: "elaina" },
];
const result = { errors: [], url: base, screenshots: [], samples: {}, rawMiku: null, compare: null, perf: {}, errorsTest: {} };
let session;
let evaluate;
try {
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  await send("Target.activateTarget", { targetId });
  session = (await send("Target.attachToTarget", { targetId, flatten: true })).sessionId;
  await send("Page.enable", {}, session);
  await send("Runtime.enable", {}, session);
  await send("Log.enable", {}, session);
  await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false }, session);
  evaluate = async (expression) => {
    const response = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, session);
    if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text);
    return response.result.value;
  };
  const waitFor = async (expression, timeout = 40000) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      try { if (await evaluate(expression)) return true; } catch {}
      await sleep(100);
    }
    throw new Error(`timeout waiting for ${expression}`);
  };
  const shot = async (name) => {
    const response = await send("Page.captureScreenshot", { format: "png", fromSurface: true }, session);
    const file = path.join(out, name); fs.writeFileSync(file, Buffer.from(response.data, "base64")); result.screenshots.push(file);
  };
  const diag = () => evaluate("JSON.parse(JSON.stringify(__ysmG2.diagnostics))");
  const waitG2 = async (name) => {
    try { await waitFor(`document.documentElement.dataset.g2 === 'ready' && __ysmG2.diagnostics.input?.name === ${JSON.stringify(name)}`); }
    catch (error) {
      const state = await evaluate("JSON.stringify({dataset:document.documentElement.dataset.g2,status:document.getElementById('status')?.textContent,diag:window.__ysmG2?.diagnostics})").catch((failure) => String(failure));
      throw new Error(`${error.message}; state=${state}`);
    }
  };

  await send("Page.navigate", { url: `${base}/g2.html?sample=${encodeURIComponent(cases[0].name)}` }, session);
  await waitG2(cases[0].name);
  for (let i = 0; i < cases.length; i++) {
    const item = cases[i];
    if (i > 0) {
      await evaluate(`(()=>{const s=document.getElementById('sample');s.value=${JSON.stringify(item.name)};s.dispatchEvent(new Event('change',{bubbles:true}))})()`);
      await waitG2(item.name);
    }
    const playback = await evaluate(`new Promise(resolve=>{const s=__ysmG2.scene,f=s.diagnostics.rafFrames,t=s.getTime(),p=s.isPlaying();const n=performance.now();setTimeout(()=>resolve({frames:s.diagnostics.rafFrames-f,ms:performance.now()-n,timeDelta:s.getTime()-t,playing:p}),900)})`);
    await shot(`g2-${item.key}-1440-playing.png`);
    const pause = await evaluate(`new Promise(resolve=>{const s=__ysmG2.scene;if(s.isPlaying())document.getElementById('play').click();setTimeout(()=>{const f=s.diagnostics.rafFrames;setTimeout(()=>resolve({rafDelta:s.diagnostics.rafFrames-f,time:s.getTime(),playing:s.isPlaying()}),700)},150)})`);
    const diagnostics = await diag();
    result.samples[item.key] = { playback, pause, diagnostics };
    if (item.key === "miku") {
      await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }, session);
      await sleep(350);
      await shot("g2-miku-390-paused.png");
      result.perf.narrow = await evaluate("({scrollWidth:document.documentElement.scrollWidth,clientWidth:document.documentElement.clientWidth,scrollHeight:document.documentElement.scrollHeight,innerHeight:innerHeight})");
      await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false }, session);
      await sleep(300);
    }
  }

  await evaluate("__ysmG2.loadSample('初音.ysm')");
  await waitG2("初音.ysm");
  const prepareComparison = `(()=>{const s=__ysmG2.scene;const idx=s.getClips().findIndex(c=>c.clip.name==='idle');s.select(idx);if(s.isPlaying())document.getElementById('play').click();const t=document.getElementById('time');t.value='0';t.dispatchEvent(new Event('input'));const css=document.createElement('style');css.textContent='.controls,.hud{display:none!important}';document.head.append(css);s.resetCamera();return {idx,playing:s.isPlaying(),time:s.getTime()}})()`;
  result.compare = { encrypted: { setup: await evaluate(prepareComparison) } };
  await sleep(500);
  result.compare.encrypted.paused = await evaluate("new Promise(resolve=>{const s=__ysmG2.scene,f=s.diagnostics.rafFrames;setTimeout(()=>resolve({playing:s.isPlaying(),time:s.getTime(),frameDelta:s.diagnostics.rafFrames-f}),500)})");
  result.compare.encrypted.diagnostics = await diag();
  const encryptedShot = path.join(out, "g2-miku-ysm-1440-idle-t0.png");
  await shot(path.basename(encryptedShot));

  await send("Page.navigate", { url: `${base}/g1.html` }, session);
  await waitFor("document.documentElement.dataset.g1 === 'ready'");
  result.compare.raw = { setup: await evaluate(`(()=>{const s=__ysmG1;const idx=s.getClips().findIndex(c=>c.clip.name==='idle');s.select(idx);if(s.isPlaying())document.getElementById('play').click();const t=document.getElementById('time');t.value='0';t.dispatchEvent(new Event('input'));const css=document.createElement('style');css.textContent='.controls,.hud{display:none!important}';document.head.append(css);s.resetCamera();return {idx,playing:s.isPlaying(),time:s.getTime()}})()`) };
  await sleep(500);
  result.compare.raw.diagnostics = await evaluate("JSON.parse(JSON.stringify(__ysmG1.diagnostics))");
  const rawShot = path.join(out, "g2-miku-raw-1440-idle-t0.png");
  await shot(path.basename(rawShot));
  result.rawMiku = { diagnostics: result.compare.raw.diagnostics };

  const py = [
    "from PIL import Image,ImageChops", "import sys,json",
    "a=Image.open(sys.argv[1]).convert('RGB'); b=Image.open(sys.argv[2]).convert('RGB')",
    "d=ImageChops.difference(a,b); px=list(d.getdata()); n=sum(1 for p in px if p!=(0,0,0))",
    "d.point(lambda v:min(255,v*4)).save(sys.argv[3])",
    "print(json.dumps({'size':a.size,'sameSize':a.size==b.size,'changedPixels':n,'totalPixels':len(px),'bbox':d.getbbox()}))",
  ].join("\n");
  const diff = spawnSync("python", ["-c", py, rawShot, encryptedShot, path.join(out, "g2-miku-1440-diff-x4.png")], { encoding: "utf8" });
  if (diff.status !== 0) throw new Error(`pixel diff failed: ${diff.stderr}`);
  result.compare.pixelDiff = JSON.parse(diff.stdout.trim());

  await send("Page.navigate", { url: `${base}/g2.html?sample=${encodeURIComponent("初音.ysm")}` }, session);
  await waitG2("初音.ysm");
  await evaluate("(()=>{if(__ysmG2.scene.isPlaying())document.getElementById('play').click();return __ysmG2.scene.isPlaying()})()");
  await sleep(700);
  result.perf.heartbeat = await evaluate(`(async()=>{const bytes=new Uint8Array(await (await fetch('/__g2/sample/'+encodeURIComponent('初音.ysm'))).arrayBuffer());const appBefore=__ysmG2.scene.diagnostics.rafFrames;let active=true,ticks=0,maxGap=0,last=0,frameId=0;const tick=(now)=>{if(!active)return;if(last)maxGap=Math.max(maxGap,now-last);last=now;ticks++;frameId=requestAnimationFrame(tick)};frameId=requestAnimationFrame(tick);await new Promise(r=>requestAnimationFrame(r));const t=performance.now();const r=await __ysmG2.decoder.decode(bytes);await new Promise(r=>setTimeout(r,120));active=false;cancelAnimationFrame(frameId);return {ticks,maxGapMs:maxGap,elapsedMs:performance.now()-t,decodeMs:r.decodeMs,files:r.files.length,workerCreations:__ysmG2.decoder.workerCreations,appFramesDuring:__ysmG2.scene.diagnostics.rafFrames-appBefore,playing:__ysmG2.scene.isPlaying()}})()`);
  const sampleBytes = await evaluate("fetch('/__g2/sample/'+encodeURIComponent('初音.ysm')).then(r=>r.arrayBuffer()).then(b=>b.byteLength)");
  result.perf.sampleBytes = sampleBytes;
  await evaluate("__ysmG2.loadSample('初音.ysm')");
  await waitG2("初音.ysm");
  result.perf.reusedWorker = await evaluate("({created:__ysmG2.decoder.workerCreations,terminated:__ysmG2.decoder.workerTerminations})");

  const failure = async (label, bytesExpression) => evaluate(`(async()=>{const ok=await __ysmG2.loadBytes(${bytesExpression},${JSON.stringify(label)});const d=JSON.parse(JSON.stringify(__ysmG2.diagnostics));return {ok,phase:d.phase,error:d.error,status:document.getElementById('status').textContent,input:d.input,created:__ysmG2.decoder.workerCreations,terminated:__ysmG2.decoder.workerTerminations,sceneBones:d.scene.sceneBones}})()`);
  result.errorsTest.empty = await failure("empty.ysm", "new Uint8Array(0)");
  result.errorsTest.invalid = await failure("invalid.ysm", "new TextEncoder().encode('not a ysm file')");
  result.errorsTest.truncated = await evaluate(`(async()=>{const b=new Uint8Array(await (await fetch('/__g2/sample/'+encodeURIComponent('初音.ysm'))).arrayBuffer());return await (async()=>{const ok=await __ysmG2.loadBytes(b.slice(0,128),'truncated.ysm');const d=JSON.parse(JSON.stringify(__ysmG2.diagnostics));return {ok,phase:d.phase,error:d.error,status:document.getElementById('status').textContent,created:__ysmG2.decoder.workerCreations,terminated:__ysmG2.decoder.workerTerminations}})()})()`);
  result.errorsTest.recovered = await evaluate("__ysmG2.loadSample('小鎖那.ysm')");
  await waitG2("小鎖那.ysm");
  result.errorsTest.afterRecovery = await evaluate("({created:__ysmG2.decoder.workerCreations,terminated:__ysmG2.decoder.workerTerminations,sceneBones:__ysmG2.scene.diagnostics.sceneBones})");
  const documentNode = await send("DOM.getDocument", { depth: 1 }, session);
  const fileNode = await send("DOM.querySelector", { nodeId: documentNode.root.nodeId, selector: "#file" }, session);
  await send("DOM.setFileInputFiles", { nodeId: fileNode.nodeId, files: ["D:\\Minecraft\\个人YSM\\大肥鱼.ysm"] }, session);
  await waitFor("document.documentElement.dataset.g2 === 'ready' && __ysmG2.diagnostics.input?.name === '大肥鱼.ysm'");
  result.errorsTest.fileInput = await evaluate("({name:__ysmG2.diagnostics.input.name,bytes:__ysmG2.diagnostics.input.bytes,sceneBones:__ysmG2.scene.diagnostics.sceneBones,status:document.getElementById('status').textContent})");
  result.perf.dispose = await evaluate("(()=>{__ysmG2.dispose();return {created:__ysmG2.decoder.workerCreations,terminated:__ysmG2.decoder.workerTerminations,workerAlive:__ysmG2.decoder.workerCreations>__ysmG2.decoder.workerTerminations}})()");
} catch (error) {
  result.errors.push(String(error?.stack ?? error));
} finally {
  result.console = events.map((event) => event.method === "Runtime.consoleAPICalled"
    ? `${event.params.type}: ${event.params.args.map((arg) => arg.value ?? arg.description ?? "").join(" ")}`
    : event.method === "Log.entryAdded" ? `${event.params.entry.level}: ${event.params.entry.text}`
      : JSON.stringify(event.params.exceptionDetails).slice(0, 500));
  try { await send("Browser.close"); } catch {}
  ws.close(); await sleep(600);
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
}
if (!result.errors.length) {
  const failed = [];
  for (const [key, value] of Object.entries(result.samples)) {
    const d = value.diagnostics, s = d.scene;
    if (d.phase !== "ready" || !d.decode || !d.project || s.errors.length || !value.playback.playing
      || value.playback.frames < 1 || value.playback.timeDelta <= 0 || value.pause.playing || value.pause.rafDelta !== 0
      || d.worker.created !== 1 || d.worker.alive !== true) failed.push(`sample ${key}`);
  }
  const enc = result.compare?.encrypted?.diagnostics?.scene, raw = result.compare?.raw?.diagnostics;
  const pixels = result.compare?.pixelDiff;
  if (!enc || !raw || JSON.stringify(enc.geometry) !== JSON.stringify(raw.geometry)
    || enc.meshes !== raw.meshes || enc.triangles !== raw.triangles
    || JSON.stringify(enc.textures) !== JSON.stringify(raw.textures)
    || enc.clips.length !== raw.clips.length || result.compare.encrypted.paused.playing
    || result.compare.encrypted.paused.time !== 0 || result.compare.encrypted.paused.frameDelta !== 0
    || !pixels?.sameSize || pixels.changedPixels >= pixels.totalPixels * 0.005) failed.push("miku raw/encrypted comparison");
  if (result.perf.narrow.scrollWidth !== result.perf.narrow.clientWidth
    || result.perf.heartbeat.ticks < 1 || result.perf.heartbeat.maxGapMs > 50
    || result.perf.heartbeat.appFramesDuring !== 0 || result.perf.reusedWorker.created !== 1
    || result.perf.reusedWorker.terminated !== 0 || result.perf.dispose.workerAlive) failed.push("worker/performance");
  const errors = result.errorsTest;
  if (!(errors.empty.ok === false && errors.empty.error?.includes("empty"))
    || !(errors.invalid.ok === false && errors.invalid.error?.includes("no output"))
    || !(errors.truncated.ok === false && errors.truncated.error?.includes("no output"))
    || errors.truncated.status?.includes("正在") === true
    || errors.recovered !== true || errors.afterRecovery.sceneBones !== 219
    || errors.fileInput.bytes !== 1481332 || errors.fileInput.sceneBones !== 290) failed.push("error/file-input checks");
  if (failed.length) result.errors.push(`probe assertions failed: ${failed.join(", ")}`);
}
fs.writeFileSync(path.join(out, "g2-result.json"), JSON.stringify(result, null, 2));
const sampleSummary = Object.fromEntries(Object.entries(result.samples).map(([key, value]) => [key, {
  decodeMs: value.diagnostics.decode?.decodeMs, totalMs: value.diagnostics.decode?.totalMs,
  geometry: value.diagnostics.scene.geometry, specBones: value.diagnostics.scene.specBones,
  meshes: value.diagnostics.scene.meshes, triangles: value.diagnostics.scene.triangles,
  textures: value.diagnostics.scene.textures, clips: value.diagnostics.scene.clips.length, pause: value.pause,
}]));
process.stdout.write(JSON.stringify({ errors: result.errors, sampleSummary, compare: result.compare && {
  encrypted: result.compare.encrypted.diagnostics.scene, raw: result.compare.raw.diagnostics, pixelDiff: result.compare.pixelDiff,
}, perf: result.perf, errorsTest: result.errorsTest }, null, 2) + "\n");
process.exit(result.errors.length ? 1 : 0);
