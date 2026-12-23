// Reproducible G3 browser probe. Requires `npm run dev` on 127.0.0.1:5178.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "docs", "g3-artifacts");
const edge = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const base = "http://127.0.0.1:5178", port = 9343;
fs.mkdirSync(out, { recursive: true });
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ysm-g3-edge-"));
const browser = spawn(edge, ["--headless=new", "--disable-gpu", "--enable-unsafe-swiftshader", `--remote-debugging-port=${port}`, "--remote-allow-origins=*", `--user-data-dir=${profile}`, "--window-size=1440,1000", "--no-first-run", "--hide-scrollbars", "about:blank"], { detached: false, stdio: "ignore" });
process.on("exit", () => { try { browser.kill(); } catch {} });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitJson(url) { for (let i = 0; i < 60; i++) { try { const r = await fetch(url); if (r.ok) return await r.json(); } catch {} await sleep(200); } throw new Error(`CDP endpoint unavailable: ${url}`); }
const version = await waitJson(`http://127.0.0.1:${port}/json/version`);
const ws = new WebSocket(version.webSocketDebuggerUrl);
await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
let seq = 0; const pending = new Map(); const events = [];
ws.onmessage = (event) => { const m = JSON.parse(event.data); if (m.id) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); } else if (["Runtime.exceptionThrown", "Runtime.consoleAPICalled", "Log.entryAdded"].includes(m.method)) events.push(m); };
const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => { const id = ++seq; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); });
const result = { errors: [], screenshots: [] };
let session, evaluate, targetId;
const shot = async (name) => { const r = await send("Page.captureScreenshot", { format: "png", fromSurface: true }, session); fs.writeFileSync(path.join(out, name), Buffer.from(r.data, "base64")); result.screenshots.push(name); };
const waitReady = async (name) => { for (let i = 0; i < 400; i++) { try { const ok = await evaluate(`document.documentElement.dataset.g3 === 'ready' && __ysmG3.diagnostics.input?.name === ${JSON.stringify(name)}`); if (ok) return; } catch {} await sleep(100); } throw new Error(`timeout loading ${name}`); };
const snapshot = () => evaluate("JSON.parse(JSON.stringify(__ysmG3.scene.getDebugSnapshot()))");
const diag = () => evaluate("JSON.parse(JSON.stringify(__ysmG3.diagnostics))");
const vis = (names) => evaluate(`Object.fromEntries(${JSON.stringify(names)}.map(n=>[n,__ysmG3.scene.getBoneVisibility(n)]))`);
const radio = (field, index) => evaluate(`(()=>{const inputs=document.querySelector('[data-field="${field}"]').querySelectorAll('input[type=radio]');inputs[${index}].click();return inputs[${index}].checked})()`);
const checkbox = (field) => evaluate(`(()=>{const input=document.querySelector('[data-field="${field}"] input[type=checkbox]');input.click();return input.checked})()`);
const range = (field, value) => evaluate(`(()=>{const input=document.querySelector('[data-field="${field}"] input[type=range]');input.value='${value}';input.dispatchEvent(new Event('input',{bubbles:true}));return input.value})()`);
try {
  const created = await send("Target.createTarget", { url: "about:blank" }); targetId = created.targetId;
  await send("Target.activateTarget", { targetId });
  session = (await send("Target.attachToTarget", { targetId, flatten: true })).sessionId;
  await send("Page.enable", {}, session); await send("Runtime.enable", {}, session); await send("Log.enable", {}, session);
  await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false }, session);
  evaluate = async (expression) => { const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, session); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r.result.value; };
  await send("Page.navigate", { url: `${base}/g3.html?sample=${encodeURIComponent("大肥鱼.ysm")}` }, session);
  await waitReady("大肥鱼.ysm");
  await sleep(900);
  result.dafeiyu = { diagnostics: await diag(), initialUi: await evaluate("({actions:[...document.querySelectorAll('.action')].map(b=>({text:b.textContent,pressed:b.getAttribute('aria-pressed')})),groups:[...document.querySelectorAll('.action-group h3')].map(h=>h.textContent),fields:[...document.querySelectorAll('[data-field]')].map(e=>e.dataset.field),actionCount:document.getElementById('action-count').textContent,lookCount:document.getElementById('look-count').textContent,textureHidden:document.getElementById('texture-wrap').hidden})") };
  await shot("g3-dafeiyu-1440-idle.png");
  result.dafeiyu.play = await evaluate("new Promise(resolve=>{const s=__ysmG3.scene,f=s.diagnostics.rafFrames,t=s.getTime(),p=s.isPlaying(),n=performance.now();setTimeout(()=>resolve({frames:s.diagnostics.rafFrames-f,ms:performance.now()-n,timeDelta:s.getTime()-t,playing:p}),900)})");
  await evaluate("document.getElementById('play').click()");
  await sleep(180);
  result.dafeiyu.pause = await evaluate("new Promise(resolve=>{const s=__ysmG3.scene,f=s.diagnostics.rafFrames;setTimeout(()=>resolve({rafDelta:s.diagnostics.rafFrames-f,playing:s.isPlaying(),time:s.getTime()}),650)})");
  await evaluate("(()=>{const p=document.getElementById('progress');p.value='0.4';p.dispatchEvent(new Event('input',{bubbles:true}));})()");
  await sleep(100);
  result.dafeiyu.scrub = await snapshot();
  await evaluate("(()=>{const s=document.getElementById('speed');s.value='2';s.dispatchEvent(new Event('change',{bubbles:true}));const l=document.getElementById('loop');if(l.checked)l.click();const p=document.getElementById('progress');p.value='0';p.dispatchEvent(new Event('input',{bubbles:true}));document.getElementById('play').click();})()");
  await sleep(1000);
  result.dafeiyu.speedPlay = await snapshot();
  await evaluate("(()=>{const s=document.getElementById('speed');s.value='1';s.dispatchEvent(new Event('change',{bubbles:true}));const l=document.getElementById('loop');if(!l.checked)l.click();const p=document.getElementById('progress');p.value='0.2';p.dispatchEvent(new Event('input',{bubbles:true}));document.getElementById('play').click();})()");
  await sleep(350);
  result.dafeiyu.loopResume = await snapshot();
  await evaluate("if(__ysmG3.scene.isPlaying())document.getElementById('play').click()");

  // Every declared mouth radio value must select exactly its own mouth bone.
  const mouthChecks = [];
  for (let index = 0; index < 7; index++) {
    await radio("v.roaming.dfy_mouth", index);
    const s = await snapshot();
    const names = ["Mouth1", "Mouth2", "Mouth3", "Mouth4", "Mouth5", "Mouth6", "Mouth7", "Mouth8"];
    const actual = await vis(names);
    mouthChecks.push({ index, jm: s.variables["variable.jm"], visible: names.filter((name) => actual[name]), actual });
  }
  result.dafeiyu.mouthChecks = mouthChecks;
  await radio("v.roaming.dfy_mouth", 1);
  result.dafeiyu.glass = { before: await vis(["Glass1", "Glass2"]), checked: await checkbox("v.roaming.dfy_glass"), after: await vis(["Glass1", "Glass2"]) };
  result.dafeiyu.pixel = { checked: await checkbox("v.roaming.dfy_pixel"), after: await vis(["Glass1", "Glass2"]) };
  await checkbox("v.roaming.dfy_glass"); await checkbox("v.roaming.dfy_pixel");
  result.dafeiyu.blush = { checked: await checkbox("v.roaming.dfy_blush"), after: await vis(["FaceFx1"]) };
  result.dafeiyu.pot = { checked: await checkbox("v.roaming.dfy_pot"), after: await vis(["guo", "hat"]) };
  await checkbox("v.roaming.dfy_pot");
  result.dafeiyu.tail = { checked: await checkbox("v.roaming.wb"), after: await vis(["weiba2"]) };
  await checkbox("v.roaming.wb");
  result.dafeiyu.face = { before: await evaluate("__ysmG3.scene.player.bones.get('Head').position.y"), checked: await checkbox("v.roaming.dfy_face"), after: await evaluate("__ysmG3.scene.player.bones.get('Head').position.y") };
  await checkbox("v.roaming.dfy_face");
  result.dafeiyu.bare = { before: await evaluate("__ysmG3.scene.player.bones.get('RxRoot').position.y"), checked: await checkbox("v.roaming.dfy_bare"), after: await evaluate("__ysmG3.scene.player.bones.get('RxRoot').position.y") };
  await checkbox("v.roaming.dfy_bare");
  await radio("v.roaming.dfy_sticker", 4);
  result.dafeiyu.sticker = { snapshot: await snapshot(), visibility: await vis(["bq1", "bq2", "bq3", "bq4", "bq5", "bq6", "bq7", "bq8", "bq9"]) };
  result.dafeiyu.crash = { checked: await checkbox("v.roaming.dfy_crash"), after: await vis(["Mouth8"]), jc: (await snapshot()).variables["variable.jc"] };
  await checkbox("v.roaming.dfy_crash");
  await range("v.roaming.dfy_eye_l", 100);
  result.dafeiyu.eyeRange = { variable: (await snapshot()).variables["variable.roaming.dfy_eye_l"], derivedJl: (await snapshot()).variables["variable.jl"], browVisible: (await vis(["LeftEyebrowDown"])).LeftEyebrowDown };
  await radio("v.roaming.dfy_eye_rst", 0);
  result.dafeiyu.eyeReset = { varL: (await snapshot()).variables["variable.roaming.dfy_eye_l"], jl: (await snapshot()).variables["variable.jl"] };
  await range("v.roaming.dfy_head", 0.5);
  result.dafeiyu.headRange = { value: (await snapshot()).variables["variable.roaming.dfy_head"], scaleX: await evaluate("__ysmG3.scene.player.bones.get('MHead').scale.x") };
  await range("v.roaming.dfy_head", 0);
  await range("v.roaming.dfy_size", 1.5);
  result.dafeiyu.sizeRange = { value: (await snapshot()).variables["variable.roaming.dfy_size"], initial: (await diag()).scene ? 1 : 0 };
  await range("v.roaming.dfy_size", 1);

  // Configured look: mouth 惊吓, glasses, blush, sticker #4.
  await radio("v.roaming.dfy_mouth", 1); await checkbox("v.roaming.dfy_glass"); await checkbox("v.roaming.dfy_blush");
  await shot("g3-dafeiyu-1440-configured.png");
  result.dafeiyu.configured = await snapshot();

  // Reset through model-declared radio statements, then exercise real action buttons.
  await evaluate("(()=>{for(const f of ['v.roaming.dfy_glass','v.roaming.dfy_blush']){const i=document.querySelector('[data-field=\"'+f+'\"] input:checked');if(i)i.click()}const b=[...document.querySelectorAll('.action')].find(x=>x.textContent==='戳！戳！');b.click()})()");
  result.dafeiyu.blendStart = await evaluate("(()=>{const p=__ysmG3.scene.player;return {duration:p.blendDuration,elapsed:p.blendElapsed,active:p.blendFrom!==null}})()");
  await sleep(50);
  result.dafeiyu.blendMid = await evaluate("(()=>{const p=__ysmG3.scene.player;return {duration:p.blendDuration,elapsed:p.blendElapsed,active:p.blendFrom!==null}})()");
  await sleep(700);
  result.dafeiyu.extraAction = { ...(await snapshot()), blendActive: await evaluate("__ysmG3.scene.player.blendFrom!==null") };
  await shot("g3-dafeiyu-1440-extra.png");
  await evaluate("(()=>{[...document.querySelectorAll('.action')].find(x=>x.textContent==='待机').click()})()");
  await sleep(260);
  result.dafeiyu.backToIdle = { snapshot: await snapshot(), visibility: await vis(["Mouth1", "Mouth2", "Mouth3", "Glass1", "FaceFx1", "bq4"]), pressed: await evaluate("[...document.querySelectorAll('.action[aria-pressed=\"true\"]')].map(b=>b.textContent)") };
  await radio("v.roaming.dfy_mouth", 0); await radio("v.roaming.dfy_sticker", 0);
  result.dafeiyu.resetFinal = { snapshot: await snapshot(), visibility: await vis(["Mouth1", "Mouth2", "Mouth3", "Glass1", "FaceFx1", "bq4"]) };
  result.dafeiyu.textureVariant = await evaluate(`(()=>{const sc=__ysmG3.scene,project=sc.project,original=project.textures[0];project.textures.push({...original,ref:"textures/variant-b.png"});sc.textures.push(sc.textures[0]);sc.setVariable('v.roaming.dfy_glass',1);sc.setVariable('v.roaming.dfy_mouth',2);const before={index:sc.getCurrentTextureIndex(),action:sc.getCurrentAction()?.id,time:sc.getTime(),glass:sc.getVariable('v.roaming.dfy_glass'),mouth:sc.getVariable('v.roaming.dfy_mouth'),meshes:sc.diagnostics.meshes};const changed=sc.selectTexture(1);const after={index:sc.getCurrentTextureIndex(),ref:sc.diagnostics.textureRef,action:sc.getCurrentAction()?.id,time:sc.getTime(),glass:sc.getVariable('v.roaming.dfy_glass'),mouth:sc.getVariable('v.roaming.dfy_mouth'),glassVisible:sc.getBoneVisibility('Glass1'),mouth3Visible:sc.getBoneVisibility('Mouth3'),meshes:sc.diagnostics.meshes};const restored=sc.selectTexture(0);const back={index:sc.getCurrentTextureIndex(),action:sc.getCurrentAction()?.id,glass:sc.getVariable('v.roaming.dfy_glass'),mouth:sc.getVariable('v.roaming.dfy_mouth')};sc.setVariable('v.roaming.dfy_glass',0);sc.setVariable('v.roaming.dfy_mouth',0);project.textures.splice(1,1);sc.textures.splice(1,1);return {changed,restored,before,after,back}})()`);
  result.dafeiyu.controllerConditional = await evaluate("(()=>{const p=__ysmG3.scene.player;p.setVariable('v.swing_sword',1);p.refresh();const active=p.getActiveControllers().find(c=>c.name==='player.parallel_1');const controls={...p.controls};p.setAction('std:idle');return {...active,controls}})()");
  await evaluate("document.getElementById('play').click()");

  // Hidden page must stop frame scheduling while playing.
  await evaluate("if(!__ysmG3.scene.isPlaying())document.getElementById('play').click()");
  await sleep(250);
  const other = await send("Target.createTarget", { url: "about:blank" });
  await send("Target.activateTarget", { targetId: other.targetId });
  await sleep(250);
  const hidden0 = await evaluate("__ysmG3.scene.diagnostics.rafFrames");
  await sleep(600);
  result.hidden = { rafDelta: (await evaluate("__ysmG3.scene.diagnostics.rafFrames")) - hidden0, hidden: await evaluate("document.hidden") };
  await send("Target.activateTarget", { targetId });
  await evaluate("if(__ysmG3.scene.isPlaying())document.getElementById('play').click()");

  // Light theme, narrow panel, and error-free disposal.
  await evaluate("__ysmG3.setTheme('light')");
  await sleep(200); await shot("g3-dafeiyu-1440-light.png");
  await evaluate("__ysmG3.setTheme('dark')");
  await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }, session);
  await sleep(350); await shot("g3-dafeiyu-390.png");
  result.layout = await evaluate("(()=>{const p=document.getElementById('panel'),r=p.getBoundingClientRect(),visible=[...document.querySelectorAll('button,select')].filter(e=>{const b=e.getBoundingClientRect();return b.width>0&&b.height>0});return {sw:document.documentElement.scrollWidth,cw:document.documentElement.clientWidth,sh:document.documentElement.scrollHeight,ch:document.documentElement.clientHeight,panel:{x:r.x,y:r.y,w:r.width,h:r.height,scrollWidth:p.scrollWidth,clientWidth:p.clientWidth},minControlHeight:Math.min(...visible.map(e=>e.getBoundingClientRect().height))}})()");
  result.layout.panelToggle = await evaluate("(()=>{const t=document.getElementById('panel-toggle'),p=document.getElementById('panel');t.click();const closed=p.hidden;t.click();return closed&&!p.hidden})()");
  await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false }, session);

  // Controller coverage: Elaina's ear-type form switches player.parallel_4 state/clip.
  const elaina = "魔女之旅.伊蕾娜 v1.3.ysm";
  result.elaina = { loaded: await evaluate(`__ysmG3.loadSample(${JSON.stringify(elaina)})`) };
  await waitReady(elaina);
  await evaluate("document.getElementById('play').click()");
  result.elaina.before = await snapshot();
  await radio("v.roaming.eln_ear_type", 1); result.elaina.cat = await snapshot();
  await radio("v.roaming.eln_ear_type", 2); result.elaina.dog = await snapshot();
  await radio("v.roaming.eln_ear_type", 3); result.elaina.fox = await snapshot();
  await shot("g3-elaina-1440.png");
  result.elaina.diagnostics = await diag();

  for (const [name, key] of [["初音.ysm", "miku"], ["小鎖那.ysm", "xiaosuona"]]) {
    result[key] = { loaded: await evaluate(`__ysmG3.loadSample(${JSON.stringify(name)})`) };
    await waitReady(name); await sleep(800); await shot(`g3-${key}-1440.png`);
    result[key].diagnostics = await diag(); result[key].snapshot = await snapshot();
  }
  result.dispose = await evaluate("(()=>{__ysmG3.dispose();return {created:__ysmG3.decoder.workerCreations,terminated:__ysmG3.decoder.workerTerminations}})()");
} catch (error) { result.errors.push(String(error?.stack ?? error)); }
finally {
  result.console = events.map((e) => e.method === "Runtime.consoleAPICalled" ? `${e.params.type}: ${e.params.args.map((a) => a.value ?? a.description ?? "").join(" ")}` : e.method === "Log.entryAdded" ? `${e.params.entry.level}: ${e.params.entry.text}` : JSON.stringify(e.params.exceptionDetails).slice(0, 400));
  try { await send("Browser.close"); } catch {} ws.close(); await sleep(600); try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
}
if (!result.errors.length) {
  const failed = [];
  const d = result.dafeiyu;
  if (!d || d.diagnostics.phase !== "ready") failed.push("dafeiyu load");
  if (d) {
    if (d.initialUi.actions.some((a) => /^(pre_parallel|parallel)/.test(a.text) || /^(pre_parallel|parallel)/i.test(a.text)) || !d.initialUi.actions.some((a) => a.text === "待机" && a.pressed === "true") || !d.initialUi.actions.some((a) => a.text === "戳！戳！")) failed.push("action filter/default");
    if (d.initialUi.fields.length !== 30 || !d.initialUi.textureHidden) failed.push("form/texture inventory");
    if (!d.play.playing || d.play.frames < 1 || d.pause.playing || d.pause.rafDelta !== 0) failed.push("play/pause");
    if (Math.abs(d.scrub.time - 0.4) > 0.02 || d.scrub.playing || !(d.speedPlay.speed === 2 && !d.speedPlay.loop && !d.speedPlay.playing && Math.abs(d.speedPlay.time - d.speedPlay.duration) < 0.03) || !(d.loopResume.playing && d.loopResume.loop && d.loopResume.time > 0.2)) failed.push("scrub/speed/loop");
    if (d.mouthChecks.length !== 7 || d.mouthChecks.some((c) => c.visible.length !== 1 || c.visible[0] !== `Mouth${c.index + 1}`)) failed.push("mouth states");
    if (!(d.glass.checked && d.glass.after.Glass1 && !d.glass.after.Glass2)) failed.push("glass");
    if (!(d.pixel.checked && d.pixel.after.Glass2)) failed.push("pixel glass");
    if (!(d.blush.checked && d.blush.after.FaceFx1)) failed.push("blush");
    if (!(d.pot.checked && d.pot.after.guo && !d.pot.after.hat)) failed.push("pot");
    if (!(d.tail.checked && d.tail.after.weiba2 === false)) failed.push("tail");
    if (!(Math.abs(d.face.before - d.face.after) > 0.01 && Math.abs(d.bare.before - d.bare.after) > 0.01)) failed.push("face/bare transforms");
    if (!d.sticker.visibility.bq4 || Object.entries(d.sticker.visibility).some(([k, v]) => k !== "bq4" && v)) failed.push("sticker");
    if (!(d.crash.checked && d.crash.after.Mouth8 && d.crash.jc === 1)) failed.push("crash");
    if (!(d.eyeRange.variable === 100 && d.eyeRange.derivedJl === 100 && d.eyeReset.varL === 0)) failed.push("eye range/reset");
    if (!(d.headRange.value === 0.5 && Math.abs(d.headRange.scaleX - 1.25) < 0.03)) failed.push("head range");
    if (!(d.extraAction.action?.kind === "extra" && d.extraAction.playing && d.extraAction.time > 0)) failed.push("extra action");
    if (!(d.blendStart.duration === 0.2 && d.blendStart.active === true && d.blendMid.elapsed > 0 && d.blendMid.elapsed < 0.2 && d.extraAction.blendActive === false)) failed.push("blend_transition");
    if (!(d.backToIdle.snapshot.action?.id === "std:idle" && !d.backToIdle.visibility.Mouth1 && d.backToIdle.visibility.Mouth2 && !d.backToIdle.visibility.Glass1 && !d.backToIdle.visibility.FaceFx1 && d.backToIdle.visibility.bq4)) failed.push("config persistence across actions");
    if (!(d.resetFinal.visibility.Mouth1 && !d.resetFinal.visibility.Mouth2 && !d.resetFinal.visibility.bq4 && d.resetFinal.snapshot.action?.id === "std:idle")) failed.push("final form reset");
    if (!(d.controllerConditional?.state === "attack1" && d.controllerConditional?.clip === "sword_idle_attack_01")) failed.push("conditional controller animation");
    if (!(d.textureVariant?.changed && d.textureVariant?.after.index === 1 && d.textureVariant.after.ref === "textures/variant-b.png" && d.textureVariant.after.action === d.textureVariant.before.action && Math.abs(d.textureVariant.after.time - d.textureVariant.before.time) < 0.02 && d.textureVariant.after.glass === 1 && d.textureVariant.after.mouth === 2 && d.textureVariant.after.glassVisible && d.textureVariant.after.mouth3Visible && d.textureVariant.after.meshes === d.textureVariant.before.meshes && d.textureVariant.restored && d.textureVariant.back.index === 0 && d.textureVariant.back.glass === 1 && d.textureVariant.back.mouth === 2)) failed.push("texture variant rebuild state preservation");
    if (!result.hidden.hidden || result.hidden.rafDelta !== 0) failed.push("hidden rAF");
    if (!(result.layout.sw === result.layout.cw && result.layout.minControlHeight >= 44 && result.layout.panel.scrollWidth <= result.layout.panel.clientWidth + 1)) failed.push("responsive layout");
  }
  const controllers = result.elaina;
  if (!controllers || !(controllers.cat.controllers.find((c) => c.name === "player.parallel_4")?.clip === "elnCatEarTwitch" && controllers.dog.controllers.find((c) => c.name === "player.parallel_4")?.clip === "elnDogEarTwitch" && controllers.fox.controllers.find((c) => c.name === "player.parallel_4")?.clip === "elnFoxEarTwitch")) failed.push("controller ear states");
  for (const key of ["elaina", "miku", "xiaosuona"]) if (!result[key]?.loaded || result[key].diagnostics.phase !== "ready" || result[key].diagnostics.scene.errors.length) failed.push(`${key} sample`);
  if (result.dispose.terminated !== result.dispose.created) failed.push("dispose");
  if (failed.length) result.errors.push(`probe assertions failed: ${failed.join(", ")}`);
}
fs.writeFileSync(path.join(out, "g3-result.json"), JSON.stringify(result, null, 2));
process.stdout.write(JSON.stringify({ errors: result.errors, screenshots: result.screenshots, dafeiyu: result.dafeiyu && { play: result.dafeiyu.play, pause: result.dafeiyu.pause, speedPlay: { speed: result.dafeiyu.speedPlay?.speed, loop: result.dafeiyu.speedPlay?.loop, playing: result.dafeiyu.speedPlay?.playing, time: result.dafeiyu.speedPlay?.time, duration: result.dafeiyu.speedPlay?.duration }, loopResume: { playing: result.dafeiyu.loopResume?.playing, loop: result.dafeiyu.loopResume?.loop, time: result.dafeiyu.loopResume?.time }, mouthChecks: result.dafeiyu.mouthChecks?.map((c) => ({ index: c.index, jm: c.jm, visible: c.visible })), glass: result.dafeiyu.glass, pixel: result.dafeiyu.pixel, blush: result.dafeiyu.blush, pot: result.dafeiyu.pot, tail: result.dafeiyu.tail, face: result.dafeiyu.face, bare: result.dafeiyu.bare, sticker: result.dafeiyu.sticker?.visibility, crash: result.dafeiyu.crash, eyeRange: result.dafeiyu.eyeRange, eyeReset: result.dafeiyu.eyeReset, headRange: result.dafeiyu.headRange, extraAction: { action: result.dafeiyu.extraAction?.action, time: result.dafeiyu.extraAction?.time, playing: result.dafeiyu.extraAction?.playing }, backToIdle: result.dafeiyu.backToIdle?.snapshot.action, hidden: result.dafeiyu.hidden }, hidden: result.hidden, layout: result.layout, elaina: result.elaina && { before: result.elaina.before?.controllers, cat: result.elaina.cat?.controllers, dog: result.elaina.dog?.controllers, fox: result.elaina.fox?.controllers }, dispose: result.dispose }, null, 2) + "\n");
process.exit(result.errors.length ? 1 : 0);
