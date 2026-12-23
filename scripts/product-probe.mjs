// Standalone product-entry smoke test, including a second load to verify the versioned decode cache.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "docs", "g4-artifacts");
const edge = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const port = 9344;
const sample = process.argv[2] ?? "大肥鱼.ysm";
const url = `http://127.0.0.1:5178/index.html?src=${encodeURIComponent("/__g2/sample/" + encodeURIComponent(sample))}`;
fs.mkdirSync(out, { recursive: true });
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ysm-product-edge-"));
const browser = spawn(edge, ["--headless=new", "--disable-gpu", "--enable-unsafe-swiftshader", `--remote-debugging-port=${port}`, "--remote-allow-origins=*", `--user-data-dir=${profile}`, "--window-size=1440,1000", "--no-first-run", "about:blank"], { detached: false, stdio: "ignore" });
process.on("exit", () => { try { browser.kill(); } catch {} });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitJson(target) { for (let i = 0; i < 60; i++) { try { const r = await fetch(target); if (r.ok) return r.json(); } catch {} await sleep(200); } throw new Error("CDP unavailable"); }
const version = await waitJson(`http://127.0.0.1:${port}/json/version`);
const ws = new WebSocket(version.webSocketDebuggerUrl);
await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
let seq = 0; const pending = new Map(); const events = [];
ws.onmessage = (event) => { const m = JSON.parse(event.data); if (m.id) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); } else events.push(m); };
const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => { const id = ++seq; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); });
const result = { errors: [] };
let session;
try {
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  await send("Target.activateTarget", { targetId });
  session = (await send("Target.attachToTarget", { targetId, flatten: true })).sessionId;
  for (const method of ["Page.enable", "Runtime.enable", "Log.enable"]) await send(method, {}, session);
  await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false }, session);
  const evaluate = async (expression) => { const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, session); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r.result.value; };
  const waitState = async () => { let state = ""; for (let i = 0; i < 300; i++) { try { state = await evaluate("document.documentElement.dataset.studio || ''"); if (state === "ready" || state === "error") break; } catch {} await sleep(100); } return state; };
  await send("Page.navigate", { url }, session);
  result.state = await waitState();
  result.status = await evaluate("document.getElementById('status').textContent");
  result.diag = await evaluate("window.__ysmStudio ? JSON.parse(JSON.stringify({diagnostics:__ysmStudio.diagnostics,snapshot:__ysmStudio.scene.getDebugSnapshot()})) : null");
  if (result.state === "ready") {
    await sleep(900);
    const screenshot = await send("Page.captureScreenshot", { format: "png", fromSurface: true }, session);
    fs.writeFileSync(path.join(out, "product-dafeiyu-1440.png"), Buffer.from(screenshot.data, "base64"));
    result.after = await evaluate("JSON.parse(JSON.stringify(__ysmStudio.scene.getDebugSnapshot()))");
    result.firstCache = await evaluate("JSON.parse(JSON.stringify(__ysmStudio.diagnostics.cache))");
    result.firstTiming = await evaluate("({navigation:performance.getEntriesByType('navigation')[0]?.duration,load:performance.now()})");
    await evaluate("__ysmStudio.dispose()");
    await send("Page.navigate", { url }, session);
    await sleep(300);
    result.secondState = await waitState();
    result.second = await evaluate("window.__ysmStudio ? JSON.parse(JSON.stringify({cache:__ysmStudio.diagnostics.cache,decode:__ysmStudio.diagnostics.decode,timing:{load:performance.now()}})) : null");
    if (result.secondState === "ready") await evaluate("__ysmStudio.dispose()");
  }
} catch (error) { result.errors.push(String(error?.stack ?? error)); }
finally {
  result.console = events.filter((m) => ["Runtime.exceptionThrown", "Runtime.consoleAPICalled", "Log.entryAdded"].includes(m.method)).map((m) => m.method === "Runtime.consoleAPICalled" ? `${m.params.type}: ${m.params.args.map((a) => a.value ?? a.description ?? "").join(" ")}` : m.method === "Log.entryAdded" ? `${m.params.entry.level}: ${m.params.entry.text}` : JSON.stringify(m.params.exceptionDetails).slice(0, 300));
  try { await send("Browser.close"); } catch {} ws.close(); await sleep(500); try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
}
if (!result.errors.length && !(result.state === "ready" && result.firstCache?.hit === false && result.firstCache?.stored === true && result.secondState === "ready" && result.second?.cache?.hit === true && result.second?.cache?.stored === true)) result.errors.push("product/cache assertions failed");
fs.writeFileSync(path.join(out, "product-smoke.json"), JSON.stringify(result, null, 2));
console.log(JSON.stringify({ state: result.state, runtime: result.diag?.diagnostics?.runtimeVersion, firstCache: result.firstCache, secondState: result.secondState, secondCache: result.second?.cache, secondDecode: result.second?.decode, errors: result.errors, console: result.console?.filter((line) => !line.includes("vite") && !line.includes("ReadPixels")) }, null, 2));
process.exit(result.errors.length ? 1 : 0);
