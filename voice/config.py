"""Central config + paths for the JARVIS voice helper."""
import os

HERE = os.path.dirname(os.path.abspath(__file__))


def _load_dotenv():
    """Load an optional project-root .env into os.environ without overriding
    variables already set in the real environment. Zero-dependency. Lets the
    Python helper honour the same .env as the Electron app when run standalone."""
    path = os.path.join(HERE, "..", ".env")
    try:
        with open(path, "r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                key, val = line.split("=", 1)
                key = key.strip()
                val = val.strip().strip('"').strip("'")
                if key:
                    os.environ.setdefault(key, val)
    except FileNotFoundError:
        pass
    except Exception:
        pass


_load_dotenv()

# Piper TTS (standalone binary + voice model)
PIPER_EXE   = os.path.join(HERE, "piper", "piper.exe")
PIPER_DATA  = os.path.join(HERE, "piper", "espeak-ng-data")
VOICE_MODEL = os.path.join(HERE, "models", "en_GB-alan-medium.onnx")

# Speech-to-text (faster-whisper). "medium.en" is the most accurate model that
# still fits the RTX 3050 when loaded as int8_float16 (~half the VRAM of float16,
# ~same accuracy). Drop to "small.en"/"base.en" for lower latency.
STT_MODEL        = os.environ.get("JARVIS_STT_MODEL", "medium.en")
STT_DEVICE       = os.environ.get("JARVIS_STT_DEVICE", "auto")            # auto -> CUDA if available, else CPU
STT_COMPUTE      = os.environ.get("JARVIS_STT_COMPUTE", "int8")           # CPU-fallback compute type
STT_COMPUTE_CUDA = os.environ.get("JARVIS_STT_CUDA_COMPUTE", "int8_float16")  # GPU compute type
STT_BEAM         = int(os.environ.get("JARVIS_STT_BEAM", "5"))           # 1 = fastest/greedy, 5 = more accurate

# Prime Whisper with likely command words + the user's apps -> far fewer mis-hears
# on commands and proper nouns. (Whisper uses this as preceding context.)
STT_PROMPT = (
    "Jarvis voice commands. Open, close, launch, run, switch to. "
    "Apps and sites: Chrome, Brave, Edge, Firefox, Visual Studio Code, VS Code, Steam, Spotify, "
    "Discord, Lunar Client, CurseForge, Feather, LiquidLauncher, Modrinth, Roblox, Antigravity, Kiro, "
    "YouTube, Google, Gmail, Claude, ChatGPT, GitHub, WhatsApp, Notepad, Calculator, File Explorer. "
    "Volume up, volume down, mute, brightness up, brightness down, set brightness, play, pause, resume, "
    "next song, previous track, stop, minimize, maximize, show desktop, switch window, take a screenshot, "
    "lock, sleep, hibernate, shut down, restart, sign out, empty recycle bin, what's on my screen, "
    "set a timer, remind me, what's the time, what's the date, weather, battery, CPU, memory, "
    "study, summary, notes, quiz, flashcards, remember that, new conversation."
)

# Listening mode: always-on (no wake word) vs wake-word gated.
ALWAYS_LISTEN = True             # True = respond whenever you speak; no "Hey Jarvis" needed

# Wake word (only used when ALWAYS_LISTEN is False) — openWakeWord "hey jarvis"
WAKE_MODEL   = "hey_jarvis"
WAKE_THRESHOLD = 0.45

# Audio
MIC_SAMPLE_RATE = 16000          # whisper + wake word expect 16 kHz mono
FRAME_MS = 80                    # mic frame size in ms

# Barge-in: let the user talk over JARVIS to interrupt it while it speaks.
# Hard on laptop speakers (the mic hears JARVIS too) — tune if it self-interrupts
# (raise FACTOR/FLOOR) or won't interrupt (lower them). Headphones work best.
BARGE_ENABLED = True
BARGE_FACTOR  = 2.2              # your voice must be this x louder than its own echo
BARGE_FLOOR   = 0.05            # ...and at least this loud (absolute RMS)
BARGE_FRAMES  = 3                # ...for this many frames in a row (~240 ms)

# Local bridge to Electron
WS_HOST = "127.0.0.1"
WS_PORT = 8765

# Phrases that end an active conversation (back to wake-word mode)
STOP_PHRASES = ("that's it", "thats it", "thank you", "thankyou", "stop listening", "goodbye jarvis")
