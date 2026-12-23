/** Wire types shared by the main-thread decoder client and its Worker. */
export const DECODER_PROTOCOL_VERSION = 1;
export const DECODER_RUNTIME_VERSION = "ysm-studio-0.4.18-20261223";
export const PARSER_VERSION = "YSMParser 0.4.1 (web, single thread)";

export interface DecodedFile {
  /** Path relative to YSMParser's output directory, using forward slashes. */
  path: string;
  bytes: Uint8Array;
}

export interface DecodeResult {
  files: DecodedFile[];
  decodeMs: number;
  totalMs: number;
  runtimeVersion: string;
  parserVersion: string;
}

export type WorkerRequest =
  | { type: "init"; scriptUrl: string; wasmUrl: string; protocolVersion: number }
  | { type: "decode"; id: number; input: ArrayBuffer };

export type WorkerResponse =
  | { type: "ready" }
  | { type: "result"; id: number; files: DecodedFile[]; decodeMs: number }
  | { type: "error"; id: number; message: string; fatal: boolean };

export class DecodeError extends Error {
  constructor(message: string, readonly fatal = false) {
    super(message);
    this.name = "DecodeError";
  }
}
