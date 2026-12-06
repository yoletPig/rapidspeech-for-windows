# rapidspeech-for-windows

English | [简体中文](README.zh.md)

<p align="center">
  <img src="docs/images/demo.gif" alt="Hold Ctrl+Alt+R in Word, speak, release, and the transcript is typed into the document" width="720">
</p>

Hold a hotkey anywhere in Windows, speak, and the transcript is typed into whatever field has focus. RapidSpeech for Windows is a resident tray app that drives a local [RapidSpeech.cpp](https://github.com/RapidAI/RapidSpeech.cpp) `rs-server` over loopback HTTP — the same engine integration as the [dsh-plugin-rapidspeech](https://github.com/yoletPig/dsh-plugin-rapidspeech) plugin, rebuilt as a standalone desktop app. **Audio never leaves your computer.**

## Features

- **Works in any input box** — Notepad, browsers, VS Code, chat apps, terminals: the transcript is pasted into the window that had focus when you pressed the hotkey, and the clipboard is restored afterwards.
- **Hold to talk** — press `Ctrl+Alt+R` (configurable) and hold it while speaking; release to transcribe. Or switch to press-once/press-again mode in the settings.
- **Fully offline** — capture, model inference, and the transcript stay on this machine end to end. No telemetry, no cloud calls; the engine binds to `127.0.0.1` only.
- **Managed engine** — the installer ships `rs-server.exe`; on first use the app downloads your chosen model (pinned to a SHA-256) after asking you, spawns the engine on a free loopback port, health-checks it, and reclaims it after idle time.
- **Curated model catalog** — X-ASR, SenseVoice, and FunASR-Nano from RapidAI's official mirrors (ModelScope, HuggingFace, hf-mirror), switchable from the settings with hot-swap.
- **Safe writing** — the transcript goes in via clipboard paste with a full snapshot/restore of every clipboard format, or via synthesized keystrokes, or copy-only. If focus moved away while you were speaking, the text is copied instead of pasted — never typed into the wrong window.

## Requirements

- Windows 10 (1809+) or 11, x64
- CPU with **AVX2** — Intel Haswell (2013) / AMD Excavator (2015) or newer
- A microphone
- Disk: ~200 MB–1 GB per model; RAM: ~2 GB while the engine is warm (~200 MB measured with the default model), reclaimed after 5 idle minutes

## Install

1. Download `RapidSpeech-Setup-<version>.exe` from the [latest release](https://github.com/yoletPig/rapidspeech-for-windows/releases/latest) and run it. It installs per-user (no administrator rights) and adds a Start-menu shortcut.
2. A portable build (`RapidSpeech-<version>-portable.exe`) is attached to the same release if you prefer not to install.

**Unsigned-build notes.** The binaries are not code-signed yet:

- SmartScreen may warn on first run — choose *More info → Run anyway*.
- Antivirus software may hold the unsigned `rs-server.exe` for up to a minute on its very first launch ("cloud lookup"); the app keeps loading and will tell you when this is happening. Every later start takes under a second.

## Quick start

1. The first launch opens a short wizard: pick a model and download source, consent to the download, test your microphone, and try one dictation.
2. Focus any input field, hold `Ctrl+Alt+R`, speak, release. A small overlay shows the level and the status; the text appears where your cursor is. `Esc` cancels a recording.
3. The tray icon shows the state (idle / recording / transcribing / error). Right-click it for start/stop, re-type the last result, settings, and quit.

## How it works

```text
global hotkey (RegisterHotKey, hold-to-talk via key-state polling)
  → overlay window records the microphone (getUserMedia + AudioWorklet, 16 kHz mono PCM16 WAV)
  → POST /v1/audio/transcriptions on 127.0.0.1:<free port>
  → rs-server.exe (child process in a kill-on-close Job Object) + local GGUF model
  → {"text"} → control tokens stripped
  → clipboard snapshot → write text → Ctrl+V via SendInput → sequence-number guard → restore clipboard
  → the focused field of the window recorded when the hotkey went down
```

The engine and model live under `%LOCALAPPDATA%\RapidSpeech\` (`models\`, `bin\`, `config.json`, `logs\`). The engine's HTTP interface binds to loopback only and speaks no authentication-protected data, but it is never exposed beyond `127.0.0.1`.

## Settings

| Group | What you can change |
| --- | --- |
| General | hotkey (with live conflict check), hold vs toggle, max recording length, microphone + echo/noise processing, keep-warm window, sounds, interface language, start with Windows, start hidden |
| Output | paste / type / copy-only, clipboard restore on/off and its delay, paste keystroke (Ctrl+V or Shift+Insert), strip control tokens, a text box to test insertion |
| Models | the catalog with per-model download (source choice, progress, cancel), delete, and switch |
| Engine & diagnostics | engine state, binary origin and paths, last exit, log tail, open folders, restart, threads / idle timeout / prewarm / extra server args |
| About | versions, AVX2 status, links, licences |

A quick look at the settings pages:

| General — hotkey & trigger | General — microphone & feedback |
| --- | --- |
| ![General settings: hotkey, trigger mode, max length, microphone](docs/images/settings-general-hotkey.png) | ![General settings: microphone processing, sounds, language, autostart](docs/images/settings-general-microphone.png) |
| **Output** | **Models** |
| ![Output settings: paste, typed keystrokes, clipboard restore](docs/images/settings-output.png) | ![Model catalog with download sources and switching](docs/images/settings-models.png) |
| **Engine & diagnostics** | |
| ![Engine diagnostics, log tail, and advanced options](docs/images/settings-engine.png) | |

## Troubleshooting

- **The hotkey does not fire** — another application owns it (the app checks at startup and in the settings). Hotkeys registered by a non-elevated process are not delivered while an *elevated* window has focus; that is a Windows limitation (UIPI). Either dismiss the elevated window or run the app as administrator.
- **The text did not appear** — some apps intercept `Ctrl+V` (for example vim inside a terminal). Switch the paste keystroke to `Shift+Insert`, use *type* mode (synthesized keystrokes), or use *copy only*.
- **Microphone does not work** — check Windows privacy settings (*Let desktop apps access your microphone*); the settings link straight to `ms-settings:privacy-microphone`.
- **Antivirus flags the app or the engine** — unsigned binaries trigger heuristic checks. Allow `rs-server.exe` (bundled, or under `%LOCALAPPDATA%\RapidSpeech\bin`) if your antivirus quarantines it.
- **First engine start takes ~1 minute** — one-time cloud lookup of the unsigned binary; later starts are fast.
- **The model will not download** — pick another source in the wizard or on the Models page (ModelScope is usually fastest inside China), or place the file by hand: create `%LOCALAPPDATA%\RapidSpeech\models\` and drop the model's `.gguf` there under its exact catalog file name — `xasr-q8_0.gguf` for the default model, downloadable from `https://www.modelscope.cn/models/RapidAI/RapidSpeech/resolve/main/ASR/X-ASR/xasr-q8_0.gguf`. On the next start the app verifies the file against its pinned SHA-256 and skips the download when it matches; a corrupted copy is refused, so keep it to the official sources.

## Privacy

Audio is captured, resampled, and transcribed on this machine. The engine's HTTP interface binds to `127.0.0.1` only. Nothing is uploaded: no telemetry, no crash reporting, no update phone-home beyond a manifest check you trigger from the settings.

## Development

```bash
npm ci                      # WSL/Linux: ELECTRON_SKIP_BINARY_DOWNLOAD=1 is set for you in CI
npm run typecheck           # tsc over main/preload and renderer projects
npm test                    # vitest: shared, main, renderer
npm run build               # electron-vite build → out/
npm run icons               # regenerate resources/ PNGs
node scripts/fetch-engine.mjs --from-dir <dir>   # fill resources/engine/ before packaging
npm run dist:win            # electron-vite build + electron-builder --win
```

- The app is developed from WSL2; the Linux Electron build can render the UI for smoke checks (`electron scripts/smoke-electron.cjs --no-sandbox`), while hotkeys, text injection, and the tray need a real Windows session.
- Releases are cut by tagging: `v*` tags run the `release` workflow, which builds `rs-server.exe` on `windows-latest`, then the installer and portable build, and attaches all assets to the GitHub Release.

## License

[MIT](LICENSE). The engine and models are not redistributed by this repository:

| Component | License | How it is obtained |
| --- | --- | --- |
| [RapidSpeech.cpp](https://github.com/RapidAI/RapidSpeech.cpp) (`rs-server.exe` built from source in CI) | Upstream `setup.py` declares Apache, but the repository shipped no licence text at build time; a NOTICE with the source commit ships in every archive | Built in CI, attached to Releases |
| [ggml](https://github.com/ggml-org/ggml) (statically linked) | MIT | `ggml-LICENSE` in every archive |
| ASR models (X-ASR / SenseVoice / FunASR-Nano) | Apache-2.0 ([RapidAI/RapidSpeech](https://huggingface.co/RapidAI/RapidSpeech)) | Downloaded at first use, with consent, from ModelScope / Hugging Face / hf-mirror and verified against a pinned SHA-256 |
| [Electron](https://www.electronjs.org/), [React](https://react.dev/), [koffi](https://koffi.dev/), [zod](https://zod.dev/) | MIT | npm dependencies |
