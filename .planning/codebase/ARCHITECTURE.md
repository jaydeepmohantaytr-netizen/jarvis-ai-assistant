# Architecture

**Analysis Date:** 2026-06-02

## Pattern Overview

**Overall:** Local-first, multi-process desktop assistant. An Electron app
(Node main + Chromium renderer) orchestrates two cooperating local processes — an
external **Ollama** inference server (HTTP) and a **Python voice sidecar**
(WebSocket) — with **PowerShell** as the on-demand system-control engine.

**Key Characteristics:**
- Event-driven across process boundaries (IPC + WebSocket + HTTP streaming)
- No bundler, no framework — vanilla JS/HTML/CSS in the renderer (see [[STACK]])
- Renderer is a "thick controller": it owns conversation state, command parsing, and orchestration; main is a thin services/IPC layer
- Best-effort resilience — pervasive `try/catch` swallow, graceful degradation when Ollama/voice/GPU are absent
- Privacy boundary is the machine: everything runs on `127.0.0.1` (one anonymous weather call aside)

## Layers

**Renderer (UI + controller) — `src/renderer/renderer.js`:**
- Purpose: the actual application logic. Renders the arc-reactor HUD, parses commands, drives the LLM, manages conversation/memory/study, reacts to voice events
- Contains: `send()` pipeline, `tryCommand()` parser, `tryLLMCommand()`, study tutor, memory extraction, telemetry polling, voice event handling
- Depends on: the `window.jarvis` bridge only (cannot touch Node directly)
- Used by: the user (DOM events) and the voice sidecar (via `voice:event` → `handleVoiceEvent`)

**Preload (security boundary) — `src/main/preload.js`:**
- Purpose: the *only* bridge between sandboxed renderer and Node. Whitelists every capability onto `window.jarvis`
- Contains: `contextBridge.exposeInMainWorld('jarvis', {...})`, chat stream handler routing by `requestId`
- Depends on: `ipcRenderer`
- Used by: renderer

**Main (Node services) — `src/main/main.js`, `src/main/ollama.js`:**
- Purpose: privileged operations — window, Ollama client, voice sidecar lifecycle, persistence, PDF, all PC control
- Contains: ~25 IPC handlers, the app-launch index/resolver, `runPS()`/`capturePng()`, reminder scheduler, memory store
- Depends on: Electron APIs, `child_process` (PowerShell/Python), `ws`, `pdf-parse`, `fetch` (Ollama/weather)
- Used by: preload (via IPC)

**Voice sidecar (audio I/O) — `voice/jarvis_voice.py` + `voice/engines/`:**
- Purpose: owns the mic so listening works while minimized; STT in, TTS out, optional wake word, barge-in
- Contains: `VoiceEngine` thread (capture/endpoint/transcribe/speak loop), WebSocket server, Piper/Whisper/WakeWord engine wrappers
- Depends on: `sounddevice`, `faster-whisper`, `openwakeword`, `websockets`, Piper binary
- Used by: Electron main (spawns it, talks over WS)

**Inference (external) — Ollama server:**
- Purpose: all LLM/vision generation
- Used by: main's `ollama.js`; never contacted directly by the renderer

## Data Flow

**Voice turn (always-listening, `ALWAYS_LISTEN = True`):**
1. `VoiceEngine._tick_always` → `_capture()` records an utterance (energy endpointing, ~240ms pre-roll, `_is_noise` filter)
2. `stt.transcribe()` (Whisper, GPU) → text → WS `{type:"transcript"}`
3. Main forwards as `voice:event` → renderer `onVoiceTranscript()` → `send(text, {speak:true})`
4. `send()` streams from Ollama; each completed sentence is flushed to TTS via `voiceSpeak` (perceived-latency win)
5. Python `_speak_until_done` plays the speech queue sentence-by-sentence; `_barge_monitor` watches the mic to allow interruption
6. `voiceSpeakDone()` ends the turn; reactor returns to rest

**Text turn:** `input` Enter → `send()` → (command checks) → Ollama stream → captions render Markdown; no TTS unless interaction is voice/both.

**Command pipeline (the heart of `send()`):**
1. Pending confirmation? → `resolvePending()` (yes/no)
2. Screen question? → `askScreen()` (vision)
3. `tryCommand()` — ~40 regex built-ins (open/close app, volume, media, brightness, windows, power, timers, reminders, briefing, clipboard, modes…) → returns ack | `HANDLED` (confirm took over) | `null`
4. `looksLikeCommand()` (ACTION_RE)? → `tryLLMCommand()` asks the fast model for `{run,cmd,say,danger}` JSON → runs PowerShell (confirm if danger)
5. "remember …"? → store fact
6. Otherwise → normal LLM chat; every ~3 turns `maybeExtractMemory()` mines durable facts

**Screen vision:** `sys:visionGrab` hides the window 240ms, GDI+ captures, downscales ≤1280px, returns base64 → sent as `images[]` to the best installed vision model (`visionModel()` ranking).

**State Management:**
- Conversations: in-memory array, persisted to `localStorage` (last 8 convs, last 20 msgs/payload)
- Assistant memory + reminders: JSON files in `userData` (main process)
- Voice/UI state: a single `data-state` on the reactor element drives all animation; mirrored to `window.Reactor`

## Key Abstractions

**`window.jarvis` bridge:**
- Purpose: the complete, whitelisted renderer→main API surface
- Examples: `jarvis.chat()`, `jarvis.sysExec()`, `jarvis.voiceSpeak()`, `jarvis.onVoiceEvent()`
- Pattern: contextBridge facade over `ipcRenderer.invoke/send/on`

**IPC channel namespacing (`domain:action`):**
- Examples: `chat:send`/`chat:chunk`/`chat:done`, `sys:launch`/`sys:exec`, `voice:speak`, `reminder:add`, `memory:get`
- Pattern: `ipcMain.handle` for request/response, `ipcMain.on` for fire-and-forget + push events

**WebSocket JSON protocol:**
- Purpose: decoupled, language-agnostic bridge to the Python mic process
- Pattern: typed messages (`{type, ...}`); see [[INTEGRATIONS]]

**`MODES` table (`renderer.js`):**
- Purpose: workspace = persona prompt + auto-picked model + apps to launch
- Examples: General/Study/Coding/Writing/Planner/Brainstorm/Gaming/Music
- Pattern: data-driven; `buildSystemPrompt()` composes base identity + mode + remembered facts

**`send()` orchestrator + `HANDLED` sentinel:**
- Purpose: single entry for all user input; the sentinel lets `tryCommand` signal "confirm flow owns the turn"

## Entry Points

**Electron app — `src/main/main.js`:**
- Triggers: `electron .` / `npm start`
- Responsibilities: create frameless window, wire IPC, grant local permissions, warm app index, reschedule reminders

**UI — `src/renderer/index.html` → `reactor.js` → `renderer.js`:**
- Triggers: window load
- Responsibilities: boot reactor, connect Ollama, load memory, start voice + telemetry, bind all UI

**Voice sidecar — `voice/jarvis_voice.py`:**
- Triggers: spawned by main when voice is enabled
- Responsibilities: load engines, calibrate mic, serve WS, run the capture/speak loop

## Error Handling

**Strategy:** Best-effort, non-fatal. Almost every external/native call is wrapped in `try/catch` (or Python `try/except`) that swallows and degrades rather than crashing. Streaming errors surface as a red caption + spoken-done signal.

**Patterns:**
- Main IPC handlers return `{ ok: false, error }` shapes instead of throwing across the bridge
- `ollama.js` ignores partial/garbled stream lines (`SyntaxError`) but rethrows real model errors
- Abort: in-flight chats tracked in `activeChats` Map by `requestId`, cancelled via `AbortController`
- Voice: reconnect loop on WS drop; engines fall back (STT CUDA→CPU)

## Cross-Cutting Concerns

**Logging:** `console.log` only; `--dev` mirrors renderer console to terminal. No structured logging.

**Validation:** Light. Command intent via regex (`ACTION_RE`/`DANGER_RE`); numeric inputs (brightness/volume) clamped. PowerShell strings are interpolated — see injection note in [[CONCERNS]].

**Security boundary:** `contextIsolation: true`, `nodeIntegration: false`, frameless window. Permission handlers currently allow all requests (mic for the reactor visualizer) — see [[CONCERNS]].

**Speech shaping:** `stripForSpeech()` strips Markdown before TTS so code/formatting isn't read aloud.

---

*Architecture analysis: 2026-06-02*
*Update when major patterns change*
