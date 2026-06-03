# External Integrations

**Analysis Date:** 2026-06-02

> JARVIS is **local-first by design** — there are no cloud APIs, no auth providers,
> no databases, and no secrets. "Integrations" here means the local processes and
> the one weather endpoint the app talks to. Nothing leaves the machine except an
> anonymous weather request and user-initiated web searches/links.

## APIs & External Services

**LLM Inference — Ollama (local HTTP server):**
- Used for: all chat, study generation, screen vision, memory extraction, and the LLM "do anything" command interpreter
- Client: custom minimal client `src/main/ollama.js` (Node global `fetch`, zero npm deps)
- Host: `http://127.0.0.1:11434` (overridable via `OLLAMA_HOST` env var; `normalizeHost()` prepends `http://` if scheme-less — see [[STACK]])
- Endpoints used:
  - `GET /api/tags` — health probe (`status()`) + model list (`listModels()`)
  - `POST /api/chat` with `stream: true` — newline-delimited JSON streaming (`chatStream()`)
- Auth: none (loopback only)
- Vision: images ride on the chat message's `images: [base64]` array (`renderer.js askScreen()`); no separate endpoint

**Weather — wttr.in (only outbound internet call):**
- Used for: daily briefing + "what's the weather" command
- Integration: `GET https://wttr.in/?format=%C,+%t` via `fetch` with a 5s `AbortSignal.timeout` (`main.js` `sys:weather`)
- Auth: none. IP-based location (no coordinates sent)
- Failure handling: returns `{ ok: false }` on timeout/error; UI degrades gracefully

**Web search / links (user-initiated, opens the default browser):**
- `sys:search` → `shell.openExternal('https://www.google.com/search?q=...')`
- Website launcher (`WEB` catalog in `main.js`) → `shell.openExternal` for sites like claude.ai, youtube, gmail, github, spotify, etc.
- External `http(s)` links are forced out to the OS browser via `setWindowOpenHandler` (never open in-app)

## Local Subprocess "Services"

**Python voice sidecar (the mic owner):**
- Spawned by Electron main: `spawn(VOICE_PY, [VOICE_SCRIPT])` where `VOICE_PY = voice/.venv/Scripts/python.exe`
- Bridge: local WebSocket `ws://127.0.0.1:8765` (`ws` client in main, `websockets` server in Python)
- Protocol (JSON, documented in `voice/jarvis_voice.py` header):
  - **Python → Electron:** `ready`, `state` (idle/listening/thinking/speaking/off), `wake`, `transcript`, `info`, `error`
  - **Electron → Python:** `speak`, `speak_done`, `stop_speaking`, `set_listening`
- Lifecycle: auto-reconnect on WS close (up to 150 attempts, 400ms apart); killed on `before-quit`

**PowerShell (the system-control engine):**
- Invoked on-demand via `spawn('powershell', ...)` throughout `main.js`
- `sys:exec` runs arbitrary one-liners (`-NoProfile -NonInteractive -ExecutionPolicy Bypass -Command`, 20s timeout) — see security note in [[CONCERNS]]
- Also used for: screen capture (GDI+ `capturePng`), volume (`SendKeys`), power (`rundll32`), telemetry (`Get-CimInstance`)

**faster-whisper model download (first run only):**
- STT model (`medium.en` default) auto-downloaded from Hugging Face Hub on first load into the faster-whisper cache
- `HF_HUB_DISABLE_SYMLINKS_WARNING=1` set in `jarvis_voice.py`
- openWakeWord + Piper models are pre-bundled in `voice/models/` and `voice/piper/` (not fetched at runtime)

## Data Storage

**No database.** All state is local files + browser storage:

- **Assistant memory:** `<userData>/jarvis-memory.json` — facts JARVIS remembers (`main.js` `memLoad/memSave`, IPC `memory:*`)
- **Reminders/timers:** `<userData>/jarvis-reminders.json` — persisted, rescheduled on boot (`reminder:*`, `rescheduleAll()`)
- **Conversations:** browser `localStorage` keys `jarvis.convs` (last 8), `jarvis.current`, `jarvis.mode`, `jarvis.interaction` (`renderer.js`)
- **Screenshots:** saved to the OS Pictures folder (`jarvis-<ts>.png`); vision captures go to OS temp and are deleted immediately after use
- `<userData>` resolves via Electron `app.getPath('userData')`

## Authentication & Identity

- **None.** Single-user local app. No login, no tokens, no OAuth, no session management.

## Monitoring & Observability

- **None.** No Sentry/analytics/log shipping. Diagnostics are `console.log` to the terminal; in `--dev` mode the main process mirrors the renderer console and logs `render-process-gone` (`main.js`).
- `dev-verify.log` is a manually captured boot transcript, not an automated log sink.

## CI/CD & Deployment

- **No CI pipeline** (not a git repo; no `.github/`).
- **No installer** — launch via `npm start`, `npm run dev`, or a hand-made Desktop/Start-Menu shortcut to `electron.exe .` (electron-builder deferred — see [[CONCERNS]]).

## Environment Configuration

**Development (only environment — local single-user):**
- Optional env vars (all have defaults): `OLLAMA_HOST`, `JARVIS_STT_MODEL`, `JARVIS_STT_DEVICE`, `JARVIS_STT_COMPUTE`, `JARVIS_STT_CUDA_COMPUTE`, `JARVIS_STT_BEAM`, `OLLAMA_MODELS` (Ollama-side, points models to `D:\ollama\models`)
- Secrets location: **n/a** — there are no secrets anywhere in this project
- External prerequisites: Ollama running with `llama3.2`, `qwen2.5:7b`, `qwen2.5vl:3b` pulled (see [[STACK]])

## Webhooks & Callbacks

- **None incoming or outgoing.**

---

*Integration audit: 2026-06-02*
*Update when adding/removing external services*
