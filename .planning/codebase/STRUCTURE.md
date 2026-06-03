# Codebase Structure

**Analysis Date:** 2026-06-02

## Directory Layout

```
Future Jarvis (Just using electron)/
├── src/
│   ├── main/                 # Electron main process (Node)
│   │   ├── main.js           # App lifecycle, IPC handlers, PC control, sidecar mgmt
│   │   ├── preload.js        # contextBridge → window.jarvis (security boundary)
│   │   └── ollama.js         # Minimal Ollama HTTP client (streaming chat)
│   └── renderer/             # UI (Chromium) — vanilla HTML/CSS/JS
│       ├── index.html        # Arc-reactor HUD markup + hidden compat controls
│       ├── styles.css        # All styling (HUD + legacy chat CSS, see CONCERNS)
│       ├── renderer.js       # The app controller (~1000 lines): logic + view
│       ├── reactor.js        # Canvas particle/reactor visualizer (mic-driven)
│       └── markdown.js       # Tiny Markdown→HTML renderer (window.renderMarkdown)
├── voice/                    # Python voice sidecar (owns the mic)
│   ├── jarvis_voice.py       # VoiceEngine thread + WebSocket server (entry point)
│   ├── config.py             # Central tunables (STT/TTS/wake/barge/WS/paths)
│   ├── engines/
│   │   ├── stt.py            # faster-whisper wrapper (CUDA→CPU fallback)
│   │   ├── tts.py            # Piper TTS wrapper (streamed, interruptible)
│   │   └── wake.py           # openWakeWord wrapper ("hey jarvis")
│   ├── piper/                # Piper binary + espeak-ng-data (bundled)
│   ├── models/               # Voice models e.g. en_GB-alan-medium.onnx (gitignored)
│   ├── .venv/                # Python virtualenv (gitignored)
│   ├── requirements.txt      # Python deps (no PyTorch)
│   ├── selftest.py           # Offline TTS→STT→wake self-test
│   ├── sttest.py / .bat      # Live STT diagnostic
│   ├── _waketest.py / waketest.bat   # Live wake-word score diagnostic
│   └── _wstest.py            # WebSocket + TTS bridge smoke test
├── package.json              # Node manifest, scripts (start/dev), deps
├── package-lock.json
├── README.md                 # User-facing docs (note: partially stale — see CONCERNS)
├── dev-verify.log            # Manually captured clean-boot transcript
├── .gitignore
└── node_modules/             # (gitignored)
```

## Directory Purposes

**`src/main/`:**
- Purpose: privileged Node code — the only place that touches the filesystem, spawns processes, or calls Electron APIs
- Key files: `main.js` (everything IPC + PC control), `preload.js` (bridge), `ollama.js` (LLM client)
- Naming: `camelCase.js`

**`src/renderer/`:**
- Purpose: the UI and (most of) the application logic; sandboxed, talks only via `window.jarvis`
- Key files: `renderer.js` is the controller; `reactor.js` and `markdown.js` are loaded *before* it (plain `<script>` tags, globals)
- Note: no build step — files are referenced directly by `index.html`

**`voice/`:**
- Purpose: standalone Python process for the audio pipeline; spawned by Electron main
- Key files: `jarvis_voice.py` (entry), `config.py` (all tunables in one place)
- Subdirs: `engines/` (one wrapper class per engine), `piper/` + `models/` (binaries/weights)

**`voice/engines/`:**
- Purpose: thin, swappable wrappers around each speech engine
- Pattern: one class per file — `WhisperSTT`, `PiperTTS`, `WakeWord`

## Key File Locations

**Entry Points:**
- `src/main/main.js` — Electron app entry (`package.json` `"main"`)
- `src/renderer/index.html` — UI entry (loaded by main)
- `voice/jarvis_voice.py` — voice sidecar entry (spawned)

**Configuration:**
- `package.json` — scripts (`start`, `dev`), dependencies, app metadata
- `voice/config.py` — all Python-side runtime tunables (env-overridable)
- `.gitignore` — excludes `node_modules/`, `voice/.venv/`, `voice/models/`, `*.log`, caches

**Core Logic:**
- `src/renderer/renderer.js` — command parsing, LLM orchestration, study, memory, telemetry
- `src/main/main.js` — IPC handlers, app launcher, PowerShell engine, persistence
- `voice/jarvis_voice.py` — capture/transcribe/speak loop, barge-in

**Persistence (runtime, outside repo):**
- `<userData>/jarvis-memory.json`, `<userData>/jarvis-reminders.json`
- Browser `localStorage` (`jarvis.convs`, `jarvis.current`, `jarvis.mode`, `jarvis.interaction`)

**Testing/Diagnostics:**
- `voice/selftest.py`, `voice/sttest.py`, `voice/_waketest.py`, `voice/_wstest.py` (see [[TESTING]])

**Documentation:**
- `README.md` — install + usage (UI/wake-word sections are stale; see [[CONCERNS]])

## Naming Conventions

**Files:**
- JavaScript: `camelCase.js` (`renderer.js`, `ollama.js`)
- Python: `snake_case.py` (`jarvis_voice.py`); engine modules lowercase (`stt.py`)
- Throwaway/diagnostic Python: leading underscore (`_waketest.py`, `_wstest.py`)
- Docs/config: `UPPERCASE.md` for top-level docs, lowercase for the rest

**Directories:**
- lowercase, single-word (`main`, `renderer`, `voice`, `engines`)

**Special Patterns:**
- `*.bat` = double-clickable Windows launchers for diagnostics
- IPC channels: `domain:action` strings (`sys:exec`, `chat:send`)
- `window.jarvis.*` = the renderer's entire backend API

## Where to Add New Code

**New PC-control command (built-in):**
- Add a regex branch in `tryCommand()` in `src/renderer/renderer.js`
- If it needs a new native capability, add an `ipcMain.handle('sys:...')` in `main.js` and expose it in `preload.js`

**New IPC capability:**
- Handler: `src/main/main.js` (`ipcMain.handle`/`on`)
- Expose: add to the `contextBridge` object in `src/main/preload.js`
- Consume: call `jarvis.<name>()` from `renderer.js`

**New voice/audio behavior:**
- Engine wrapper: `voice/engines/<engine>.py`
- Wire into the loop: `voice/jarvis_voice.py`
- Tunables: `voice/config.py`

**New UI element:**
- Markup in `src/renderer/index.html`, styles in `styles.css`, behavior in `renderer.js`

**New mode/persona:**
- Add an entry to the `MODES` array in `renderer.js`

## Special Directories

**`voice/.venv/`** — Python virtualenv. Source: `python -m venv`. Committed: No (gitignored).

**`voice/models/`** — Downloaded/large voice models. Committed: No (gitignored); Piper voice + Whisper cache live here / in the venv cache.

**`voice/piper/`** — Piper binary + `espeak-ng-data`. Committed: Yes (bundled runtime).

**`node_modules/`** — npm deps. Committed: No (gitignored).

> Note: this directory is **not currently a git repository** — see [[CONCERNS]].

---

*Structure analysis: 2026-06-02*
*Update when directory structure changes*
