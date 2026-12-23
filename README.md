# YSM Studio

[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![Pixcall plugin](https://img.shields.io/badge/Pixcall-plugin-6c7cff.svg)](https://pixcall.app/)
[![Version](https://img.shields.io/badge/version-0.4.18-informational.svg)](package.json)

在 [Pixcall](https://pixcall.app/) 中本地预览 Yes Steve Model（YSM）模型和原始工程包的社区查看器插件。

> 非官方项目，与 Pixcall、Mojang、Microsoft、Yes Steve Model 或上游开源项目没有隶属或背书关系。

![大肥鱼 · YSM Studio 预览界面](docs/screenshots/dafeiyu-viewer.png)

## 功能

- 在详情面板中用 Three.js 实时渲染 `.ysm`、原始工程 ZIP 与工程文件夹。
- 解码加密 YSM；兼容无 `ysm.json` 的解密产物与旧式 raw ZIP。
- 播放动作、基础状态、额外动画与模型配置变量；支持循环、速度、进度拖动和视角重置。
- 支持模型声明的预览展示动画（例如自带展示框的模型），可随时恢复普通待机显示。
- 播放模型包内静态 `sound_effects` 引用的 OGG / WAV / MP3 / M4A / FLAC 本地音效，支持声音开关、暂停恢复与切动作清理。
- 首次生成并发布 512×512 模型封面，优先使用作者声明的预览姿态；同一内容只自动生成一次。
- 深色右侧悬浮面板；桌面端按未被面板遮挡的区域居中，窄屏自动改为底部面板。
- 支持 ZIP 文件名 UTF-8 与传统 GBK/GB18030 编码，支持模型 JSON 注释与常见旧格式兼容。

## 支持范围

| 输入 | 状态 |
| --- | --- |
| `.ysm` | 支持，使用内置 Web/WASM YSMParser 解码 |
| `.zip` / 文件夹原始工程 | 支持普通 ZIP；含 `ysm.json` 或可合成清单的 `main.json` |
| 旧式 raw ZIP | 支持，缺清单时根据同目录动画与贴图合成 |
| ZIP 文件名编码 | 支持 UTF-8 声明、GBK/GB18030 传统文件名 |
| 普通 PNG 图片 | 不处理，由 Pixcall 原生图片查看器显示 |
| RAR / RAR5 / 7z / ZIP64 / 加密 ZIP | 当前入口不直接支持 |

### 已知限制

- 本插件是基于上游组件继续开发的社区实现，不是官方运行时，也不保证所有模型的控制器、并行层、动态 Molang、PBR 或特效与官方完全一致。
- 音效功能仅处理模型包内本地音频的静态 `sound_effects`；不解析 Minecraft 全局音效注册表、外部资源包、3D 空间定位或 Molang 动态声音名。
- 大型模型首次解码需要时间；缓存失效或版本更新后会自动重新解码。
- 第三方模型、贴图、皮肤、头像和音频不随代码许可证授权，分享或再发布前请确认作者许可。

## 安装

环境：Windows、Node.js 20+、Pixcall 0.9.x 及支持插件查看器的版本。

```bash
git clone <your-repository-url> pixcall-ysm-studio
cd pixcall-ysm-studio
npm ci
npm run build
npm run deploy
```

`npm run deploy` 会把构建产物安装到当前 Windows 用户的 Pixcall 插件目录。也可手动复制 `dist/` 内容到 Pixcall 的插件目录中的 `ysm-studio` 文件夹，然后重启 Pixcall。

插件清单：`id=ysm-studio`，查看器扩展名 `ysm`、`zip`，声明 MIME `application/x-ysm`。

## 使用

1. 在 Pixcall 导入 `.ysm` 或包含原始工程的 `.zip`。
2. 打开文件，选择 **YSM Studio** 查看器。
3. 在右侧控制面板播放／暂停、选择动作、调整速度、开关循环与模型自带声音。
4. 带预览展示动画的模型可使用“预览展示模式”；需要时用滚轮缩放、拖动旋转、双击或按钮复位视角。

![魔女之旅 · 伊蕾娜 飞行预览](docs/screenshots/elaina-viewer.png)

自动生成的大肥鱼预览封面：

![大肥鱼自动封面](docs/screenshots/dafeiyu-cover.png)

## 开发

```bash
npm run dev       # 启动 Vite 调试页
npm run build     # TypeScript 检查并构建
npm run deploy    # 构建并安装到本机 Pixcall
```

调试页：`g3.html`（G3 场景与调试 UI）。`node scripts/g3-probe.mjs` 需先运行 `npm run dev`，用于验证基础模型加载、动作和诊断。模型由本地文件提供，源码仓库不分发任何 `.ysm`、`.zip`、模型贴图或 OGG 音频。

```text
src/
├─ core/            # 解码协议、原始工程读取、项目适配、合成播放器、音效管理
├─ debug/           # G3 场景、调试入口与验证 UI
├─ vendor/
│  ├─ ysmparser/    # YSMParser Web/WASM 解码资产（MIT）
│  └─ ysm-upstream/ # YSM Model Manager 适配代码（Apache-2.0；含 MolangJS MIT）
├─ main.ts          # 正式插件入口与控制面板
└─ ...
scripts/            # 构建探测、部署
docs/screenshots/   # 仅保留已注明作者的公开功能演示截图
```

## 许可证与致谢

本项目自身代码以 **Apache License 2.0** 发布，见 [`LICENSE`](LICENSE)、[`NOTICE`](NOTICE) 与 [`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md)。选择 Apache-2.0 是为了与主要上游的许可证兼容，同时保留明确的版权声明、修改说明与专利授权条款。

特别感谢以下开源项目与社区：

- [YSM Model Manager](https://github.com/eghrhegpe/ysm-model-manager)（Apache-2.0）：三维预览、网格、动画、控制器与 Molang 适配的上游基础；固定提交与改动见第三方声明。
- [OpenYSM/YSMParser](https://github.com/OpenYSM/YSMParser)（MIT）：YSM 解码 Web/WASM。
- [MolangJS](https://github.com/JannisX11/molangjs)（MIT）：Molang 表达式解析。
- [Three.js](https://github.com/mrdoob/three.js)（MIT）：WebGL 渲染。
- [Pixcall](https://pixcall.app/) 插件 SDK（MIT）：宿主集成。

原始许可证全文与上游 NOTICE 随 `dist/` 发布包一同分发，位于 `LICENSES/`。模型、皮肤、音频与截图的权利归各自作者所有。

## 公开演示素材与致谢

README 中仅使用以下两组模型演示界面，不包含模型或音频源文件：

- **大肥鱼**：作者 **cc**，作者通过 Bilibili（<https://space.bilibili.com/400763031>）与爱发电（<https://afdian.com/a/ccnie>）分享作品；本次演示使用作者免费分享的版本。
- **魔女之旅 · 伊蕾娜 v1.3**：模型作者 **cc**，联系方式同上；本次演示使用的是维护者自费购买的版本。

两模型内置元数据均标注模型作者为 `cc`、许可为 `All Rights Reserved`。免费分享或自费购买不等同于取得代码或模型再分发授权：演示截图仅用于说明本插件的预览效果，模型、贴图、动作、角色形象及其中音频的权利仍归原作者所有，不在本仓库 Apache-2.0 许可范围内，也不表示作者对本插件的官方认可或背书。若作者希望调整署名或撤下某张截图，请通过仓库 Issue 联系维护者。
