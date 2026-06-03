# Codebase Concerns

**Analysis Date:** 2026-06-02

> Context: this is a single-user, local-first, offline personal assistant — so the
> usual "cloud SaaS" risks (data exfil, multi-tenant auth, scaling) mostly don't
> apply. The real risks here are **arbitrary local code execution**, **Windows-only
> fragility**, and **no safety net** (no tests, no version control). Severity is
> judged in that personal-tool context.

## Security Considerations

**Arbitrary PowerShell execution via `sys:exec` (HIGH):**
- Risk: `ipcMain.handle('sys:exec', ...)` runs *any* string as PowerShell with `-ExecutionPolicy Bypass -NonInteractive` (`src/main/main.js:439-459`). This is the intended "do anything" engine, but it means anything that can reach the renderer can run code as the user.
- Current mitigation: `contextIsolation: true` / `nodeIntegration: false`; the renderer gates destructive commands behind a confirm dialog (`DANGER_RE`, `requestConfirm` in `renderer.js`). Per project policy this design is deliberate (see [[feedback-pc-control-safety]] in project memory).
- Recommendations: keep the renderer trusted (no remote content, no third-party scripts — currently true). Treat any future feature that injects external text into `sys:exec` as a code-exec sink.

**LLM-generated commands run semi-autonomously (HIGH):**
- Risk: `tryLLMCommand()` (`renderer.js:302-327`) asks the fast model for `{run, cmd, danger}` JSON and, if `danger` is false **and** `DANGER_RE` doesn't match, runs `cmd` **instantly with no confirmation**. A model misjudgment (destructive command labeled `danger:false` and not matching the regex) executes silently.
- Current mitigation: dual gate — model's own `danger` flag *plus* a regex denylist; `temperature: 0.1`.
- Recommendations: the regex is a denylist (`DANGER_RE`, `renderer.js:240`) and can't enumerate every destructive command (e.g. `Set-Content`/`Out-File` overwrites, `Stop-Process`, scheduled-task creation, network calls aren't matched). Consider an allowlist of safe verbs for auto-run, or confirm-by-default for anything that writes/deletes.

**PowerShell string interpolation = injection surface (MEDIUM):**
- Risk: several commands build PowerShell by interpolating values into a string. Numeric inputs are clamped (brightness/volume), but free-text paths through `SK()`/SendKeys (`type X`, `renderer.js:832`) and the LLM `cmd` are not escaped for PowerShell quoting.
- Current mitigation: `capturePng` escapes backslashes; `SK()` doubles single quotes; numbers are clamped.
- Recommendations: prefer argument arrays / here-strings over interpolated command strings where feasible; never interpolate untrusted text into a `-Command` body.

**Permission handler allows everything (LOW, local context):**
- Risk: `session.defaultSession.setPermissionRequestHandler(cb => cb(true))` and `setPermissionCheckHandler(() => true)` (`main.js:58-61`) grant every web permission unconditionally.
- Current mitigation: the renderer only loads local `file://` content, so there's no untrusted origin to abuse it.
- Recommendations: scope to the permissions actually needed (`media`) if remote content is ever loaded.

## Fragile Areas

**Ollama GPU detection & model-path quirks (HIGH — operational):**
- Why fragile: Ollama silently runs 100% on CPU if the version is too old for the installed NVIDIA driver, and the tray `ollama app.exe` ignores `OLLAMA_MODELS` (serving corrupted C: models that "do not support chat"). Documented at length in [[project-jarvis-stack]].
- Common failures: chat/vision suddenly slow; "model does not support chat"; `total_vram=0`.
- Safe handling: run plain `ollama serve` with `OLLAMA_MODELS=D:\ollama\models`; keep Ollama ≥ 0.30; verify with `ollama ps`. App-side, `ollama.js status()` only checks reachability, not GPU — so the app can't detect the CPU-fallback degradation.
- Coverage: none (no health check beyond reachability).

**Single-owner microphone contention (MEDIUM):**
- Why fragile: the Python sidecar owns the mic via `sounddevice`, while the renderer *also* opens the mic (Web Audio) to drive the reactor visualizer. Diagnostics (`sttest.py`, `_waketest.py`) require the app to be **closed** to free the mic.
- Common failures: a diagnostic can't capture audio while the app runs; potential device-busy contention on some drivers.
- Safe handling: documented in the `.bat`/script headers ("close the JARVIS app first").

**Barge-in heuristic (MEDIUM):**
- Why fragile: `_barge_monitor` (`jarvis_voice.py:114-147`) distinguishes the user's voice from JARVIS's own speaker bleed via an adaptive RMS threshold. On laptop speakers the mic hears JARVIS, so it's heuristic and tuned by hand (`BARGE_FACTOR/FLOOR/FRAMES` in `config.py`).
- Common failures: self-interruption (too sensitive) or won't interrupt (too dull); reliable only with headphones.
- Coverage: manually unit-checked per project memory; no automated test.

**Always-listening responds to ambient speech (MEDIUM):**
- Why fragile: `ALWAYS_LISTEN = True` (`config.py:35`) means there's **no wake word** — any speech that passes endpointing + isn't in the `_NOISE` denylist gets transcribed and sent to the LLM. A TV, a conversation, or background noise can trigger a reply or an action.
- Current mitigation: `_is_noise()` drops short Whisper hallucinations; energy endpointing; STT `initial_prompt` biasing.
- Recommendations: consider a push-to-talk or optional wake-word toggle for noisy environments (the wake-word path still exists, just disabled).

**`renderer.js` is a ~1000-line god file (MEDIUM — maintainability):**
- Why fragile: view rendering, command parsing (`tryCommand` ~95 lines of regex), LLM orchestration, study tutor, memory, telemetry, and voice handling all live in one file with shared module-level mutable state (`streaming`, `aborting`, `pendingVoiceText`, `pendingAction`).
- Common failures: state-flicker / double-fire bugs at the boundaries (one such reactor-state-flicker bug was already fixed per project memory).
- Safe modification: change one concern at a time; the streaming/abort/barge interplay (`send` ↔ `endStream` ↔ `onVoiceTranscript`) is the trickiest — trace it fully before editing.
- Coverage: zero automated tests on any of it.

## Tech Debt

**Not a git repository (HIGH):**
- Issue: the project has no version control (`Is a git repository: false`). No history, no branches, no rollback.
- Impact: any bad edit is unrecoverable; GSD commit/undo workflows can't function; can't diff changes.
- Fix approach: `git init`, add the existing `.gitignore`, make an initial commit. (GSD's own `commit_docs` step was skipped for this very reason.)

**README is partially stale (MEDIUM):**
- Issue: `README.md` still describes the **wake word "Jarvis"** ("Wake word **\"Jarvis\"**, then it keeps listening…") and a chat-style flow, but the app ships `ALWAYS_LISTEN = True` (no wake word) and a voice-first **arc-reactor HUD** with no chat list (see [[project-jarvis-design]]).
- Impact: misleads anyone setting it up; contradicts actual behavior.
- Fix approach: update the Features/Run sections to match always-listening + the reactor UI; note the wake-word path is disabled-but-present.

**Dead/unused legacy CSS (LOW):**
- Issue: the original chat-grid styles remain in `src/renderer/styles.css` after the voice-first redesign, now unused (per [[project-jarvis-design]]).
- Impact: larger stylesheet, confusion about which rules are live.
- Fix approach: prune the superseded chat-bubble/sidebar rules.

**`selftest.py` has an undeclared dependency (LOW):**
- Issue: `voice/selftest.py` imports `scipy` but `scipy` is not in `voice/requirements.txt`.
- Impact: the offline self-test (the only no-mic check) fails on a clean venv with `ModuleNotFoundError`.
- Fix approach: add `scipy` to `requirements.txt`, or drop the scipy dependency (resample via numpy).

**No packaged installer (LOW — accepted):**
- Issue: no `electron-builder`/`electron-forge`; launch is via `npm start` or a hand-made shortcut.
- Why: bundling the Python venv + models is fragile; deliberately deferred (see [[project-jarvis-assistant]]).
- Impact: not distributable to non-developers; fine for single-user local use.

## Performance Bottlenecks

**Telemetry spawns a PowerShell process every 6s (LOW):**
- Problem: `pollTelemetry()` (`renderer.js:456`) runs a `Get-CimInstance` PowerShell one-liner via `sys:exec` on a 6s `setInterval` to refresh CPU/battery/memory bars.
- Cause: each poll spawns a fresh `powershell.exe` (cold-start cost) plus an Ollama status `fetch`.
- Improvement path: widen the interval, cache, or use a native source; minor on a desktop but it's continuous background work.

**STT model vs Ollama share a 6GB GPU (MEDIUM):**
- Problem: `medium.en` (int8_float16) loads on the RTX 3050 alongside Ollama models; VRAM is tight at 6GB.
- Measurement (from [[project-jarvis-stack]]): STT ~0.13s inference, loads in ~3.3s; vision ~0.8s warm. Works, but headroom is small.
- Improvement path: drop to `small.en` via `JARVIS_STT_MODEL` if VRAM pressure causes Ollama CPU-fallback.

## Known Bugs / Behavioral Risks

**Reminders only fire while the app is running (LOW — by design, worth noting):**
- Symptoms: a reminder/timer set for a future time won't fire if the app is closed at that moment.
- Root cause: persisted to `jarvis-reminders.json` and rescheduled on boot via `rescheduleAll()` (`main.js:372`), but firing is an in-process `setTimeout` → renderer Notification/TTS. They survive a *restart* (re-armed on next launch) but do not fire while the app is closed.
- Workaround/fix: acceptable for an always-on assistant; for true background reminders, a Windows Scheduled Task or notification would be needed.

## Test Coverage Gaps

**Entire JS surface is untested (HIGH):**
- What's not tested: `main.js` IPC/PC-control, `ollama.js` streaming/parsing, and all of `renderer.js` (command regexes, confirm flow, study parsing, memory extraction, vision).
- Risk: regressions ship silently; the command parser is regex-dense and easy to break.
- Priority: High for `tryCommand`/`tryLLMCommand`/`ollama.js` (pure-ish, testable in isolation).
- Difficulty: medium — needs a JS test runner added (none exists) and IPC/fetch mocking.

**Voice engines only have manual smoke tests (MEDIUM):**
- What's not tested: endpointing logic (`_capture`), noise filtering (`_is_noise`), barge-in thresholds — all verified by ear.
- Risk: silent regressions in capture/turn-taking.
- Priority: Medium. Difficulty: high (audio + hardware dependent).

---

*Concerns audit: 2026-06-02*
*Update as issues are fixed or new ones discovered*
