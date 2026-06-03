# JARVIS — your own local AI assistant 🟣🔷

A voice **+** text AI assistant that runs **100% on your PC**. It talks with you, tutors you from your own PDFs, controls your apps and system, sees your screen, and remembers what matters — all **offline**. The brain is [Ollama](https://ollama.com); speech recognition and the voice are local too. Nothing leaves your machine.

Built with **Electron** (UI + orchestration) + a small **Python** voice helper + **Ollama** (local LLM), in an Iron-Man-style **arc-reactor HUD** (purple + cyan on near-black).

> **Platform:** Windows 10/11. System control is built on PowerShell + Windows APIs, so it's Windows-only today.

---

## ✨ Features

**Talk or type — voice-first**
- **Always-listening** by default (no wake word): the **arc-reactor HUD** reacts to your voice (idle → listening → thinking → speaking), with ephemeral live captions instead of a chat log.
- Local **GPU speech-to-text** (faster-whisper, `medium.en` on an RTX 3050) + natural **British TTS** (Piper, `en_GB-alan`).
- Replies **stream sentence-by-sentence** to the voice for low latency, and you can **barge in** (talk over JARVIS) to interrupt it. Tap the reactor or press <kbd>Esc</kbd> to stop.
- Works while minimized (the Python helper owns the mic). Switch **Voice On / Muted** in Settings.
- A wake-word mode ("hey jarvis") still exists in code — set `ALWAYS_LISTEN = False` in `voice/config.py` to use it.

**Modes (workspaces)** — switch in the title bar or say *"turn on coding mode"*:

| Mode | Persona | Auto-opens |
|------|---------|-----------|
| General · Writing · Planner · Brainstorm | tuned assistant (llama3.2) | — |
| **Study Tutor** | patient teacher (qwen2.5) | — |
| **Coding** | expert dev (qwen2.5) | VS Code + Chrome + Claude |
| **Gaming** | casual buddy | Steam + Lunar Client |
| **Music** | chill | Spotify |

**📚 Study Tutor 2.0 — a real AI tutor, not a summarizer**
Tap **✦**, pick a PDF, and JARVIS builds an interconnected study system:
- **7 flashcard types** — Basic Recall, Fill-in-the-Blank, Reverse, True/False, Concept-Link, Scenario, and Find-the-Bug — prioritizing important concepts (no trivial/duplicate cards).
- **Spaced repetition** (SM-2): grade each card **Again / Hard / Good / Easy**; JARVIS schedules the next review and tracks a **0–100 memory-strength** score (Weak → Learning → Strong → Mastered).
- **Adaptive quizzes** — 5 difficulties (**Beginner → Nightmare**) × 6 types (MCQ / Short / Long / Mixed / Rapid-Fire / Case Study). Weak topics get more questions; repeated misses trigger a remediation round; strong scores level you up.
- **Post-quiz analysis** — score, accuracy, per-topic breakdown, weak/strong areas, and one-tap **"make flashcards from my mistakes."**
- **Smart Revision** — one-page summary, notes, key definitions, formulas, and likely exam questions.
- **Insights dashboard** — retention, study time, cards mastered, strongest/weakest topics.
- **⚔️ Knowledge Boss Battle** — an adaptive, timed exam (15 / 25 / 50 questions) with traps and reasoning. Pass to earn **+1000 XP** and climb the ranks (Novice → Legend).

**👁 Sees your screen** — say *"what's on my screen"* / *"read this error"* (or the **◉** button). JARVIS captures the screen and a local **vision model** (`qwen2.5vl`) reads it — on-screen text, errors, UI — then answers. It briefly hides its own window first.

**🖥 Controls your PC** (voice or text)
- `open chrome` · `open spotify` · `close discord` · `search for …`
- `volume up` / `mute`, `set brightness to 40`, `play` / `pause` / `next track`
- `minimize` / `show desktop` / `switch window`, `lock`, `go to sleep`, `take a screenshot`
- Anything else imperative is turned into a PowerShell action by the LLM and **run instantly** — **except destructive commands** (delete, format, shutdown, registry edits…), which always **ask for confirmation** first.

**🗓 Daily helpers** — `what's the time/date`, `set a timer for 5 minutes`, `remind me to … in 20 minutes` (**survives restart**), `good morning` / `brief me` (time, date, weather, reminders), `what's in my clipboard`.

**🧠 Memory** — say *"remember …"*, or JARVIS **learns durable facts from your chats automatically**. View/edit in the Memory panel (**▤**). Saved to disk and fed into every reply.

---

## 🚀 Run it

**Prerequisites**
- **[Ollama](https://ollama.com)** running (**v0.30+** — older builds silently run on CPU on newer NVIDIA drivers), with these models:
  ```bash
  ollama pull llama3.2      # fast chat + command interpreter
  ollama pull qwen2.5:7b    # study tutor / coding depth
  ollama pull qwen2.5vl:3b  # screen vision
  ```
- **Node.js** 18+ and **Python** 3.10+.

**First-time setup**
```bash
npm install
python -m venv voice/.venv
voice/.venv/Scripts/python -m pip install -r voice/requirements.txt
cp .env.example .env          # optional — only if you want to change defaults
```
> The Piper TTS binary and voice model live in `voice/piper/` and `voice/models/`. The Whisper STT model auto-downloads on first run.

**Start**
```bash
npm start          # production
npm run dev        # with DevTools + console mirrored to the terminal
```

---

## ⚙️ Configuration

All settings have sensible defaults — JARVIS runs with **no `.env` at all**. To override, copy `.env.example` to `.env` and edit. Real OS environment variables always take precedence over `.env`.

| Variable | Default | What it does |
|----------|---------|--------------|
| `OLLAMA_HOST` | `http://127.0.0.1:11434` | Ollama server URL (scheme optional). |
| `OLLAMA_MODELS` | *(Ollama default)* | Where Ollama stores models — set on the **Ollama process**, not just here, e.g. `D:\ollama\models`. |
| `JARVIS_STT_MODEL` | `medium.en` | Whisper model size — `small.en` (faster) … `large-v3` (most accurate). |
| `JARVIS_STT_DEVICE` | `auto` | `auto` → CUDA if available, else CPU. Force with `cuda` / `cpu`. |
| `JARVIS_STT_COMPUTE` | `int8` | CPU compute type. |
| `JARVIS_STT_CUDA_COMPUTE` | `int8_float16` | GPU compute type (~half the VRAM of fp16). |
| `JARVIS_STT_BEAM` | `5` | Whisper beam size — `1` = fastest, `5` = more accurate. |

More voice tunables (barge-in sensitivity, silence timing, wake word) live in **`voice/config.py`**.

---

## 🧠 Architecture

```
┌──────────────── Electron app (arc-reactor HUD) ───────────────┐
│  Renderer (UI + controller)  ⇄  Main process (Node)           │
│   reactor + captions, command         IPC, app/website        │
│   parsing, study tutor, memory         launcher, PowerShell    │
│                                        engine, screenshots,    │
│                                        reminders, PDF, vision   │
└───────────────┬──────────────────────────────┬────────────────┘
                │                              │
        Ollama (the brain)         Python voice helper (WebSocket :8765)
   llama3.2 / qwen2.5 / qwen2.5vl   Whisper STT (GPU) · Piper TTS · always-listening
        HTTP, streaming             owns the mic → works minimized · barge-in
```

## 📁 Project layout
```
src/main/      main.js · preload.js · ollama.js          Electron main, IPC, LLM client, PowerShell engine
src/renderer/  index.html · styles.css · renderer.js      Arc-reactor HUD + app controller
               reactor.js · markdown.js                   Mic-driven particle visualizer + MD renderer
               srs.js · study.js                          Study Tutor 2.0 (spaced repetition + tutor UI)
voice/         jarvis_voice.py · config.py                Voice sidecar (mic loop + WebSocket server)
               engines/{stt,tts,wake}.py                  faster-whisper · Piper · openWakeWord
.env.example                                              Documented, optional environment overrides
```

## 🔧 Troubleshooting
- **Status pill says "Ollama offline"** → start Ollama, then click the pill to reconnect.
- **Chat / vision slow (CPU-bound)** → run `ollama ps`; if it says `100% CPU`, update Ollama to **≥ 0.30** (older builds can't detect newer NVIDIA drivers and silently use CPU). Run plain `ollama serve` with `OLLAMA_MODELS` set in the environment — the tray `ollama app.exe` ignores `OLLAMA_MODELS`.
- **Speech on CPU instead of GPU** → ensure `nvidia-cudnn-cu12` + `nvidia-cublas-cu12` are installed in `voice/.venv`; it auto-falls back to CPU otherwise.
- **"See My Screen" says no vision model** → `ollama pull qwen2.5vl:3b`.
- **Mic busy when running voice diagnostics** → close the app first (the sidecar owns the mic). See `voice/sttest.bat` / `voice/waketest.bat`.
- Personal data lives in your user-data folder: `jarvis-memory.json`, `jarvis-reminders.json` (never in this repo).

---

*Everything local. Everything yours.* 🟣🔷
