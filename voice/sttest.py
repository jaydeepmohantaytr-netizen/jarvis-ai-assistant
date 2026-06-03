r"""Live STT test — say a few commands and see EXACTLY what Whisper hears,
plus the audio level. Reveals whether mis-hearing is a mic/audio problem.

Close the JARVIS app first (frees the mic), then double-click sttest.bat.
"""
import sys, os, time, queue
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
import numpy as np
import sounddevice as sd
import config
from engines.stt import WhisperSTT

FRAME = int(config.MIC_SAMPLE_RATE * config.FRAME_MS / 1000)
N = int(sys.argv[1]) if len(sys.argv) > 1 else 5

print("loading", config.STT_MODEL, "(first time can take a few seconds)…", flush=True)
stt = WhisperSTT(config.STT_MODEL, config.STT_DEVICE, config.STT_COMPUTE,
                 getattr(config, "STT_BEAM", 5), getattr(config, "STT_COMPUTE_CUDA", "int8_float16"),
                 getattr(config, "STT_PROMPT", None))
print(f"STT model: {config.STT_MODEL} on {stt.device.upper()} ({stt.compute_type}), beam {stt.beam_size}")
try:
    d = sd.query_devices(kind="input")
    print(f"mic in use: [{d['index']}] {d['name']}")
except Exception as e:
    print("mic query failed:", e)
print("\n--- all input devices (in case the wrong one is default) ---")
try:
    for i, dev in enumerate(sd.query_devices()):
        if dev.get("max_input_channels", 0) > 0:
            print(f"  [{i}] {dev['name']}")
except Exception as e:
    print("  (could not list:", e, ")")

q = queue.Queue()
def cb(indata, n, t, s): q.put(indata[:, 0].copy())
def rms(f): x = f.astype(np.float32) / 32768.0; return float(np.sqrt(np.mean(x * x)) + 1e-9)

def capture(thr):
    collected, started, pre = [], False, []
    t0 = last = time.time()
    while True:
        try: f = q.get(timeout=0.5)
        except queue.Empty: f = None
        now = time.time()
        if f is None:
            if not started and now - t0 > 8: return None
            continue
        loud = rms(f) > thr
        if not started:
            pre.append(f); pre = pre[-3:]
            if loud: started = True; last = now; collected += pre; pre = []
            elif now - t0 > 8: return None
        else:
            collected.append(f)
            if loud: last = now
            elif now - last > 0.55: break
            if now - t0 > 14: break
    return np.concatenate(collected).astype(np.float32) / 32768.0 if collected else None

with sd.InputStream(samplerate=config.MIC_SAMPLE_RATE, channels=1, dtype="int16", blocksize=FRAME, callback=cb):
    base = []
    for _ in range(8):
        try: base.append(rms(q.get(timeout=0.5)))
        except queue.Empty: pass
    thr = max((np.median(base) if base else 0.005) * 4, 0.012)
    print(f"\n(silent noise floor ~{np.median(base) if base else 0:.4f}, trigger threshold {thr:.4f})")
    print(f"\n>>> Say {N} short commands, one at a time, pausing between. Suggested:")
    print('    "open chrome"   "what is the time"   "volume up"   "set a timer for five minutes"   "what is on my screen"\n', flush=True)
    for i in range(1, N + 1):
        print(f"[{i}/{N}] listening… speak now.", flush=True)
        audio = capture(thr)
        if audio is None:
            print("   -> heard nothing (mic too quiet / didn't trigger)\n", flush=True); continue
        peak = float(np.max(np.abs(audio)))
        t = time.time(); txt = stt.transcribe(audio); dt = time.time() - t
        warn = "  [VERY QUIET]" if peak < 0.05 else ("  [clipping]" if peak > 0.98 else "")
        print(f"   peak={peak:.3f}{warn}  len={len(audio)/16000:.1f}s  stt={dt:.2f}s  ->  \"{txt}\"\n", flush=True)

print("Done. Copy what you SAID vs what it HEARD (the lines above) back to the chat.")
