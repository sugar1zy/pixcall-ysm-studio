# YSMParser Web assets

- Project: OpenYSM/YSMParser v0.4.1, `web/` release assets (`YSMParser.js`, `YSMParser.wasm`, `LICENSE.txt`).
- Source snapshot: upstream `web/` release assets, used read-only.
- License: MIT; the upstream license text is kept beside these assets as `LICENSE.txt`.
- SHA-256:
  - `YSMParser.js`: `3496ca266c3d190544f1f2398b8d100c73a1a5bf699191e5e9426fa94cc60638`
  - `YSMParser.wasm`: `96913ac6ec34f7ee3de761a30560ebd56fd55385d7dbfa1569b1822ace315abc`
  - `LICENSE.txt`: `6a40eec3af3fc11902ecb620252b651daab424d596bcffc3d69ee3651b36df35`

The assets are copied unchanged. G2 calls the v0.4.1 entry point through `callMain(['-i', '/in', '-o', '/out', '-j', '1'])` in a Web Worker. This release's glue does not export the newer `ysm_decode_from_memory` symbol.
