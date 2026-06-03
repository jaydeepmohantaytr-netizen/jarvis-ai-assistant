"""Piper TTS — streams synthesized speech to the speakers with low latency.

Uses the standalone Piper binary (no fragile pip deps). Audio is read from
Piper's stdout as raw int16 and written straight to the sound card, so playback
starts almost immediately and can be interrupted (barge-in) via stop().
"""
import json
import os
import subprocess
import threading

import sounddevice as sd


class PiperTTS:
    def __init__(self, piper_exe, model_path, data_dir=None):
        self.piper_exe = piper_exe
        self.model_path = model_path
        self.data_dir = data_dir
        self.sample_rate = self._read_sample_rate(model_path)
        self._stop = threading.Event()
        self._lock = threading.Lock()
        self.is_speaking = False

    @staticmethod
    def _read_sample_rate(model_path):
        try:
            with open(model_path + ".json", "r", encoding="utf-8") as f:
                return json.load(f).get("audio", {}).get("sample_rate", 22050)
        except Exception:
            return 22050

    def stop(self):
        """Interrupt current speech (barge-in)."""
        self._stop.set()

    def speak(self, text, on_start=None, on_end=None):
        """Synthesize and play `text`. Blocks until finished or interrupted."""
        text = (text or "").strip()
        if not text:
            return
        with self._lock:
            self._stop.clear()
            args = [self.piper_exe, "-m", self.model_path, "--output-raw"]
            proc = subprocess.Popen(
                args,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                cwd=os.path.dirname(self.piper_exe),  # so espeak-ng-data is found
            )

            def feed():
                try:
                    proc.stdin.write(text.encode("utf-8"))
                    proc.stdin.close()
                except Exception:
                    pass

            threading.Thread(target=feed, daemon=True).start()

            stream = sd.RawOutputStream(samplerate=self.sample_rate, channels=1, dtype="int16")
            stream.start()
            self.is_speaking = True
            if on_start:
                on_start()
            try:
                while not self._stop.is_set():
                    chunk = proc.stdout.read(2048)
                    if not chunk:
                        break
                    stream.write(chunk)
            finally:
                self.is_speaking = False
                try:
                    stream.stop(); stream.close()
                except Exception:
                    pass
                if self._stop.is_set():
                    try: proc.kill()
                    except Exception: pass
                try: proc.wait(timeout=2)
                except Exception: pass
                if on_end:
                    on_end()
