# Testing Patterns

**Analysis Date:** 2026-06-02

> **There is no automated test framework.** No Jest/Vitest/Mocha, no pytest, no
> `test` script in `package.json`, no CI. Verification is **manual**, via a set of
> hand-run diagnostic harnesses in `voice/` plus live use of the app. This section
> documents what exists and how it's run, not an aspirational setup.

## Test Framework

**Runner:** None. `package.json` defines only `start` (`electron .`) and `dev` (`electron . --dev`).

**Assertion Library:** None. The diagnostics print results for a human to eyeball ("you said" vs "it heard"), not assert.

**Run Commands:**
```bash
# JS / Electron: no test command exists. Manual verification:
npm run dev                                   # boot with DevTools + console mirrored to terminal

# Python voice diagnostics (run from the voice/ dir, app CLOSED so the mic is free):
voice/.venv/Scripts/python voice/selftest.py  # offline TTS→STT→wake sanity check
voice/.venv/Scripts/python voice/sttest.py    # live: shows exactly what Whisper hears
voice/.venv/Scripts/python voice/_waketest.py 25   # live: prints wake-word scores
voice/.venv/Scripts/python voice/_wstest.py   # WS bridge + TTS smoke test (app running)

# Or double-click the Windows launchers:
voice/sttest.bat        voice/waketest.bat
```

## Test File Organization

**Location:** All diagnostics live flat in `voice/`. No `tests/`, no `__tests__/`, no co-located specs anywhere in the project.

**Naming:**
- `selftest.py` — the one self-contained, no-mic check
- `sttest.py` / `_waketest.py` — live mic diagnostics (leading `_` marks throwaway/diagnostic)
- `_wstest.py` — throwaway bridge test
- `*.bat` — double-click wrappers that call the venv Python

**Structure:** Each is a standalone script with a module docstring + a `main()` (or top-level script body), run directly. None import a test runner.

## Test Structure

There is no `describe`/`it` structure. The pattern is **script → print → human judgment**:

```python
# voice/selftest.py — the closest thing to an integration test
# 1) Piper synthesizes a phrase to a WAV
# 2) WhisperSTT transcribes it      -> prints "[STT ] heard -> '...'"
# 3) WakeWord scores 80ms frames    -> prints "[WAKE] peak ... score = X.XXX"
# Ends with "SELFTEST DONE". No assert — you read the output.
```

**Patterns:**
- Scripts reuse the real engine wrappers (`from engines.stt import WhisperSTT`) and the real `config`, so they test production code paths
- `selftest.py` needs **no microphone** (TTS feeds STT) — the only test runnable in a headless/quiet context
- Live tests (`sttest`, `_waketest`) require speaking into the mic and the app being **closed** (mic is single-owner)

## Mocking

**Framework:** None. Nothing is mocked. Tests run against real audio engines, real models, and (for `_wstest.py`) the real running sidecar.

**What is "stubbed":** Only `selftest.py` avoids the live mic by generating its input audio with Piper instead.

## Fixtures and Factories

- No fixture files or factories. `selftest.py` generates a temp WAV (`jarvis_selftest.wav` in the system temp dir) at runtime; `PHRASE = "Hey Jarvis. Testing one two three four."` is the only hardcoded test input.

## Coverage

- **No coverage tooling, no targets, no enforcement.** Coverage is effectively: the voice engines have manual smoke tests; the Electron main process, the entire renderer (`renderer.js` — command parsing, study, memory, vision), and `ollama.js` have **no tests of any kind**.
- See test-coverage gaps in [[CONCERNS]].

## Test Types

**Unit:** None formally. Engine wrappers are exercised end-to-end by the diagnostics.

**Integration:** `selftest.py` (TTS↔STT↔wake on this machine) and `_wstest.py` (Electron↔Python WS + TTS path) are integration smoke tests.

**E2E:** Manual only — run the app and use it. `dev-verify.log` is a captured clean-boot transcript used as evidence that the app starts, the sidecar connects, and STT loads on CUDA.

## Common Patterns

**Manual verification loop (how this project is actually "tested"):**
1. `npm run dev` and watch the mirrored renderer console for errors
2. For voice issues: close the app, run the relevant `voice/*.py` diagnostic, read the printed scores/transcripts
3. Confirm Ollama is on GPU separately via `ollama ps` (CPU/GPU split is a known gotcha — see [[STACK]] / [[CONCERNS]])

**Dependency note:** `selftest.py` imports `scipy` (`scipy.io.wavfile`, `scipy.signal.resample_poly`), which is **not listed in `voice/requirements.txt`** — it must be installed separately or the self-test fails to run (see [[CONCERNS]]).

---

*Testing analysis: 2026-06-02*
*Update when test patterns change*
