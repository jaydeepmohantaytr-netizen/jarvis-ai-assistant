# JARVIS — local AI assistant

Your own **Jarvis**: a voice + text AI assistant that runs **100% on your PC**. It chats, tutors you from your own PDFs, opens your apps, and remembers what matters — all offline. The brain is [Ollama](https://ollama.com); speech recognition and the voice are local too. Nothing leaves your machine.

Built with **Electron** (UI + orchestration) + a small **Python** voice helper + **Ollama** (local LLM), in a purple/cyan command-deck UI.

---

## ✨ Features

**Talk or type**
- Wake word **"Jarvis"**, then it keeps listening until you say *"that's it"* / *"thank you."*
- Local **GPU speech-to-text** (faster-whisper on your RTX 3050, ~0.1 s) + natural **British TTS** (Piper).
- Works while the window is **minimized**. Interaction modes: **Text only / Voice only / Text + Voice**.

**Modes (workspaces)** — switch in the title bar or say *"turn on coding mode"*:
| Mode | Persona | Opens |
|------|---------|-------|
| General · Writing · Planner · Brainstorm | tuned assistant | — |
| **Study Tutor** | patient teacher (qwen2.5) | — |
| **Coding** | expert dev (qwen2.5) | VS Code + Chrome + Claude |
| **Gaming** | casual | Steam + Lunar Client |
| **Music** | chill | Spotify |

**Study tutor** — tap 📎, pick a PDF → **Summary · Notes · interactive Quiz · flip Flashcards**.

**Sees your screen** — say *"what's on my screen"* / *"look at this error"* / *"read my screen"* (or the **👁 See My Screen** sidebar button). JARVIS captures your screen and a local **vision model** (`qwen2.5vl`) reads it — on-screen text, errors, UI — and answers. It briefly hides its own window first so it doesn't get in the way.

**Controls your PC** (voice or text):
- `open chrome` / `open lunar client` / `open spotify` / `open claude` — launches any installed app or site.
- `close discord` · `take a screenshot` · `volume up` / `mute` · `lock` / `go to sleep` · `search for …`

**Daily helpers**
- `what's the time` / `what's the date`, `set a timer for 5 minutes`, `remind me to … in 20 minutes` (**survives restart**).
- `good morning` / `brief me` → time, date, weather, and your reminders.
- `what's in my clipboard`, `remember my clipboard`.

**Memory** — say *"remember …"*, or it **learns facts from your chats automatically**. View/edit in the 🧠 Memory panel. Saved to disk, fed into every reply.

---

## 🚀 Run it

**Easiest:** double-click the **JARVIS** shortcut on your Desktop.

**Or from a terminal:**
```bash
npm start
```

**Prerequisites**
- **[Ollama](https://ollama.com)** running, with models:
  ```bash
  ollama pull llama3.2      # fast chat
  ollama pull qwen2.5:7b    # study / coding depth
  ollama pull qwen2.5vl:3b  # screen vision (reads your screen)
  ```
  > **GPU note:** needs **Ollama ≥ 0.30** to use an RTX 3050 (compute capability 8.6) — older builds silently run on CPU.
- **Node.js** 18+ and **Python** 3.10+ (the voice helper sets up its own virtual env in `voice/.venv`).

First-time setup, if cloning fresh:
```bash
npm install
python -m venv voice/.venv
voice/.venv/Scripts/python -m pip install -r voice/requirements.txt
```

---

## 🧠 Architecture

```
┌──────────────── Electron app (purple/cyan UI) ────────────────┐
│  Renderer (UI)  ⇄  Main process (Node)                         │
│                     • app/website launcher, reminders,        │
│                       screenshots, memory, PDF ingest         │
│                     • talks to the brain + voice helper        │
└───────────────┬───────────────────────────┬───────────────────┘
                │                           │
        Ollama (brain)            Python voice helper (WebSocket :8765)
     llama3.2 / qwen2.5           wake word · Whisper STT (GPU) · Piper TTS
                                  owns the mic → works minimized
```

## 📁 Project layout
```
src/main/      main.js · preload.js · ollama.js     (Electron + IPC + LLM client)
src/renderer/  index.html · styles.css · renderer.js · markdown.js
voice/         jarvis_voice.py · config.py · engines/{tts,stt,wake}.py · requirements.txt
```

## 🔧 Troubleshooting
- **Status pill says "Ollama offline"** → start Ollama, then click the pill to reconnect.
- **No voice** → check the mic isn't muted; the mic button (bottom-right) toggles voice; the bottom tag switches Text/Voice modes.
- **Speech on CPU instead of GPU** → ensure `nvidia-cudnn-cu12` + `nvidia-cublas-cu12` are installed in `voice/.venv`; it auto-falls back to CPU otherwise.
- **Chat / vision slow (CPU-bound)** → run `ollama ps`; if it says `100% CPU`, the LLM isn't on your GPU. Update Ollama to **≥ 0.30** (older builds can't detect newer NVIDIA drivers and silently use CPU). Confirm in the `ollama serve` log: `total_vram` should be non-zero.
- **"See My Screen" says no vision model** → `ollama pull qwen2.5vl:3b` (reads text well) or `ollama pull moondream` (faster, weaker at text).
- Data lives in your user-data folder: `jarvis-memory.json`, `jarvis-reminders.json`.

*Everything local. Everything yours.* 🟣🔷
