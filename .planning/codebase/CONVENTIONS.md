# Coding Conventions

**Analysis Date:** 2026-06-02

> Observed from the existing source. No linter/formatter config exists, so these
> are *de facto* conventions — match them when adding code. There is no
> TypeScript and no build step (see [[STACK]]).

## Naming Patterns

**Files:**
- JS: `camelCase.js` (`renderer.js`, `ollama.js`, `preload.js`)
- Python: `snake_case.py`; diagnostics prefixed `_` (`_waketest.py`)

**Functions:**
- JS: `camelCase` (`buildSystemPrompt`, `tryCommand`, `setReactor`)
- Python: `snake_case`; internal/private prefixed `_` (`_capture`, `_speak_until_done`, `_barge_monitor`)
- Event handlers (JS): `handleX` / `onX` (`handleVoiceEvent`, `onVoiceTranscript`, `onChunk`)

**Variables:**
- JS: `camelCase`; module-level mutable state declared with `let` at top of file (`streaming`, `currentModel`, `aborting`)
- Constants: `UPPER_SNAKE_CASE` (`BASE_IDENTITY`, `MODES`, `DANGER_RE`, `ACTION_RE`, `HANDLED`, `UNIT_MS`)
- Python: `snake_case` locals; `UPPER_SNAKE_CASE` config constants (`STT_MODEL`, `BARGE_FACTOR`, `WS_PORT`)

**DOM access (JS):**
- `const $ = (id) => document.getElementById(id);` — `$('elementId')` is the universal accessor
- DOM refs cached once near the top of `renderer.js`

## Code Style

**Formatting:**
- No Prettier/ESLint config. Observed: 2-space indent, single quotes, **semicolons required**, trailing commas common
- Both files lead with `'use strict';`
- Dense, one-liner-friendly style — guard clauses and single-line `if (cond) return x;` are idiomatic here (especially in `tryCommand`)

**Linting:**
- None configured. No `npm run lint`. (Python: PEP 8-ish, no flake8/black config.)

## Import Organization

**JS (CommonJS in main, globals in renderer):**
- Main/preload use `require(...)` at top: Electron built-ins first, then Node built-ins, then local modules (`./ollama`)
- Renderer has **no module system** — `reactor.js`, `markdown.js` load before `renderer.js` via `<script>` tags and communicate through `window.*` globals (`window.Reactor`, `window.renderMarkdown`)

**Python:**
- stdlib first, then third-party (`numpy`, `sounddevice`, `websockets`), then local (`config`, `engines.*`)
- `sys.path.insert(0, os.path.dirname(...))` so `voice/` is importable when spawned with a different cwd
- `os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")` set *before* heavy imports

## Error Handling

**Patterns:**
- **Best-effort / swallow** is the dominant idiom. Native + external calls are wrapped in `try/catch {}` (JS) or `try/except Exception:` (Python) that degrade silently rather than crash
- IPC handlers return result objects (`{ ok: true, ... }` / `{ ok: false, error }`) instead of throwing across the bridge
- Renderer treats falsy/`!r.ok` results as soft failures with a spoken/typed apology ("That didn't work…")
- `ollama.js` is the one place that throws deliberately (real model errors) while ignoring partial stream lines

**When to throw vs return:**
- Across the IPC/WS boundary → **return** a status object, never throw
- Inside a single module → throwing is fine if a caller's `try/catch` will degrade it

## Logging

- `console.log` / `console.error` only. Prefix tags in brackets: `[voice]`, `[renderer]`, `[voice:err]`, `[renderer-gone]`
- Python prints with `flush=True` so output reaches Electron's piped stdout promptly
- No log levels, no log files (the `dev-verify.log` is a manual capture)

## Comments

**Style:**
- Comments explain **why**, not what, and are notably **narrative/personal** — they reference the user by name ("so JARVIS doesn't occlude what Jaydeep is asking about") and explain trade-offs and gotchas inline
- Section banners in `main.js`/`renderer.js`: `/* ----...---- */` blocks group related handlers
- Python modules open with a triple-quoted docstring describing purpose + protocol (`jarvis_voice.py` documents the entire WS protocol in its header)
- Tuning knobs are documented where they live (`config.py` comments explain how to adjust barge-in/STT)

**TODO comments:** none observed (work is tracked in project memory, not in-code TODOs).

## Function Design

- Many small helpers + a few large orchestrators. `tryCommand()` and `send()` in `renderer.js` are intentionally long, branch-heavy dispatchers (acceptable here; see god-file note in [[CONCERNS]])
- Options passed as a trailing `opts = {}` object (`send(text, opts)`, `requestConfirm(text, cmd, say, opts)`)
- Sentinels for control flow: `HANDLED` string, `_DONE` object (Python speech queue)
- Async: `async/await` throughout JS; Promises wrap callback-style chat streams (`await new Promise(res => jarvis.chat(..., {onDone: res}))`)

## Module Design

**JS:**
- Main process: CommonJS `module.exports = { ... }` (`ollama.js`)
- Renderer: single-file controller, no exports — everything is file-scoped or attached to `window`
- The **preload whitelist is the contract**: if the renderer needs a new capability, it must be added to `window.jarvis` in `preload.js` (never reach into Node directly)

**Python:**
- One responsibility per module; engines are independent classes constructed from `config` values in `jarvis_voice.py`
- `getattr(config, "NAME", default)` used to read optional config with safe fallbacks

## Domain Conventions (project-specific)

- **IPC channels:** `domain:action` (`sys:exec`, `chat:send`, `reminder:add`, `voice:speak`)
- **WS messages:** `{ "type": "...", ... }` typed envelopes (protocol in `jarvis_voice.py` header)
- **Reactor states:** a single string drives all UI animation — `idle | listening | thinking | speaking | off | boot`
- **Spoken vs typed:** `interaction` ∈ `text | voice | both`; helpers `sayOnce()` / `flushSpeech()` gate TTS; `stripForSpeech()` removes Markdown before speaking
- **Persona prompts:** assembled by `buildSystemPrompt()` = base identity + active mode prompt + remembered facts

---

*Convention analysis: 2026-06-02*
*Update when patterns change*
