r"""Live wake-word diagnostic. Shows the mic in use and prints openWakeWord
scores in real time while you speak, then gives a verdict.

Usage (close the JARVIS app first so the mic is free):
    voice\.venv\Scripts\python voice\_waketest.py
Then say "HEY JARVIS" clearly, 3-4 times, pausing between.
"""
import sys, os, time, queue
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np
import sounddevice as sd
import config
from engines.wake import WakeWord

FRAME = int(config.MIC_SAMPLE_RATE * config.FRAME_MS / 1000)
DURATION = int(sys.argv[1]) if len(sys.argv) > 1 else 25

print(f"model={config.WAKE_MODEL}  threshold={config.WAKE_THRESHOLD}  duration={DURATION}s")
try:
    dev = sd.query_devices(kind="input")
    print(f"default input mic: [{dev['index']}] {dev['name']}  (sr={int(dev['default_samplerate'])})")
except Exception as e:
    print("mic query failed:", e)
print(">>> Say 'HEY JARVIS' clearly, 3-4 times, with a pause between. <<<\n", flush=True)

wake = WakeWord(config.WAKE_MODEL, config.WAKE_THRESHOLD)
q = queue.Queue()
def cb(indata, n, t, s):
    q.put(indata[:, 0].copy())

mx = 0.0; n = 0; rms_sum = 0.0; rms_peak = 0.0
c05 = c04 = c03 = 0

with sd.InputStream(samplerate=config.MIC_SAMPLE_RATE, channels=1, dtype="int16",
                    blocksize=FRAME, callback=cb):
    t0 = time.time()
    while time.time() - t0 < DURATION:
        try:
            f = q.get(timeout=0.5)
        except queue.Empty:
            continue
        n += 1
        rms = float(np.sqrt(np.mean((f.astype(np.float32) / 32768.0) ** 2)) + 1e-9)
        rms_sum += rms; rms_peak = max(rms_peak, rms)
        sc = wake.score(f)
        mx = max(mx, sc)
        c05 += sc >= 0.5; c04 += sc >= 0.4; c03 += sc >= 0.3
        if sc >= 0.2:
            print(f"  wake={sc:0.3f}  mic_rms={rms:0.4f}  {'#' * int(sc * 40)}", flush=True)

avg_rms = rms_sum / max(n, 1)
print("\n===== SUMMARY =====")
print(f"frames={n}  avg_mic_rms={avg_rms:0.4f}  peak_mic_rms={rms_peak:0.4f}")
print(f"max wake score={mx:0.3f}   frames>=0.5:{c05}  >=0.4:{c04}  >=0.3:{c03}")
if n == 0:
    print("VERDICT: no audio frames captured — mic not delivering to this process.")
elif avg_rms < 0.003 and rms_peak < 0.02:
    print("VERDICT: mic is essentially silent — wrong input device or muted/zero gain. Pick the right mic in Windows Sound settings.")
elif mx >= 0.5:
    print("VERDICT: scores DID cross 0.5 — wake model works on your voice. If the app still won't wake, it's an app-side/mic-contention issue.")
elif mx >= 0.30:
    rec = max(0.25, round(mx - 0.07, 2))
    print(f"VERDICT: peaked at {mx:0.3f}, just under 0.5 — LOWER WAKE_THRESHOLD to ~{rec}.")
else:
    print(f"VERDICT: mic has audio (peak_rms={rms_peak:0.3f}) but wake scores stay low (max {mx:0.3f}). "
          "Try saying 'HEY JARVIS' (two words) closer to the mic; if still low, the model isn't recognizing the phrase here.")
