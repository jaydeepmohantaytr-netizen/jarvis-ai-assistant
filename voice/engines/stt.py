"""Speech-to-text via faster-whisper (CTranslate2).

Tries CUDA first (RTX 3050 → much lower latency) and falls back to CPU if the
GPU libraries are missing or fail to load, so it never breaks.
"""
import os

import numpy as np
from faster_whisper import WhisperModel


def _add_cuda_dlls():
    """Put pip-installed cuDNN/cuBLAS DLLs on the Windows search path.

    `nvidia` is a PEP-420 namespace package (no __file__), so resolve its
    directories via __path__ and add every nvidia/<lib>/bin folder found.
    """
    try:
        import nvidia
        for base in list(getattr(nvidia, "__path__", [])):
            try:
                for sub in os.listdir(base):
                    d = os.path.join(base, sub, "bin")
                    if os.path.isdir(d):
                        try:
                            os.add_dll_directory(d)
                        except Exception:
                            pass
                        os.environ["PATH"] = d + os.pathsep + os.environ.get("PATH", "")
            except Exception:
                pass
    except Exception:
        pass


class WhisperSTT:
    def __init__(self, model_size="medium.en", device="auto", compute_type="int8",
                 beam_size=5, cuda_compute="int8_float16", initial_prompt=None):
        _add_cuda_dlls()
        self.beam_size = max(1, int(beam_size))
        self.prompt = initial_prompt or None
        order = ["cuda", "cpu"] if device in ("auto", "cuda") else ["cpu"]
        err = None
        for dev in order:
            try:
                ct = cuda_compute if dev == "cuda" else compute_type
                self.model = WhisperModel(model_size, device=dev, compute_type=ct)
                self.device = dev
                self.compute_type = ct
                return
            except Exception as e:
                err = e
        raise err

    def transcribe(self, audio_f32):
        """audio_f32: 1-D float32 numpy, 16 kHz mono, range [-1, 1]. Returns text."""
        if audio_f32 is None or len(audio_f32) == 0:
            return ""
        audio_f32 = np.asarray(audio_f32, dtype=np.float32)
        # Boost a quiet mic toward full scale so Whisper hears it clearly (big
        # accuracy win for low-gain laptop mics). Peak-normalize, capped so we
        # don't blow up background noise.
        peak = float(np.max(np.abs(audio_f32))) if audio_f32.size else 0.0
        if 0.0 < peak < 0.5:
            audio_f32 = audio_f32 * min(0.95 / peak, 20.0)
        segments, _ = self.model.transcribe(
            audio_f32,
            language="en",
            beam_size=self.beam_size,
            condition_on_previous_text=False,
            vad_filter=True,
            initial_prompt=self.prompt,
        )
        return "".join(s.text for s in segments).strip()
