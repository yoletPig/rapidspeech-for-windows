# Changelog

All notable changes to rapidspeech-for-windows are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com/); versions are the git tags.

## 0.1.1 - 2026-12-06

### Fixed

- Model downloads honour the Windows system proxy and system certificate store: the app
  downloads through Chromium's network stack (`net.fetch`) instead of the Node-global
  undici fetch, which ignores both — the cause of `fetch failed` reports from machines
  behind a proxy. Download errors now surface the real cause (e.g.
  `getaddrinfo ENOTFOUND www.modelscope.cn`) instead of a bare `fetch failed`, and
  download timeouts are classified as such.

## 0.1.0 - 2026-12-05

### Added

- Windows tray app that types local, offline speech-to-text into any focused input field:
  global hotkey (`Ctrl+Alt+R` by default) with hold-to-talk and press-toggle modes, a
  non-focusable overlay with level meter and status, and clipboard-paste writing with a
  full snapshot/restore of every clipboard format (plus synthesized-keystroke and
  copy-only modes).
- Managed [RapidSpeech.cpp](https://github.com/RapidAI/RapidSpeech.cpp) `rs-server.exe`
  engine: bundled with the installer, spawned on a free loopback port inside a
  kill-on-close Job Object, health-checked with a post-load self-test probe, reclaimed
  after idle time, and restartable with hot-swapped models.
- Model catalog (X-ASR, SenseVoice, FunASR-Nano) with pinned SHA-256, per-model download
  from ModelScope / Hugging Face / hf-mirror with progress and cancel, deletion, and
  switching from the settings window.
- First-run wizard: model consent and download, microphone test with permission guidance,
  and one guided test dictation.
- Settings window: general, output, models, engine & diagnostics (log tail, paths,
  restart), and about pages; zh-CN and en-US interfaces.
- Diagnostics: rotating file logs, an in-app engine log tail, and per-failure codes
  rendered as actionable messages (microphone permission, hotkey conflict, engine
  failure, focus changed, and so on).
- CI: typecheck/tests/build on push and PR; a release workflow that builds
  `rs-server.exe` from the upstream source on `windows-latest`, packages the desktop app
  (NSIS per-user installer and portable build), and attaches everything to the GitHub
  Release with an engine manifest (upstream commit, build time, archive SHA-256).
- Development tooling from WSL2: a Linux smoke harness that loads the built renderer
  pages with the real preload and captures screenshots, an engine fetch script for local
  packaging, and 350+ unit tests (shared contract, engine lifecycle and downloads, hotkey
  parsing and release polling, session state machine, injection sequencing, IPC
  validation, renderer logic).
