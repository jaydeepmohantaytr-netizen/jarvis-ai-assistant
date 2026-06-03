"""Wake-word detection via openWakeWord (pre-trained "hey jarvis", ONNX)."""
import numpy as np
from openwakeword.model import Model


class WakeWord:
    def __init__(self, model_name="hey_jarvis", threshold=0.5):
        # ONNX backend (tflite has no Windows wheels); models pre-downloaded.
        self.model = Model(wakeword_models=[model_name], inference_framework="onnx")
        self.name = model_name
        self.threshold = threshold

    def score(self, frame_int16):
        """frame_int16: 1-D int16 numpy at 16 kHz (e.g. 1280 samples = 80 ms)."""
        scores = self.model.predict(np.asarray(frame_int16, dtype=np.int16))
        # key may be the bare name or a path stem depending on version
        if self.name in scores:
            return float(scores[self.name])
        return float(max(scores.values())) if scores else 0.0

    def triggered(self, frame_int16):
        return self.score(frame_int16) >= self.threshold

    def reset(self):
        try:
            self.model.reset()
        except Exception:
            pass
