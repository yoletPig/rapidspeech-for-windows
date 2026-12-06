# rapidspeech-for-windows

[English](README.md) | 简体中文

<p align="center">
  <img src="docs/images/demo.gif" alt="在 Word 中按住 Ctrl+Alt+R 说话，松开后文字直接写入文档" width="720">
</p>

在 Windows 的任意界面按住快捷键说话，松开后文字出现在当前光标处。RapidSpeech for Windows 是一个常驻托盘应用，通过回环 HTTP 驱动本地的 [RapidSpeech.cpp](https://github.com/RapidAI/RapidSpeech.cpp) `rs-server`——与 [dsh-plugin-rapidspeech](https://github.com/yoletPig/dsh-plugin-rapidspeech) 插件相同的引擎集成方式，重建为独立的桌面应用。**音频不出本机。**

## 特性

- **任意输入框可用** —— 记事本、浏览器、VS Code、聊天应用、终端：文字写入按下快捷键时拥有焦点的窗口，写完后恢复剪贴板。
- **按住说话** —— 按住 `Ctrl+Alt+R`（可配置）说话，松开即转写；也可以在设置里改为"按一下开始、再按一次结束"。
- **完全离线** —— 采集、模型推理、转写结果全程留在本机。无遥测、无云端调用；引擎只绑定 `127.0.0.1`。
- **托管引擎** —— 安装包内置 `rs-server.exe`；首次使用时经你确认后下载所选模型（SHA-256 固定校验），在空闲回环端口启动引擎、健康检查，空闲后自动回收。
- **模型目录** —— X-ASR、SenseVoice、FunASR-Nano 来自 RapidAI 官方发布渠道（ModelScope、HuggingFace、hf-mirror），在设置中切换、热替换。
- **安全的写入** —— 默认以"剪贴板快照 → 写入 → 粘贴 → 校验序号 → 恢复剪贴板"的方式输入；也可用模拟按键或仅复制。说话期间焦点若已离开原窗口，则只复制不粘贴——绝不写进别的窗口。

## 环境要求

- Windows 10（1809+）或 11，x64
- 支持 **AVX2** 的 CPU —— Intel Haswell（2013）/ AMD Excavator（2015）或更新
- 麦克风
- 磁盘：每个模型约 200 MB–1 GB；内存：引擎热态约 2 GB（默认模型实测约 200 MB），空闲 5 分钟后自动回收

## 安装

1. 从[最新 Release](https://github.com/yoletPig/rapidspeech-for-windows/releases/latest) 下载 `RapidSpeech-Setup-<版本>.exe` 运行。按用户安装（不需要管理员权限），并创建开始菜单快捷方式。
2. 同一 Release 附带便携版 `RapidSpeech-<版本>-portable.exe`，不想安装可直接运行。

**未签名说明。** 二进制尚未代码签名：

- SmartScreen 可能拦截首次运行——选择"更多信息 → 仍要运行"。
- 杀毒软件可能把未签名的 `rs-server.exe` 的**首次**启动扣住约一分钟（云端查杀）；应用会持续等待并提示。之后的每次启动都在一秒以内。

## 快速上手

1. 首次启动进入简导向导：选择模型与下载源、确认下载、测试麦克风、试录一次。
2. 聚焦任意输入框，按住 `Ctrl+Alt+R` 说话，松开。悬浮条显示音量与状态，文字出现在光标处。`Esc` 取消录音。
3. 托盘图标显示状态（就绪 / 录音 / 识别中 / 出错）；右键菜单提供开始/停止、重新写入上次结果、设置与退出。

## 工作原理

```text
全局快捷键（RegisterHotKey，按住模式经按键状态轮询检测松开）
  → 悬浮条窗口录音（getUserMedia + AudioWorklet，16 kHz 单声道 PCM16 WAV）
  → POST 127.0.0.1:<临时端口>/v1/audio/transcriptions
  → rs-server.exe（KILL_ON_JOB_CLOSE 的 Job Object 托管）+ 本地 GGUF 模型
  → {"text"} → 去除控制标记
  → 剪贴板快照 → 写入文本 → SendInput 发送 Ctrl+V → 校验序号 → 恢复剪贴板
  → 按下快捷键时记录的那个窗口的焦点控件
```

引擎与模型位于 `%LOCALAPPDATA%\RapidSpeech\`（`models\`、`bin\`、`config.json`、`logs\`）。引擎的 HTTP 接口只绑定回环地址。

## 设置

| 分组 | 可调项 |
| --- | --- |
| 常规 | 快捷键（实时冲突检测）、按住/切换、最长录音、麦克风与回声/噪声抑制、预热保持、提示音、界面语言、开机自启、启动时隐藏 |
| 文字写入 | 粘贴 / 模拟按键 / 仅复制、是否恢复剪贴板与延迟、粘贴按键（Ctrl+V 或 Shift+Insert）、去除控制标记、写入测试框 |
| 模型 | 目录列表，逐模型下载（选源、进度、取消）、删除、切换 |
| 引擎与诊断 | 引擎状态、二进制来源与路径、上次退出、日志、打开目录、重启、线程数 / 空闲超时 / 启动预热 / 额外参数 |
| 关于 | 版本信息、AVX2 状态、链接、许可 |

设置页面一览：

| 常规 —— 快捷键与触发 | 常规 —— 麦克风与反馈 |
| --- | --- |
| ![常规设置：快捷键、触发方式、最长录音、麦克风](docs/images/settings-general-hotkey.png) | ![常规设置：麦克风处理、提示音、语言、开机自启](docs/images/settings-general-microphone.png) |
| **文字写入** | **模型** |
| ![文字写入设置：粘贴、逐字键入、剪贴板恢复](docs/images/settings-output.png) | ![模型目录：下载源、状态与切换](docs/images/settings-models.png) |
| **引擎与诊断** | |
| ![引擎诊断、日志与高级参数](docs/images/settings-engine.png) | |

## 排障

- **快捷键无响应** —— 被其他程序占用（启动与设置页都会检测）。非提权进程注册的快捷键在**管理员窗口**获得焦点时不会触发，这是 Windows 的 UIPI 限制；关掉提权窗口，或以管理员身份运行本应用。
- **文字没有出现** —— 个别应用拦截 `Ctrl+V`（例如终端里的 vim）。把粘贴按键换成 `Shift+Insert`，或改用"模拟按键"模式，或用"仅复制"。
- **麦克风不可用** —— 检查 Windows 隐私设置中的"允许桌面应用访问麦克风"；设置页可直接跳转 `ms-settings:privacy-microphone`。
- **杀毒软件拦截** —— 未签名二进制会触发启发式检查。若被隔离，请放行 `rs-server.exe`（安装目录内置，或 `%LOCALAPPDATA%\RapidSpeech\bin` 下的在线更新版本）。
- **引擎首次启动约 1 分钟** —— 一次性云端查杀；之后很快。
- **模型下载不了** —— 在向导或"模型"页换一个下载源（国内通常 ModelScope 最快）；或者手动放置：新建 `%LOCALAPPDATA%\RapidSpeech\models\` 目录，把模型的 `.gguf` 文件按目录里的确切文件名放进去——默认模型为 `xasr-q8_0.gguf`，可从 `https://www.modelscope.cn/models/RapidAI/RapidSpeech/resolve/main/ASR/X-ASR/xasr-q8_0.gguf` 浏览器下载。下次启动时应用会按固定 SHA-256 校验，匹配即跳过下载；校验失败的文件会被拒绝，请务必从官方渠道下载。

## 隐私

音频在本机采集、重采样并转写。引擎 HTTP 接口只绑定 `127.0.0.1`。不上传任何数据：无遥测、无崩溃上报；除你在设置中主动触发外，也没有联网检查。

## 开发

```bash
npm ci                      # WSL/Linux：CI 中已设 ELECTRON_SKIP_BINARY_DOWNLOAD=1
npm run typecheck           # tsc 检查 main/preload 与 renderer 两个工程
npm test                    # vitest：shared、main、renderer
npm run build               # electron-vite build → out/
npm run icons               # 重新生成 resources/ 下的 PNG
node scripts/fetch-engine.mjs --from-dir <目录>   # 打包前填充 resources/engine/
npm run dist:win            # electron-vite build + electron-builder --win
```

- 本项目在 WSL2 中开发；Linux 版 Electron 可用于界面冒烟（`electron scripts/smoke-electron.cjs --no-sandbox`），而快捷键、文字写入与托盘需要真实的 Windows 会话。
- 发版方式：打 `v*` 标签触发 `release` 工作流——先在 `windows-latest` 构建 `rs-server.exe`，再构建安装包与便携版，全部挂到 GitHub Release。

## 许可

[MIT](LICENSE)。引擎与模型不由本仓库再分发：

| 组件 | 许可 | 获取方式 |
| --- | --- | --- |
| [RapidSpeech.cpp](https://github.com/RapidAI/RapidSpeech.cpp)（`rs-server.exe` 由 CI 从源码构建） | 上游 `setup.py` 声明 Apache，但构建时仓库未随附许可文本；每个压缩包内附带来源 commit 的 NOTICE | CI 构建，挂到 Release |
| [ggml](https://github.com/ggml-org/ggml)（静态链接） | MIT | 每个压缩包内附 `ggml-LICENSE` |
| ASR 模型（X-ASR / SenseVoice / FunASR-Nano） | Apache-2.0（[RapidAI/RapidSpeech](https://huggingface.co/RapidAI/RapidSpeech)） | 首次使用经用户确认后从 ModelScope / Hugging Face / hf-mirror 下载，并按固定 SHA-256 校验 |
| [Electron](https://www.electronjs.org/)、[React](https://react.dev/)、[koffi](https://koffi.dev/)、[zod](https://zod.dev/) | MIT | npm 依赖 |
