"""Self-test: TTS -> (STT + wake word), no live microphone needed.

Synthesizes a phrase with Piper, then runs it through Whisper (transcription)
and openWakeWord (wake detection) to confirm both engines work on this machine.
"""
import os
import subprocess
import sys
import tempfile

import numpy as np
from scipy.io import wavfile
from scipy.signal import resample_poly

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import config  # noqa: E402

PHRASE = "Hey Jarvis. Testing one two three four."


def main():
    # 1) TTS -> wav
    wav_path = os.path.join(tempfile.gettempdir(), "jarvis_selftest.wav")
    subprocess.run(
        [config.PIPER_EXE, "-m", config.VOICE_MODEL, "-f", wav_path],
        input=PHRASE.encode("utf-8"),
        cwd=os.path.dirname(config.PIPER_EXE),
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    sr, data = wavfile.read(wav_path)
    if data.ndim > 1:
        data = data[:, 0]
    print(f"[TTS ] {len(data)} samples @ {sr} Hz")

    # to 16 kHz mono float32
    audio16 = resample_poly(data.astype(np.float32), 16000, sr)
    audio16 = np.clip(audio16 / 32768.0, -1.0, 1.0).astype(np.float32)

    # 2) STT
    from engines.stt import WhisperSTT
    print(f"[STT ] loading '{config.STT_MODEL}' ({config.STT_DEVICE}/{config.STT_COMPUTE})...")
    stt = WhisperSTT(config.STT_MODEL, config.STT_DEVICE, config.STT_COMPUTE)
    text = stt.transcribe(audio16)
    print(f"[STT ] heard -> {text!r}")

    # 3) Wake word: feed 80 ms frames, report peak score
    from engines.wake import WakeWord
    ww = WakeWord(config.WAKE_MODEL, config.WAKE_THRESHOLD)
    int16 = (audio16 * 32767).astype(np.int16)
    peak = 0.0
    for i in range(0, len(int16) - 1280, 1280):
        peak = max(peak, ww.score(int16[i:i + 1280]))
    print(f"[WAKE] peak 'hey jarvis' score = {peak:.3f}  (threshold {config.WAKE_THRESHOLD})")

    print("SELFTEST DONE")


if __name__ == "__main__":
    main()
