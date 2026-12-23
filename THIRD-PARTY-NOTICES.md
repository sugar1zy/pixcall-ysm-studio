# Third-party notices

YSM Studio is licensed under Apache-2.0. The distribution also contains the
following third-party software. Links and versions describe the sources used
by this repository at the time of release.

| Component | Version / source | License | How it is used |
| --- | --- | --- | --- |
| YSM Model Manager | [eghrhegpe/ysm-model-manager](https://github.com/eghrhegpe/ysm-model-manager), commit `d74f850ff3f1ca30af20195ecb77a5f7785f770e`, Copyright 2026 YSM Model Manager Contributors | Apache-2.0 | Vendored preview-3d/mesh/geometry/texture/animation/controller utilities in `src/vendor/ysm-upstream`; locally integrated and modified. |
| YSMParser | [OpenYSM/YSMParser](https://github.com/OpenYSM/YSMParser) v0.4.1, Copyright (c) [2026] Yes-Steve-Model Parser (a.k.a. YSMParser) | MIT | Web/WASM decoder assets copied unchanged in `src/vendor/ysmparser`. |
| MolangJS | [JannisX11/molangjs](https://github.com/JannisX11/molangjs), Copyright (c) 2019 JannisX11 | MIT | Molang expression compiler embedded through the upstream `utils/animation/molang-lib` sources. |
| Three.js | `three` 0.186.1, Copyright © 2010-2026 three.js authors | MIT | WebGL scene, geometry, controls and animation math; bundled into the plugin. |
| Pixcall plugin SDK | `pixcall` 0.2.1, Copyright (c) 2026–present Pixcall | MIT | Host context, storage, entries thumbnails and preferences; bundled interface code. |

## License texts

- Apache-2.0: [`LICENSE`](LICENSE), [`LICENSES/Apache-2.0-upstream.txt`](LICENSES/Apache-2.0-upstream.txt)
- Upstream YSM Model Manager notice: [`LICENSES/ysm-model-manager-NOTICE.txt`](LICENSES/ysm-model-manager-NOTICE.txt)
- YSMParser MIT: [`LICENSES/YSMParser-MIT.txt`](LICENSES/YSMParser-MIT.txt)
- MolangJS MIT: [`LICENSES/MolangJS-MIT.txt`](LICENSES/MolangJS-MIT.txt)
- Three.js MIT: [`LICENSES/Three.js-MIT.txt`](LICENSES/Three.js-MIT.txt)
- Pixcall SDK MIT: [`LICENSES/Pixcall-SDK-MIT.txt`](LICENSES/Pixcall-SDK-MIT.txt)
- YSMParser provenance and hashes: [`src/vendor/ysmparser/SOURCE.md`](src/vendor/ysmparser/SOURCE.md)

## Modification statement

Vendored YSM Model Manager files retain a header naming their upstream path and
commit. Files adapted locally add a modification note in their header or
technical documentation. YSM Studio's own integration layer, viewer controls,
compatibility fixes, sound_effects parser/audio manager, metadata extraction,
and UI are maintained in this repository. See [`NOTICE`](NOTICE) for the
project-level attribution statement.

Build-only tools such as TypeScript and Vite are not included in the deployed
plugin bundle. Model files, skins, textures, audio clips, screenshots and
avatars shown while testing are not relicensed by this repository; distribute
them only with their authors' permission.
