'use strict';

/**
 * Minimal client for the local Ollama HTTP API.
 * Docs: https://github.com/ollama/ollama/blob/main/docs/api.md
 *
 * Uses Node's global fetch (Node 18+). No external dependencies.
 */

/**
 * Resolve the Ollama base URL. The Ollama CLI accepts a scheme-less
 * `host:port` (e.g. via the OLLAMA_HOST env var), but Node's fetch needs a
 * full URL — so normalize: add http:// if missing, strip trailing slashes.
 */
function normalizeHost(h) {
  h = String(h || '').trim();
  if (!h) return 'http://127.0.0.1:11434';
  if (!/^https?:\/\//i.test(h)) h = 'http://' + h;
  return h.replace(/\/+$/, '');
}

const OLLAMA_HOST = normalizeHost(process.env.OLLAMA_HOST || 'http://127.0.0.1:11434');

/** Quick health probe — is the Ollama server reachable? */
async function status() {
  try {
    const res = await fetch(`${OLLAMA_HOST}/api/tags`, { method: 'GET' });
    return { ok: res.ok, host: OLLAMA_HOST };
  } catch {
    return { ok: false, host: OLLAMA_HOST };
  }
}

/** List locally installed models, largest-ready first. */
async function listModels() {
  const res = await fetch(`${OLLAMA_HOST}/api/tags`);
  if (!res.ok) throw new Error(`Ollama responded ${res.status}`);
  const data = await res.json();
  return (data.models || []).map((m) => ({ name: m.name, size: m.size }));
}

/**
 * Stream a chat completion. Calls `onChunk(textDelta)` for each token group.
 * `messages` is an array of { role, content } in the usual chat format.
 * Returns when the stream completes. `signal` can abort it mid-flight.
 */
async function chatStream({ model, messages, options }, onChunk, signal) {
  const res = await fetch(`${OLLAMA_HOST}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      messages,
      stream: true,
      // Keep the model resident in VRAM for 30 min after each call so the next
      // command/chat doesn't pay a cold reload — big latency win on repeat use.
      keep_alive: '30m',
      options: options || { temperature: 0.7 },
    }),
    signal,
  });

  if (!res.ok || !res.body) {
    throw new Error(`Ollama chat failed: ${res.status} ${res.statusText}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });

    // Ollama streams newline-delimited JSON objects.
    let nl;
    while ((nl = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line) continue;
      try {
        const json = JSON.parse(line);
        if (json.message && json.message.content) {
          onChunk(json.message.content);
        }
        if (json.error) throw new Error(json.error);
      } catch (err) {
        // Ignore partial/garbled lines; rethrow real model errors.
        if (err instanceof SyntaxError) continue;
        throw err;
      }
    }
  }
}

/**
 * Pre-load a model into memory without generating anything, so the first real
 * request is fast. Ollama loads the model when sent an empty prompt + keep_alive.
 */
async function warm(model) {
  if (!model) return { ok: false };
  try {
    const res = await fetch(`${OLLAMA_HOST}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, prompt: '', keep_alive: '30m' }),
    });
    return { ok: res.ok };
  } catch {
    return { ok: false };
  }
}

module.exports = { status, listModels, chatStream, warm, OLLAMA_HOST };
