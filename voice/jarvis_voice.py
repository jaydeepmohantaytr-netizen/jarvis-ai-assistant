"""JARVIS voice helper — owns the microphone and runs the full loop:

    wake word  ->  listen  ->  transcribe  ->  (Electron asks the LLM)  ->  speak

It bridges to Electron over a local WebSocket. Because this process owns the mic
independently of the Electron window, listening keeps working while minimized.

Protocol (JSON over ws://127.0.0.1:8765):
  Python -> Electron:
    {"type":"ready"}
    {"type":"state","state":"idle|listening|thinking|speaking"}
    {"type":"wake"}
    {"type":"transcript","text":"..."}      # the user's spoken message
    {"type":"info"/"error","message":"..."}
  Electron -> Python:
    {"type":"speak","text":"..."}           # speak an LLM reply
    {"type":"stop_speaking"}                # cancel TTS (barge-in)
    {"type":"set_listening","on":true}      # enable / disable the loop
"""
import asyncio
import json
import os
import queue
import sys
import threading
import time

os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")

import numpy as np
import sounddevice as sd
import websockets

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import config
from engines.tts import PiperTTS
from engines.stt import WhisperSTT
from engines.wake import WakeWord

FRAME = int(config.MIC_SAMPLE_RATE * config.FRAME_MS / 1000)  # 1280 samples @ 80 ms
_DONE = object()  # sentinel queued after the last chunk of a spoken reply


class VoiceEngine(threading.Thread):
    def __init__(self, send_event):
        super().__init__(daemon=True)
        self.send_event = send_event
        self.frames = queue.Queue()
        self.enabled = True
        self.state = None
        self.threshold = 0.012
        self._speak_q = queue.Queue()   # text chunks (sentences) to speak, + _DONE sentinel
        self._barged = False            # set when the user talks over JARVIS
        self._speaking_phase = False    # true while a reply is being spoken
        self.ready = False
        self.tts = self.stt = self.wake = None

    # ---- commands from the WebSocket side ----
    def on_speak(self, text):
        if text:
            self._speak_q.put(text)

    def on_speak_done(self):
        self._speak_q.put(_DONE)

    def _clear_speak_q(self):
        try:
            while True:
                self._speak_q.get_nowait()
        except queue.Empty:
            pass

    def on_stop_speaking(self):
        self._clear_speak_q()
        if self.tts:
            self.tts.stop()
        self._speak_q.put(_DONE)   # unblock any in-progress speaking loop

    def set_enabled(self, on):
        self.enabled = on
        if not on:
            self._clear_speak_q()
            if self.tts:
                self.tts.stop()
            self._speak_q.put(_DONE)

    # ---- helpers ----
    def set_state(self, s):
        if s != self.state:
            self.state = s
            self.send_event({"type": "state", "state": s})

    def _mic_cb(self, indata, n, t, status):
        self.frames.put(indata[:, 0].copy())

    @staticmethod
    def _rms(frame):
        x = frame.astype(np.float32) / 32768.0
        return float(np.sqrt(np.mean(x * x)) + 1e-9)

    def _frame(self, timeout=1.0):
        try:
            return self.frames.get(timeout=timeout)
        except queue.Empty:
            return None

    def _drain(self):
        try:
            while True:
                self.frames.get_nowait()
        except queue.Empty:
            pass

    def _barge_monitor(self):
        """Runs on its own thread WHILE JARVIS speaks. Watches the mic and, if the
        user clearly talks over the speech, stops it (barge-in). Also consumes the
        mic frames so JARVIS doesn't transcribe its own voice afterwards. Adaptive:
        learns its own echo level first, then trips on a sustained spike above it."""
        if not getattr(config, "BARGE_ENABLED", True):
            while self._speaking_phase and not self._barged:
                self._frame(timeout=0.2)   # still drain so we don't hear ourselves
            return
        factor = getattr(config, "BARGE_FACTOR", 2.2)
        floor = getattr(config, "BARGE_FLOOR", 0.05)
        need = getattr(config, "BARGE_FRAMES", 3)
        bleed, warm, loud = None, 0, 0
        while self._speaking_phase and not self._barged:
            f = self._frame(timeout=0.2)
            if f is None:
                continue
            r = self._rms(f)
            if bleed is None:
                bleed = r
                continue
            if warm < 5:                       # learn the loudest echo level first (~400 ms)
                bleed = max(bleed, r); warm += 1
                continue
            if r > max(bleed * factor, floor):
                loud += 1
                if loud >= need:
                    self._barged = True
                    try: self.tts.stop()
                    except Exception: pass
                    return
            else:
                loud = 0
                bleed = 0.9 * bleed + 0.1 * r  # slowly track its own speech bleed

    def _speak_until_done(self, first_wait):
        """Play queued speech chunks (the LLM reply, streamed sentence-by-sentence)
        until _DONE, the stream stalls, or the user barges in. Talking after the
        FIRST sentence (not the whole reply) is the latency win; the barge monitor
        lets the user cut in mid-sentence."""
        self._barged = False
        self._speaking_phase = True
        mon = threading.Thread(target=self._barge_monitor, daemon=True)
        mon.start()
        spoke = False
        wait = first_wait
        while self.enabled and not self._barged:
            try:
                item = self._speak_q.get(timeout=wait)
            except queue.Empty:
                break                 # nothing (more) arriving -> reply is over
            if item is _DONE:
                break
            wait = 8.0                # safety net for the gap while the next sentence generates
            self.set_state("speaking")
            self.tts.speak(item)
            spoke = True
            if self._barged:
                break
        self._speaking_phase = False
        try: mon.join(timeout=0.6)
        except Exception: pass
        if self._barged:
            self._clear_speak_q()
            self.send_event({"type": "info", "message": "interrupted"})
        self._drain()                 # discard any leftover mic audio
        return spoke

    # ---- main thread ----
    def run(self):
        self.send_event({"type": "info", "message": "loading voice models…"})
        self.tts = PiperTTS(config.PIPER_EXE, config.VOICE_MODEL)
        self.stt = WhisperSTT(config.STT_MODEL, config.STT_DEVICE, config.STT_COMPUTE,
                              getattr(config, "STT_BEAM", 5), getattr(config, "STT_COMPUTE_CUDA", "int8_float16"),
                              getattr(config, "STT_PROMPT", None))
        self.send_event({"type": "info", "message": f"speech engine on {self.stt.device.upper()}"})
        if not getattr(config, "ALWAYS_LISTEN", True):
            self.wake = WakeWord(config.WAKE_MODEL, config.WAKE_THRESHOLD)

        stream = sd.InputStream(samplerate=config.MIC_SAMPLE_RATE, channels=1,
                                dtype="int16", blocksize=FRAME, callback=self._mic_cb)
        stream.start()
        self._calibrate()
        self.ready = True
        self.send_event({"type": "ready"})
        try:
            self._loop()
        finally:
            stream.stop(); stream.close()

    def _calibrate(self):
        samples = []
        for _ in range(8):
            f = self._frame(timeout=0.5)
            if f is not None:
                samples.append(self._rms(f))
        base = float(np.median(samples)) if samples else 0.005
        self.threshold = max(base * 4.0, 0.012)
        self.send_event({"type": "info", "message": f"mic ready (vad≈{self.threshold:.3f})"})

    # Whisper hallucinates short stock phrases on silence/noise — drop those so
    # always-listening doesn't reply to nothing.
    _NOISE = {"you", "thank you", "thank you.", "thanks", "thanks for watching",
              "thanks for watching!", "bye", "bye.", ".", "..", "...", "uh", "um",
              "hmm", "you.", "the", "i", "so"}

    @classmethod
    def _is_noise(cls, text):
        t = text.strip().lower()
        return len(t.strip(".,!?…")) < 2 or t in cls._NOISE

    def _loop(self):
        always = getattr(config, "ALWAYS_LISTEN", True)
        while True:
            if not self.enabled:
                self._drain(); time.sleep(0.1); continue
            if always:
                self._tick_always()
            else:
                self._tick_wake()

    def _tick_always(self):
        """No wake word: capture whatever is spoken and respond to it."""
        if not self._speak_q.empty():                 # proactive speech (acks/reminders)
            self.set_state("idle"); self._speak_until_done(first_wait=0.1); return
        self.set_state("idle")                         # resting; reactor breathes
        text = self._capture()                         # flips to "listening" once you speak
        if not self.enabled:
            return
        if not self._speak_q.empty():                  # speech queued while we waited
            self._speak_until_done(first_wait=0.1); return
        if not text or self._is_noise(text):
            return
        self.send_event({"type": "transcript", "text": text})
        self.set_state("thinking")
        self._clear_speak_q()
        self._speak_until_done(first_wait=90)

    def _tick_wake(self):
        """Wake-word gated: wait for "hey jarvis", then converse until a stop phrase."""
        self.set_state("idle")
        if self.wake:
            self.wake.reset()
        self._drain()
        while self.enabled:
            if not self._speak_q.empty():
                self._speak_until_done(first_wait=0.1); self.set_state("idle"); continue
            f = self._frame()
            if f is None:
                continue
            if self.wake and self.wake.score(f) >= config.WAKE_THRESHOLD:
                break
        if not self.enabled:
            return
        self.send_event({"type": "wake"})
        while self.enabled:
            text = self._capture()
            if not text:
                break
            self.send_event({"type": "transcript", "text": text})
            if any(p in text.lower() for p in config.STOP_PHRASES):
                self.send_event({"type": "info", "message": "conversation ended"})
                break
            self.set_state("thinking")
            self._clear_speak_q()
            self._speak_until_done(first_wait=90)

    def _capture(self):
        """Record one utterance using energy-based endpointing. Returns text.
        Stays in the caller's resting state until speech actually starts, then
        flips to "listening" — so the reactor only reacts when you really talk."""
        SILENCE_HANG, START_TIMEOUT, MAX_UTTER = 0.55, 6.0, 14.0
        collected, started, pre = [], False, []
        t0 = last_voice = time.time()
        while True:
            f = self._frame(timeout=0.5)
            now = time.time()
            if f is None:
                if not started and now - t0 > START_TIMEOUT:
                    return ""
                continue
            loud = self._rms(f) > self.threshold
            if not started:
                pre.append(f)
                if len(pre) > 3:
                    pre.pop(0)                       # keep ~240 ms of pre-roll
                if loud:
                    started, last_voice = True, now
                    self.set_state("listening")      # speech actually began
                    collected.extend(pre)            # include the onset so the first word isn't clipped
                    pre = []
                elif now - t0 > START_TIMEOUT:
                    return ""
            else:
                collected.append(f)
                if loud:
                    last_voice = now
                elif now - last_voice > SILENCE_HANG:
                    break
                if now - t0 > MAX_UTTER:
                    break
        if not collected:
            return ""
        self.set_state("thinking")
        audio = np.concatenate(collected).astype(np.float32) / 32768.0
        return self.stt.transcribe(audio)


# ----------------------- WebSocket bridge -----------------------
clients = set()
loop = None
engine = None


async def ws_handler(websocket):
    clients.add(websocket)
    try:
        # snapshot so a late-connecting client learns the current state
        if engine and engine.ready:
            await websocket.send(json.dumps({"type": "ready"}))
            await websocket.send(json.dumps({"type": "state", "state": engine.state or "idle"}))
        async for raw in websocket:
            try:
                msg = json.loads(raw)
            except Exception:
                continue
            t = msg.get("type")
            if t == "speak":
                engine.on_speak(msg.get("text", ""))
            elif t == "speak_done":
                engine.on_speak_done()
            elif t == "stop_speaking":
                engine.on_stop_speaking()
            elif t == "set_listening":
                engine.set_enabled(bool(msg.get("on", True)))
    finally:
        clients.discard(websocket)


def send_event(obj):
    if loop is None:
        return
    data = json.dumps(obj)

    async def _bcast():
        for ws in list(clients):
            try:
                await ws.send(data)
            except Exception:
                clients.discard(ws)

    try:
        asyncio.run_coroutine_threadsafe(_bcast(), loop)
    except Exception:
        pass


async def main():
    global loop, engine
    loop = asyncio.get_running_loop()
    engine = VoiceEngine(send_event)
    engine.start()
    async with websockets.serve(ws_handler, config.WS_HOST, config.WS_PORT):
        print(f"[jarvis_voice] listening on ws://{config.WS_HOST}:{config.WS_PORT}", flush=True)
        await asyncio.Future()


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass
