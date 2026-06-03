# Technology Stack

**Analysis Date:** 2026-06-02

## Languages

**Primary:**
- JavaScript (ES2022, strict mode) - Electron main process, preload bridge, renderer UI logic
- Python 3.x - Voice sidecar (`voice/jarvis_voice.py`, `voice/engines/`)
- CSS3 - UI styling (`src/renderer/styles.css`)
- HTML5 - Renderer shell (`src/renderer/index.html`)

**Secondary:**
- PowerShell - Runtime system-control engine; spawned on-demand from `src/main/main.js` via `runPS()`

## Runtime

**Environment:**
- Node.js (bundled with Electron 42) - Main process and preload
- Chromium (bundled with Electron 42) - Renderer process
- Python 3.x (user-installed, venv at `voice/.venv/`) - Voice sidecar process

**Package Manager:**
- npm (Node) — `package.json` present, lockfile status: `package-lock.json` present (via node_modules)
- pip (Python) — `voice/requirements.txt`, venv at `voice/.venv/`

## Frameworks

**Core:**
- Electron `^42.3.0` — Desktop shell; frameless window, IPC bus, native APIs
  - No bundler (Webpack/Vite/Rollup): plain `electron .` startup via `src/main/main.js`
  - Context isolation ON, nodeIntegration OFF — renderer is sandboxed

**Voice Pipeline (Python):**
- `faster-whisper` — Speech-to-text, CTranslate2 backend (not PyTorch)
- `openwakeword` — "Hey Jarvis" wake-word detection (ONNX model: `hey_jarvis`)
- `onnxruntime` — ONNX inference for wake word and VAD
- `sounddevice` — Microphone capture (bundles PortAudio on Windows)
- `websockets` — Async WebSocket server bridging voice sidecar to Electron
- `numpy` — Audio frame math (RMS, normalization, concat)
- Piper TTS — Standalone Windows binary (`voice/piper/piper.exe`); no Python dep
  - Voice model: `voice/models/en_GB-alan-medium.onnx` (medium quality, British English)
  - espeak-ng-data: `voice/piper/espeak-ng-data/` (multilingual phoneme data bundled)

**Build/Dev:**
- No bundler — source files loaded directly by Electron
- Dev mode: `npm run dev` → `electron . --dev` (opens detached DevTools, mirrors renderer console to terminal)
- Prod mode: `npm start` → `electron .`

## Key Dependencies

**Critical (Node):**
- `electron ^42.3.0` — The entire desktop application shell; devDependency
- `ws ^8.21.0` — WebSocket client in main process to connect to voice sidecar on `ws://127.0.0.1:8765`
- `pdf-parse ^2.4.5` — PDF text extraction for Study Tutor feature (`src/main/main.js`: `ipcMain.handle('pdf:pick', ...)`)

**Critical (Python):**
- `faster-whisper` — STT; model `medium.en` by default, configurable via `JARVIS_STT_MODEL` env var
- `openwakeword` — Wake-word; currently bypassed (`ALWAYS_LISTEN = True` in `voice/config.py`)
- `onnxruntime` — Required by both openwakeword and faster-whisper ONNX path
- `sounddevice` — Required for mic input and Piper audio output

**Infrastructure:**
- Ollama (external process, not a Node dep) — LLM inference server; communicated with via HTTP
  - Default host: `http://127.0.0.1:11434` (overridable via `OLLAMA_HOST` env var)
  - Custom minimal client: `src/main/ollama.js` (uses Node 18+ global `fetch`, zero npm deps)

## Configuration

**Environment Variables (Python voice sidecar):**
- `JARVIS_STT_MODEL` — Whisper model size (default: `"medium.en"`)
- `JARVIS_STT_DEVICE` — `"auto"` | `"cuda"` | `"cpu"` (default: `"auto"`)
- `JARVIS_STT_COMPUTE` — CPU compute type (default: `"int8"`)
- `JARVIS_STT_CUDA_COMPUTE` — GPU compute type (default: `"int8_float16"`)
- `JARVIS_STT_BEAM` — Whisper beam size (default: `5`)

**Environment Variables (Node main process):**
- `OLLAMA_HOST` — Ollama server URL (default: `http://127.0.0.1:11434`)

**Config files:**
- `voice/config.py` — Central Python config: model paths, STT settings, WebSocket host/port, barge-in tuning, wake-word threshold, stop phrases
- `package.json` — Node entry point, scripts, dependencies

**Build:**
- No build config files (no tsconfig, no webpack/vite/babel config)
- Python venv: `voice/.venv/` (Windows Scripts at `voice/.venv/Scripts/python.exe`)

## Platform Requirements

**Development (Windows only):**
- Windows 10/11 — Required; PowerShell system-control engine uses Windows-specific APIs
  - `rundll32`, `taskkill`, `shutdown`, `WmiMonitorBrightnessMethods`, `Win32_Battery`, etc.
- NVIDIA GPU (RTX 3050 target, 6 GB VRAM) — Strongly recommended for STT latency
  - CUDA path: `int8_float16` compute (~half VRAM of float16, similar accuracy)
  - CPU fallback: `int8` compute (works, higher latency)
  - cuDNN/cuBLAS DLLs: auto-discovered from pip-installed `nvidia-*` packages via `voice/engines/stt.py:_add_cuda_dlls()`
- Node.js 18+ — Required for global `fetch` (used in `src/main/ollama.js`)
- Python 3.x — Required to run voice sidecar
- Piper binary — Must be placed at `voice/piper/piper.exe` (not installed via pip)
- Whisper model — Downloaded to `voice/.venv` cache (via faster-whisper auto-download on first run)
- Ollama — Must be installed and running separately; models installed via `ollama pull`

**Ollama Models Referenced in Renderer:**
- `llama3.2` — Default general/writing/planning/brainstorm/gaming/music modes; also used as "fast model" for memory extraction and LLM command parsing
- `qwen2.5` — Study Tutor and Coding modes (preferred for instruction-following)
- Vision model (auto-detected, priority order): `qwen2.5vl`, `minicpm-v`, `llama3.2-vision`, `llava-phi3`, `llava`, `bakllava` — Screen vision feature

**Production:**
- Windows 11 desktop/laptop (single-user, local-first, no cloud deployment)
- No installer configured in `package.json` (no `electron-builder` or `electron-forge`)

---

*Stack analysis: 2026-06-02*
