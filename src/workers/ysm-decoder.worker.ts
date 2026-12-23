/// <reference lib="webworker" />
// G2 adapter around OpenYSM/YSMParser's UMD Web build. The MEMFS cleanup and
// error boundaries follow eghrhegpe/ysm-model-manager d74f850 parser-shared.ts;
// loading uses the v0.4.1 callMain entry verified for this vendored release.
import {
  DECODER_PROTOCOL_VERSION,
  type DecodedFile,
  type WorkerRequest,
  type WorkerResponse,
} from "../core/decoder-protocol.ts";

interface MemoryFS {
  readdir(path: string): string[];
  stat(path: string): { mode: number };
  isDir(mode: number): boolean;
  readFile(path: string): Uint8Array;
  writeFile(path: string, data: Uint8Array): void;
  mkdir(path: string): void;
  rmdir(path: string): void;
  unlink(path: string): void;
}

interface ParserModule {
  FS: MemoryFS;
  callMain(args: string[]): number | void;
}

type ParserFactory = (options: Record<string, unknown>) => Promise<ParserModule>;
interface WorkerScope {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(message: WorkerResponse, transfer?: Transferable[]): void;
}

const scope = self as unknown as WorkerScope;
let assets: { scriptUrl: string; wasmUrl: string } | null = null;
let modulePromise: Promise<ParserModule> | null = null;
let tail: Promise<void> = Promise.resolve();

function failText(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

function isFatalWasmError(error: unknown): boolean {
  const obj = error as { name?: string; message?: string } | null;
  const text = `${obj?.name ?? ""} ${obj?.message ?? ""}`;
  return error instanceof WebAssembly.RuntimeError || /abort|trap|out of memory|out of bounds|unreachable/i.test(text);
}

function wipeDir(FS: MemoryFS, dir: string): void {
  try {
    for (const name of FS.readdir(dir)) {
      if (name === "." || name === "..") continue;
      const path = `${dir}/${name}`;
      if (FS.isDir(FS.stat(path).mode)) { wipeDir(FS, path); FS.rmdir(path); }
      else FS.unlink(path);
    }
  } catch { /* absent or partially removed MEMFS directory */ }
}

function ensureDir(FS: MemoryFS, dir: string): void {
  let current = "";
  for (const part of dir.split("/").filter(Boolean)) {
    current += `/${part}`;
    try { FS.mkdir(current); } catch { /* already exists */ }
  }
}

function collectOutputFiles(FS: MemoryFS, root: string): DecodedFile[] {
  const files: DecodedFile[] = [];
  const walk = (dir: string, relative: string): void => {
    for (const name of FS.readdir(dir)) {
      if (name === "." || name === "..") continue;
      const path = `${dir}/${name}`;
      const rel = relative ? `${relative}/${name}` : name;
      if (FS.isDir(FS.stat(path).mode)) walk(path, rel);
      else files.push({ path: rel, bytes: FS.readFile(path) });
    }
  };
  walk(root, "");
  return files;
}

async function getModule(): Promise<ParserModule> {
  if (!assets) throw new Error("decoder worker has not been initialized");
  if (!modulePromise) {
    const { scriptUrl, wasmUrl } = assets;
    modulePromise = (async () => {
      const [scriptResponse, wasmResponse] = await Promise.all([fetch(scriptUrl), fetch(wasmUrl)]);
      if (!scriptResponse.ok) throw new Error(`parser glue fetch failed: HTTP ${scriptResponse.status}`);
      if (!wasmResponse.ok) throw new Error(`WASM fetch failed: HTTP ${wasmResponse.status}`);
      const scriptText = await scriptResponse.text();
      if (!scriptText.includes("YSMParserModule")) throw new Error("parser glue response is not YSMParser");
      // The Web build is a UMD factory; evaluate the local release asset and expose its factory explicitly.
      (0, eval)(`${scriptText}\n;globalThis.YSMParserModule=YSMParserModule;`);
      const factory = (globalThis as unknown as { YSMParserModule?: ParserFactory }).YSMParserModule;
      if (typeof factory !== "function") throw new Error("YSMParser glue did not define YSMParserModule");
      const wasmBytes = await wasmResponse.arrayBuffer();
      if (wasmBytes.byteLength < 8 || new DataView(wasmBytes).getUint32(0, true) !== 0x6d736100) {
        throw new Error("WASM fetch returned an invalid binary");
      }
      const compiled = await WebAssembly.compile(wasmBytes);
      return factory({
        noInitialRun: true,
        instantiateWasm(info: WebAssembly.Imports, receive: (instance: WebAssembly.Instance, module: WebAssembly.Module) => void) {
          WebAssembly.instantiate(compiled, info)
            .then((instance) => receive(instance, compiled))
            .catch(() => { /* compile validated above; factory owns initialization failure */ });
          return {};
        },
        print: () => {},
        printErr: () => {},
      });
    })().catch((error) => { modulePromise = null; throw error; });
  }
  return modulePromise;
}

async function decodeWithModule(mod: ParserModule, input: ArrayBuffer): Promise<DecodedFile[]> {
  if (input.byteLength === 0) throw new Error("input file is empty");
  const { FS } = mod;
  wipeDir(FS, "/in");
  wipeDir(FS, "/out");
  ensureDir(FS, "/in");
  ensureDir(FS, "/out");
  try {
    FS.writeFile("/in/model.ysm", new Uint8Array(input));
    try {
      const returned = mod.callMain(["-i", "/in", "-o", "/out", "-j", "1"]);
      if (typeof returned === "number" && returned !== 0) throw new Error(`YSMParser exit code ${returned}`);
    } catch (error) {
      const status = (error as { status?: unknown } | null)?.status;
      if (typeof status !== "number" || status !== 0) throw error;
    }
    const files = collectOutputFiles(FS, "/out");
    if (!files.length) throw new Error("YSMParser produced no output files (unsupported or damaged input)");
    return files;
  } finally {
    wipeDir(FS, "/in");
    wipeDir(FS, "/out");
  }
}

async function handle(request: WorkerRequest): Promise<void> {
  if (request.type === "init") {
    try {
      if (request.protocolVersion !== DECODER_PROTOCOL_VERSION) throw new Error(`decoder protocol mismatch: ${request.protocolVersion}`);
      assets = { scriptUrl: request.scriptUrl, wasmUrl: request.wasmUrl };
      await getModule();
      scope.postMessage({ type: "ready" });
    } catch (error) {
      scope.postMessage({ type: "error", id: 0, message: `WASM init failed: ${failText(error)}`, fatal: true });
    }
    return;
  }
  try {
    const mod = await getModule();
    const started = performance.now();
    const files = await decodeWithModule(mod, request.input);
    scope.postMessage({ type: "result", id: request.id, files, decodeMs: performance.now() - started }, files.map((file) => file.bytes.buffer as ArrayBuffer));
  } catch (error) {
    scope.postMessage({ type: "error", id: request.id, message: failText(error), fatal: isFatalWasmError(error) || (error instanceof WebAssembly.RuntimeError) });
  }
}

scope.onmessage = (event) => {
  const request = event.data;
  tail = tail.then(() => handle(request)).catch((error) => {
    scope.postMessage({ type: "error", id: request.type === "decode" ? request.id : 0, message: failText(error), fatal: true });
  });
};
