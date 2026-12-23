import parserScriptUrl from "../vendor/ysmparser/YSMParser.js?url";
import parserWasmUrl from "../vendor/ysmparser/YSMParser.wasm?url";
import {
  DECODER_PROTOCOL_VERSION,
  DECODER_RUNTIME_VERSION,
  DecodeError,
  PARSER_VERSION,
  type DecodeResult,
  type WorkerRequest,
  type WorkerResponse,
} from "./decoder-protocol.ts";

interface PendingDecode {
  started: number;
  resolve(result: DecodeResult): void;
  reject(error: DecodeError): void;
}

/** Owns one lazily-created decoder Worker. Call dispose() when the preview closes. */
export class YsmDecoderClient {
  private worker: Worker | null = null;
  private ready: Promise<void> | null = null;
  private resolveReady: (() => void) | null = null;
  private rejectReady: ((error: DecodeError) => void) | null = null;
  private readonly pending = new Map<number, PendingDecode>();
  private sequence = 0;
  workerCreations = 0;
  workerTerminations = 0;

  constructor(readonly runtimeVersion = DECODER_RUNTIME_VERSION, readonly parserVersion = PARSER_VERSION) {}

  private ensureWorker(): Promise<void> {
    if (this.ready) return this.ready;
    const worker = new Worker(new URL("../workers/ysm-decoder.worker.ts", import.meta.url), { type: "module" });
    this.worker = worker;
    this.workerCreations++;
    this.ready = new Promise<void>((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
    worker.onmessage = (event: MessageEvent<WorkerResponse>) => this.onMessage(event.data);
    worker.onerror = (event) => {
      const error = new DecodeError(`decoder Worker error: ${event.message || "unknown error"}`, true);
      this.rejectInit(error);
      this.abortPending(error);
      this.discardWorker(error);
    };
    worker.onmessageerror = () => {
      const error = new DecodeError("decoder Worker returned an unreadable message", true);
      this.abortPending(error);
      this.discardWorker(error);
    };
    const init: WorkerRequest = {
      type: "init", scriptUrl: parserScriptUrl, wasmUrl: parserWasmUrl,
      protocolVersion: DECODER_PROTOCOL_VERSION,
    };
    worker.postMessage(init);
    return this.ready;
  }

  /** Copies only the input view, then transfers that exact buffer to the Worker. */
  async decode(input: Uint8Array): Promise<DecodeResult> {
    if (!input.byteLength) throw new DecodeError("input file is empty");
    await this.ensureWorker();
    const id = ++this.sequence;
    const exact = input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength) as ArrayBuffer;
    const started = performance.now();
    const result = new Promise<DecodeResult>((resolve, reject) => {
      this.pending.set(id, { started, resolve, reject });
    });
    const request: WorkerRequest = { type: "decode", id, input: exact };
    this.worker!.postMessage(request, [exact]);
    return result;
  }

  private onMessage(message: WorkerResponse): void {
    if (message.type === "ready") {
      this.resolveReady?.();
      this.resolveReady = this.rejectReady = null;
      return;
    }
    if (message.type === "error") {
      const error = new DecodeError(message.message, message.fatal);
      if (message.id === 0) {
        this.rejectInit(error);
        this.discardWorker(error);
        return;
      }
      const pending = this.pending.get(message.id);
      this.pending.delete(message.id);
      pending?.reject(error);
      if (message.fatal) this.discardWorker(error);
      return;
    }
    const pending = this.pending.get(message.id);
    this.pending.delete(message.id);
    pending?.resolve({
      files: message.files, decodeMs: message.decodeMs, totalMs: performance.now() - pending.started,
      runtimeVersion: this.runtimeVersion, parserVersion: this.parserVersion,
    });
  }

  private rejectInit(error: DecodeError): void {
    const reject = this.rejectReady;
    this.resolveReady = this.rejectReady = null;
    reject?.(error);
  }

  private abortPending(error: DecodeError): void {
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
  }

  private discardWorker(error: DecodeError): void {
    const worker = this.worker;
    this.worker = null;
    this.ready = null;
    if (worker) {
      worker.terminate();
      this.workerTerminations++;
    }
    this.rejectInit(error);
    this.abortPending(error);
  }

  /** Cancels in-flight work and releases the Worker/WASM instance. */
  dispose(): void {
    const error = new DecodeError("decoder worker closed", true);
    this.discardWorker(error);
  }
}
