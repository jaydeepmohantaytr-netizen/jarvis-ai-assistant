'use strict';

/* ============================================================
   JARVIS — renderer (arc-reactor, voice-first UI)
   The reactor is the centerpiece; the current exchange shows as
   ephemeral captions. No chat list — voice-first.
   ============================================================ */

const BASE_IDENTITY = `You are JARVIS, Jaydeep's personal AI assistant, running fully locally on his PC. You can talk by voice. Be warm, natural, and concise — your answers are read aloud, so keep them short and conversational unless asked for detail. Do NOT announce your mode or ask what he wants to study; simply help with whatever he asks.`;

const MODES = [
  { id: 'general',    name: 'General',     icon: '❖',  model: 'llama3.2', desc: 'Everyday help', apps: [],
    prompt: 'Act as a versatile general assistant. Be practical and direct.' },
  { id: 'study',      name: 'Study Tutor', icon: '✦',  model: 'qwen2.5',  desc: 'Learn & revise', apps: [],
    prompt: 'Act as a patient study tutor. Explain with a simple analogy and a concrete example, check understanding, and offer notes, quizzes, or flashcards when useful.' },
  { id: 'coding',     name: 'Coding',      icon: '›_', model: 'qwen2.5',  desc: 'Code & build', apps: ['visual studio code', 'chrome', 'claude'],
    prompt: 'Act as an expert programming assistant. Give correct, idiomatic code with short explanations and minimal working examples.' },
  { id: 'writing',    name: 'Writing',     icon: '✎',  model: 'llama3.2', desc: 'Draft & edit', apps: [],
    prompt: 'Act as a sharp writing assistant. Help draft, edit, and improve clarity, tone, and grammar.' },
  { id: 'planner',    name: 'Planner',     icon: '◷',  model: 'llama3.2', desc: 'Plan & organize', apps: [],
    prompt: 'Act as a planning assistant. Break goals into clear, ordered, actionable steps and help schedule them.' },
  { id: 'brainstorm', name: 'Brainstorm',  icon: '✺',  model: 'llama3.2', desc: 'Ideas fast', apps: [],
    prompt: "Act as an idea generator. Offer several diverse, creative options quickly and build on the user's direction." },
  { id: 'gaming',     name: 'Gaming',      icon: '🎮', model: 'llama3.2', desc: 'Game time', apps: ['steam', 'lunar client'],
    prompt: 'Act as a casual, upbeat gaming buddy. Keep it short and fun.' },
  { id: 'music',      name: 'Music',       icon: '♪',  model: 'llama3.2', desc: 'Vibe', apps: ['spotify'],
    prompt: 'Act as a relaxed music companion. Keep replies brief.' },
];
let currentMode = MODES[0];
let memoryFacts = [];

function buildSystemPrompt() {
  let p = `${BASE_IDENTITY}\n\nMode — ${currentMode.name}: ${currentMode.prompt}\nUse Markdown.`;
  if (memoryFacts.length) {
    p += '\n\nThings you remember about Jaydeep (use when relevant; do not recite unprompted):\n'
       + memoryFacts.map((m) => '- ' + m.text).join('\n');
  }
  return p;
}

const $ = (id) => document.getElementById(id);

// DOM refs
const modelSelect = $('modelSelect'), modeValue = $('modeValue');
const health = $('health'), healthText = $('healthText');
const reactor = $('reactor'), statusEl = $('status'), capUser = $('capUser'), capAI = $('capAI');
const input = $('input'), sendBtn = $('sendBtn'), micBtn = $('micBtn'), attachBtn = $('attachBtn');
const toastEl = $('toast');

// State
let currentModel = null;
let streaming = false;
let currentReqId = null;
let aborting = false;          // true while we're cancelling a reply (barge-in / manual stop)
let pendingVoiceText = null;   // a spoken request captured while a reply was still streaming
let voiceDevice = '—';
let conversations = [];
let currentId = null;

/* ------------------------------------------------------------------ */
/* Persistence (single rolling conversation — kept for LLM context)    */
/* ------------------------------------------------------------------ */
function load() {
  try {
    conversations = JSON.parse(localStorage.getItem('jarvis.convs') || '[]');
    currentId = localStorage.getItem('jarvis.current');
  } catch { conversations = []; }
  if (!conversations.length) newConversation();
  else if (!conversations.find((c) => c.id === currentId)) currentId = conversations[0].id;
}
function save() {
  try {
    localStorage.setItem('jarvis.convs', JSON.stringify(conversations.slice(0, 8)));
    localStorage.setItem('jarvis.current', currentId);
  } catch {}
}
const current = () => conversations.find((c) => c.id === currentId);
const hhmm = () => new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

function newConversation() {
  if (streaming) return toast('Let the current response finish first.');
  const c = { id: 'c' + Date.now(), title: 'New Conversation', messages: [], createdAt: Date.now() };
  conversations.unshift(c);
  currentId = c.id;
  save(); clearCaps(); setReactor(reactorRest()); input.focus();
}

/* ------------------------------------------------------------------ */
/* Reactor + captions (the whole view)                                 */
/* ------------------------------------------------------------------ */
function reactorRest() { return (interaction === 'text') ? 'idle' : 'idle'; }
function reactorLabel(state) {
  switch (state) {
    case 'listening': return 'LISTENING';
    case 'thinking':  return 'PROCESSING';
    case 'speaking':  return 'SPEAKING';
    case 'off':       return 'MUTED';
    case 'boot':      return 'BOOTING';
    default:          return interaction === 'text' ? 'STANDBY' : 'ONLINE';
  }
}
function setReactor(state) {
  reactor.dataset.state = state;
  statusEl.dataset.state = state;
  statusEl.textContent = reactorLabel(state);
  if (window.Reactor) window.Reactor.setState(state);
  // mirror onto the (hidden) mic icon
  if (micBtn) {
    const cls = (state === 'idle' || state === 'boot') ? 'is-armed'
              : (state === 'off') ? '' : 'is-' + state;
    micBtn.className = 'composer__icon' + (cls ? ' ' + cls : '');
  }
}
function setUserCap(text) { capUser.textContent = text || ''; }
function setAICap(html) { capAI.innerHTML = html || ''; }
function clearCaps() { setUserCap(''); setAICap(''); }

/* ------------------------------------------------------------------ */
/* Sending + streaming                                                 */
/* ------------------------------------------------------------------ */
async function send(text, opts = {}) {
  text = (text || '').trim();
  if (!text || streaming) return;

  // resolving a pending confirmation (yes / no)?
  if (pendingAction) { await resolvePending(text, opts); return; }

  if (!currentModel) return toast('No model connected — click the System status to reconnect.');

  // "look at my screen" — capture the screen and let the vision model answer
  if (isScreenQuestion(text)) { await askScreen(text, opts); return; }

  // built-in control command? (open app, volume, media, window, power, …)
  const cmd = await tryCommand(text, opts);
  if (cmd === HANDLED) { input.value = ''; autoGrow(); return; }   // confirm flow took over
  if (cmd !== null) { handleAck(text, cmd, opts); return; }

  // anything else that looks like a PC action -> LLM turns it into a command
  if (looksLikeCommand(text)) {
    const acted = await tryLLMCommand(text, opts);
    if (acted) { input.value = ''; autoGrow(); return; }
  }

  // "remember …" -> store a fact JARVIS keeps across sessions
  const rem = text.match(/^\s*(?:remember|note|keep in mind|don'?t forget)\b[:,]?\s+(?:that\s+)?(.+)/i);
  if (rem) {
    const fact = rem[1].trim().replace(/[.!?]+$/, '');
    if (fact) {
      memoryFacts.push({ id: 'tmp', text: fact });
      jarvis.memoryAdd(fact).then((l) => { memoryFacts = l; renderMemList(); });
    }
  }

  const c = current();
  c.messages.push({ role: 'user', content: text, time: hhmm() });
  setUserCap(text);
  if (c.title === 'New Conversation') c.title = text.slice(0, 40);
  input.value = ''; autoGrow(); save();

  setAICap('');
  capAI.classList.add('cursor');
  setReactor('thinking');
  let acc = '';

  // stream speech sentence-by-sentence so JARVIS starts talking after the first
  // sentence instead of waiting for the whole reply (big perceived-latency win).
  const speakOn = opts.speak || interaction === 'voice';
  let spoken = 0;
  const flushSpeech = (final) => {
    if (!speakOn) return;
    let pending = acc.slice(spoken);
    if (!final) {
      const b = [...pending.matchAll(/[.!?]+(?=\s)|\n+/g)];
      if (!b.length) return;
      const last = b[b.length - 1];
      pending = pending.slice(0, last.index + last[0].length);
    }
    spoken += pending.length;
    const say = stripForSpeech(pending).trim();
    if (say) jarvis.voiceSpeak(say);
  };

  streaming = true; updateSendEnabled();

  const history = c.messages.slice(-20).map((m) => ({ role: m.role, content: m.content }));
  const payload = { model: currentModel, messages: [{ role: 'system', content: buildSystemPrompt() }, ...history] };

  currentReqId = jarvis.chat(payload, {
    onChunk: (chunk) => { acc += chunk; capAI.innerHTML = window.renderMarkdown(acc); capAI.scrollTop = capAI.scrollHeight; flushSpeech(false); },
    onDone: () => {
      capAI.classList.remove('cursor');
      capAI.innerHTML = window.renderMarkdown(acc || '…');
      addCopyButtons(capAI);
      c.messages.push({ role: 'assistant', content: acc, time: hhmm() });
      save();
      if (!aborting) {
        if (speakOn) { flushSpeech(true); jarvis.voiceSpeakDone(); }
        else setReactor(reactorRest());
        maybeExtractMemory(c);
      }
      endStream();
    },
    onError: (err) => {
      capAI.classList.remove('cursor');
      if (!aborting) capAI.innerHTML = `<p style="color:#ff7a98">⚠ ${String(err)}</p>`;
      if (!aborting) { if (speakOn) jarvis.voiceSpeakDone(); else setReactor(reactorRest()); }
      endStream();
    },
  });
}
function endStream() {
  streaming = false; updateSendEnabled();
  if (aborting && pendingVoiceText) {
    const t = pendingVoiceText; pendingVoiceText = null; aborting = false;
    jarvis.voiceStopSpeaking();          // make sure the old speech is fully stopped
    send(t, { speak: true });            // now handle what the user interrupted with
  } else { aborting = false; }
}

// One-shot spoken line (acks, reminders, vision). Sends text + done-signal.
function sayOnce(text) {
  const t = stripForSpeech(String(text || '')).trim();
  if (!t) { setReactor(reactorRest()); return; }
  jarvis.voiceSpeak(t);
  jarvis.voiceSpeakDone();
}

/* ------------------------------------------------------------------ */
/* System control — built-in actions + an LLM "do anything" fallback.  */
/* Safe commands run instantly; destructive ones ask first.            */
/* ------------------------------------------------------------------ */
const HANDLED = '\x00handled';   // tryCommand sentinel: fully handled (e.g. awaiting confirm)

// PowerShell builders for key presses (media / window keys via keybd_event)
const VK = (hex) => `$s='[DllImport("user32.dll")]public static extern void keybd_event(byte b,byte k,uint f,int e);';$t=Add-Type -MemberDefinition $s -Name Vk -Namespace WApi -PassThru;$t::keybd_event(${hex},0,0,0);$t::keybd_event(${hex},0,2,0)`;
const WINKEY = (hex) => `$s='[DllImport("user32.dll")]public static extern void keybd_event(byte b,byte k,uint f,int e);';$t=Add-Type -MemberDefinition $s -Name Wk -Namespace WApi -PassThru;$t::keybd_event(0x5B,0,0,0);$t::keybd_event(${hex},0,0,0);$t::keybd_event(${hex},0,2,0);$t::keybd_event(0x5B,0,2,0)`;
const SK = (keys) => `(New-Object -ComObject WScript.Shell).SendKeys('${String(keys).replace(/'/g, "''")}')`;

// matched commands are destructive -> always confirm first
const DANGER_RE = /\b(remove-item|rm|del|erase|rmdir|rd|format|format-volume|clear-recyclebin|stop-computer|restart-computer|shutdown|logoff|reg\s+delete|remove-itemproperty|diskpart|bcdedit|sc\s+delete|uninstall|set-executionpolicy|clear-disk|fsutil|takeown|cipher\s+\/w|wevtutil\s+cl)\b/i;
// imperative-looking input -> worth sending to the LLM action interpreter
const ACTION_RE = /^\s*(open|close|launch|start|run|play|pause|resume|stop|skip|next|previous|prev|mute|unmute|set|turn|increase|decrease|raise|lower|lock|sleep|hibernate|shut\s?down|restart|reboot|sign\s?out|log\s?off|empty|delete|remove|uninstall|create|make|new|kill|switch|minimi[sz]e|maximi[sz]e|show|hide|type|press|copy|paste|cut|enable|disable|connect|disconnect|brightness|volume|eject|put|change|adjust|move|rename|find|cleanup|clean|clear|go\s+to|take|capture|toggle|record|snip)\b/i;
function looksLikeCommand(t) { return ACTION_RE.test(t); }

function parseJSONobj(s) {
  s = String(s).replace(/```json/gi, '').replace(/```/g, '').trim();
  const m = s.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch { return null; }
}

// push the exchange + show/speak a one-line acknowledgement (built-in commands)
function handleAck(text, ack, opts = {}) {
  const cc = current();
  cc.messages.push({ role: 'user', content: text, time: hhmm() });
  cc.messages.push({ role: 'assistant', content: ack, time: hhmm() });
  setUserCap(text); setAICap(window.renderMarkdown(ack));
  input.value = ''; autoGrow(); save();
  if (opts.speak || interaction === 'voice') sayOnce(ack); else setReactor(reactorRest());
}

/* ---- confirmation for risky commands ---- */
let pendingAction = null;   // { cmd, say }

function requestConfirm(text, cmd, say, opts = {}) {
  pendingAction = { cmd, say: say || 'run a system command' };
  if (text) { const cc = current(); cc.messages.push({ role: 'user', content: text, time: hhmm() }); setUserCap(text); save(); }
  setAICap(`<p>That will <b>${escHtml(pendingAction.say)}</b> — say <b>yes</b> to run or <b>no</b> to cancel.</p>`);
  $('confirmCmd').textContent = cmd;
  $('confirmBar').hidden = false;
  setReactor('idle');
  if (opts.speak || interaction !== 'text') sayOnce(`That will ${pendingAction.say}. Say yes to run, or no to cancel.`);
  return HANDLED;
}
async function confirmRun() {
  const a = pendingAction; pendingAction = null; $('confirmBar').hidden = true;
  if (!a) return;
  setReactor('thinking');
  const r = await jarvis.sysExec(a.cmd);
  const msg = (r && r.ok) ? `Done — ${a.say}.` : `That didn't work${r && r.err ? ': ' + String(r.err).split('\n')[0] : ''}.`;
  const cc = current(); cc.messages.push({ role: 'assistant', content: msg, time: hhmm() }); save();
  setAICap(window.renderMarkdown(msg));
  if (interaction !== 'text') sayOnce(msg); else setReactor(reactorRest());
}
function cancelRun() {
  $('confirmBar').hidden = true;
  if (!pendingAction) return;
  pendingAction = null;
  const msg = 'Okay, cancelled.';
  setAICap(window.renderMarkdown(msg));
  if (interaction !== 'text') sayOnce(msg); else setReactor(reactorRest());
}
async function resolvePending(text, opts = {}) {
  const t = text.trim().toLowerCase();
  if (/^(yes|yeah|yep|yup|sure|do it|run it|go ahead|confirm|ok|okay|please do|affirmative)\b/.test(t)) return confirmRun();
  if (/^(no|nope|nah|cancel|stop|don'?t|never\s?mind|forget it|abort|negative)\b/.test(t)) return cancelRun();
  pendingAction = null; $('confirmBar').hidden = true;   // unclear -> drop pending, treat as fresh input
  return send(text, opts);
}

/* ---- LLM "do anything": turn a request into a PowerShell command ---- */
async function tryLLMCommand(text, opts = {}) {
  setReactor('thinking');
  const prompt = `You convert the user's request into ONE Windows PowerShell command to control their Windows 11 PC. Respond with ONLY a JSON object, no prose, no code fence:\n{"run": true or false, "cmd": "<powershell one-liner>", "say": "<short spoken confirmation>", "danger": true or false}\nRules:\n- run: true only if this is a PC-control ACTION doable via PowerShell; false if it's a question or chit-chat (then cmd "").\n- cmd: a correct single-line PowerShell command for Windows 11. No comments, no newlines.\n- say: a short natural acknowledgement, e.g. "Opening Notepad." / "Setting volume to 30 percent.".\n- danger: true if it deletes/overwrites files, formats a drive, edits the registry or system config, shuts down/restarts/logs off, kills critical processes, or is otherwise destructive or hard to undo.\nRequest: ${JSON.stringify(text)}`;
  let acc = '';
  try {
    await new Promise((res) => jarvis.chat(
      { model: fastModel(), messages: [{ role: 'user', content: prompt }], options: { temperature: 0.1, num_ctx: 2048 } },
      { onChunk: (x) => (acc += x), onDone: res, onError: res }
    ));
  } catch { setReactor(reactorRest()); return false; }
  const obj = parseJSONobj(acc);
  if (!obj || !obj.run || !obj.cmd) { setReactor(reactorRest()); return false; }  // not an action -> let chat answer
  const cmd = String(obj.cmd);
  const say = String(obj.say || 'do that');
  if (obj.danger === true || DANGER_RE.test(cmd)) { requestConfirm(text, cmd, say, opts); return true; }
  // safe -> run instantly
  const cc = current(); cc.messages.push({ role: 'user', content: text, time: hhmm() }); setUserCap(text);
  const r = await jarvis.sysExec(cmd);
  let ack = say;
  if (r && r.ok && r.out && r.out.length < 400 && /\b(what|how (much|many|busy)|status|level|percent|usage|remaining|version|list|which|info|name)\b/i.test(text)) ack += ' ' + r.out;
  if (r && !r.ok) ack = `That didn't work${r.err ? ': ' + String(r.err).split('\n')[0] : ''}.`;
  cc.messages.push({ role: 'assistant', content: ack, time: hhmm() }); save();
  setAICap(window.renderMarkdown(ack));
  if (opts.speak || interaction === 'voice') sayOnce(ack); else setReactor(reactorRest());
  return true;
}

/* ------------------------------------------------------------------ */
/* Screen vision                                                       */
/* ------------------------------------------------------------------ */
function isScreenQuestion(t) {
  if (/\bscreenshot\b/i.test(t)) return false;
  if (/\bwhat (?:do|can) (?:you|u) see\b/i.test(t)) return true;
  if (/\bon (?:my|the|your) screen\b/i.test(t)) return true;
  return /\bscreen\b/i.test(t) && /\b(see|look(?:ing)?|read|describe|explain|check|view|analy[sz]e)\b/i.test(t);
}
function visionModel() {
  const opts = [...modelSelect.options].map((o) => o.value);
  const ranked = [
    /qwen2\.?5?-?vl/i, /minicpm-?v/i, /llama3\.2-vision/i, /llava-phi3/i,
    /llava/i, /bakllava/i, /-vision\b/i, /\bvision\b/i, /moondream/i,
  ];
  for (const re of ranked) { const m = opts.find((v) => re.test(v)); if (m) return m; }
  return null;
}
async function askScreen(text, opts = {}) {
  const c = current();
  c.messages.push({ role: 'user', content: text, time: hhmm() });
  setUserCap(text);
  if (c.title === 'New Conversation') c.title = text.slice(0, 40);
  input.value = ''; autoGrow(); save();

  const vModel = visionModel();
  const finish = (msg) => {
    c.messages.push({ role: 'assistant', content: msg, time: hhmm() });
    save();
    if (opts.speak || interaction === 'voice') sayOnce(msg); else setReactor(reactorRest());
  };

  if (!vModel) {
    const msg = "I can't see your screen yet — no vision model is installed. In a terminal run `ollama pull qwen2.5vl:3b`, then ask me again.";
    setAICap(window.renderMarkdown(msg)); finish(msg); return;
  }

  setReactor('thinking');
  setAICap('<p style="opacity:.65">👁 looking at your screen…</p>');
  capAI.classList.add('cursor');

  const grab = await jarvis.sysVisionGrab();
  if (!grab || !grab.ok || !grab.b64) {
    capAI.classList.remove('cursor');
    const msg = "I couldn't capture your screen just now.";
    setAICap(window.renderMarkdown(msg)); finish(msg); return;
  }

  const speakOn = opts.speak || interaction === 'voice';
  let acc = '';
  streaming = true; updateSendEnabled();
  const sys = `${BASE_IDENTITY}\n\nYou are looking at a screenshot of Jaydeep's screen. Answer his question about what's shown clearly and concisely. If he asks about an error or some UI, read the relevant text and explain it plainly. Use Markdown.`;
  currentReqId = jarvis.chat(
    { model: vModel, messages: [{ role: 'system', content: sys }, { role: 'user', content: text, images: [grab.b64] }], options: { temperature: 0.3 } },
    {
      onChunk: (ch) => { acc += ch; capAI.innerHTML = window.renderMarkdown(acc); capAI.scrollTop = capAI.scrollHeight; },
      onDone: () => {
        capAI.classList.remove('cursor');
        capAI.innerHTML = window.renderMarkdown(acc || '…');
        addCopyButtons(capAI);
        c.messages.push({ role: 'assistant', content: acc, time: hhmm() });
        save();
        if (!aborting) { if (speakOn) sayOnce(acc); else setReactor(reactorRest()); }
        endStream();
      },
      onError: (err) => {
        capAI.classList.remove('cursor');
        if (!aborting) capAI.innerHTML = `<p style="color:#ff7a98">⚠ ${String(err)}</p>`;
        if (!aborting) { if (speakOn) jarvis.voiceSpeakDone(); else setReactor(reactorRest()); }
        endStream();
      },
    }
  );
}

/* ------------------------------------------------------------------ */
/* Ollama connection + models                                          */
/* ------------------------------------------------------------------ */
async function initOllama() {
  setHealth('connecting', 'System · connecting…');
  const status = await jarvis.ollamaStatus();
  if (!status.ok) return setHealth('offline', 'Ollama offline');
  try {
    const models = await jarvis.listModels();
    if (!models.length) return setHealth('offline', 'No models installed');
    modelSelect.innerHTML = '';
    for (const m of models) {
      const opt = document.createElement('option');
      opt.value = m.name; opt.textContent = m.name.replace(':latest', '');
      modelSelect.appendChild(opt);
    }
    const preferred = models.find((m) => m.name.startsWith(currentMode.model))
                   || models.find((m) => m.name.startsWith('llama3.2')) || models[0];
    setModel(preferred.name);
    setHealth('online', 'System · Online');
  } catch (err) { setHealth('offline', 'Error: ' + err); }
}
function setModel(name) { currentModel = name; modelSelect.value = name; renderModelPanel(); updateTelemetryStatic(); }
function setHealth(state, text) {
  health.classList.remove('is-online', 'is-offline');
  if (state === 'online') health.classList.add('is-online');
  if (state === 'offline') health.classList.add('is-offline');
  healthText.innerHTML = text.replace(/ /g, '&nbsp;');
}

/* ---- AI MODEL SELECTOR panel (mirrors the hidden <select>) ---- */
function modelLabel(v) { return v.replace(':latest', '').toUpperCase(); }
function renderModelPanel() {
  const panel = $('modelPanel'); if (!panel) return;
  panel.innerHTML = '';
  for (const o of modelSelect.options) {
    const b = document.createElement('button');
    b.className = 'model-btn' + (o.value === currentModel ? ' is-active' : '');
    b.innerHTML = `<span>${modelLabel(o.value)}</span><span class="dot"></span>`;
    b.addEventListener('click', () => setModel(o.value));
    panel.appendChild(b);
  }
}

/* ---- live system telemetry (real CPU / battery / memory / Ollama) ---- */
function setTel(id, txt) { const e = $(id); if (e) e.textContent = txt; }
function setBar(id, pct) { const e = $(id); if (e) e.style.width = Math.max(0, Math.min(100, pct || 0)) + '%'; }
function updateTelemetryStatic() {
  setTel('telMode', (currentMode ? currentMode.name : 'General').toUpperCase());
  setTel('telModel', 'MODEL: ' + (currentModel ? currentModel.replace(':latest', '') : '—'));
  setTel('telDevice', 'STT: ' + (voiceDevice || '—'));
}
async function pollTelemetry() {
  try {
    const r = await jarvis.sysExec(`$c=[math]::Round((Get-CimInstance Win32_Processor|Measure-Object -Property LoadPercentage -Average).Average);$o=Get-CimInstance Win32_OperatingSystem;$m=[math]::Round(($o.TotalVisibleMemorySize-$o.FreePhysicalMemory)/$o.TotalVisibleMemorySize*100);$b=(Get-CimInstance Win32_Battery).EstimatedChargeRemaining;"$c|$b|$m"`);
    if (r && r.ok && r.out) {
      const [cpu, batt, mem] = r.out.trim().split('|');
      const c = +cpu || 0, m = +mem || 0;
      setTel('telCpu', c + '%'); setBar('telCpuBar', c);
      setTel('telMem', m + '%'); setBar('telMemBar', m);
      if (batt && batt.trim()) { const b = +batt; setTel('telBatt', b + '%'); setBar('telBattBar', b); }
      else { setTel('telBatt', 'AC'); setBar('telBattBar', 100); }
    }
  } catch {}
  try {
    const s = await jarvis.ollamaStatus();
    const el = $('telNeural');
    if (el) { el.classList.toggle('off', !(s && s.ok)); el.innerHTML = `<i></i> ${s && s.ok ? 'STABLE' : 'OFFLINE'}`; }
  } catch {}
}
function startTelemetry() { updateTelemetryStatic(); pollTelemetry(); setInterval(pollTelemetry, 6000); }

/* ------------------------------------------------------------------ */
/* Composer + events                                                   */
/* ------------------------------------------------------------------ */
function autoGrow() { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 150) + 'px'; }
function updateSendEnabled() {
  sendBtn.disabled = !streaming && !input.value.trim();
  sendBtn.classList.toggle('is-stop', streaming);
  sendBtn.title = streaming ? 'Stop' : 'Send (Enter)';
}
function addCopyButtons(root) {
  root.querySelectorAll('pre').forEach((pre) => {
    if (pre.querySelector('.copy-btn')) return;
    const b = document.createElement('button');
    b.className = 'copy-btn'; b.textContent = 'copy';
    b.addEventListener('click', () => {
      const code = pre.querySelector('code');
      navigator.clipboard.writeText(code ? code.innerText : pre.innerText);
      b.textContent = 'copied'; setTimeout(() => { b.textContent = 'copy'; }, 1200);
    });
    pre.appendChild(b);
  });
}

input.addEventListener('input', () => { autoGrow(); updateSendEnabled(); });
input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(input.value); } });
sendBtn.addEventListener('click', () => {
  if (streaming) { if (currentReqId) jarvis.cancelChat(currentReqId); }
  else send(input.value);
});
// tap the reactor to interrupt: stop speaking / cancel a reply (no spoken tail)
reactor.addEventListener('click', () => {
  if (streaming && currentReqId) { aborting = true; jarvis.cancelChat(currentReqId); }
  jarvis.voiceStopSpeaking();
  if (!streaming) setReactor(reactorRest());
});
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { if (pendingAction) cancelRun(); document.querySelectorAll('.modal').forEach((m) => { m.hidden = true; }); const mm = $('modeMenu'); if (mm) mm.hidden = true; }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); input.focus(); }
});
$('confirmYes').addEventListener('click', confirmRun);
$('confirmNo').addEventListener('click', cancelRun);
modelSelect.addEventListener('change', () => setModel(modelSelect.value));
health.addEventListener('click', initOllama);
micBtn.addEventListener('click', toggleVoice);
attachBtn.addEventListener('click', pickPDF);

// Title-bar tools
$('toolNew').addEventListener('click', newConversation);
$('toolStudy').addEventListener('click', () => { setMode('study'); if (studyDoc) openStudyModal(); else pickPDF(); });
$('toolScreen').addEventListener('click', () => send("What's on my screen?"));
$('toolMemory').addEventListener('click', openMemModal);
$('toolSettings').addEventListener('click', openSetModal);

// Window controls
$('winMin').onclick = () => jarvis.windowMinimize();
$('winMax').onclick = () => jarvis.windowMaximize();
$('winClose').onclick = () => jarvis.windowClose();

/* ------------------------------------------------------------------ */
/* Study tutor (PDF -> summary / notes / quiz / flashcards)            */
/* ------------------------------------------------------------------ */
let studyDoc = null;
let studyGen = {};
let studyTab = 'summary';
let flashArr = [], flashIdx = 0;

const STUDY_PROMPTS = {
  summary: (t) => `Summarize this document into clear, well-organized key points a student can revise from. Use Markdown headings and bullets. Stay faithful to the document.\n\nDOCUMENT:\n${t}`,
  notes:   (t) => `Create concise structured study notes from this document: Markdown headings, bullet points, key terms in **bold**, and short examples where helpful.\n\nDOCUMENT:\n${t}`,
  quiz:    (t) => `Create 6 multiple-choice questions testing understanding of this document. Respond with ONLY a JSON array, no prose, no code fence. Format: [{"q":"question","options":["A","B","C","D"],"answer":0}] where answer is the 0-based index of the correct option.\n\nDOCUMENT:\n${t}`,
  flash:   (t) => `Create 8 study flashcards from this document. Respond with ONLY a JSON array, no prose, no code fence. Format: [{"front":"term or question","back":"concise answer"}].\n\nDOCUMENT:\n${t}`,
};
const tabLabel = (t) => ({ summary: 'Summary', notes: 'Notes', quiz: 'Quiz', flash: 'Flashcards' }[t] || t);
const escHtml = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

function studyModel() {
  const o = [...modelSelect.options].find((x) => x.value.startsWith('qwen2.5') && !/vl/i.test(x.value));
  return o ? o.value : currentModel;
}
function docText() { return (studyDoc.text || '').slice(0, 18000); }

async function pickPDF() {
  const doc = await jarvis.pdfPick();
  if (!doc) return;
  if (doc.error) return toast('PDF error: ' + doc.error);
  if (!doc.text || doc.text.trim().length < 40) return toast('No selectable text in that PDF (scanned?).');
  studyDoc = doc; studyGen = {};
  setMode('study');
  openStudyModal();
}
function openStudyModal() {
  if (!studyDoc) return toast('Load a PDF first (tap 📎).');
  $('studyTitle').textContent = `✦ ${studyDoc.name} · ${studyDoc.pages} pages`;
  $('studyModal').hidden = false;
  selectStudyTab(studyTab || 'summary');
}
function selectStudyTab(tab) {
  studyTab = tab;
  document.querySelectorAll('.study-tab').forEach((t) => t.classList.toggle('is-active', t.dataset.tab === tab));
  renderStudyTab();
}
function renderStudyTab() {
  const body = $('studyBody');
  if (studyGen[studyTab]) { renderStudyContent(studyTab); return; }
  body.innerHTML = `<div class="study-gen"><p>Generate <b>${tabLabel(studyTab)}</b> from<br><b>${escHtml(studyDoc.name)}</b>?</p><button class="study-genbtn" id="studyGenBtn">Generate ${tabLabel(studyTab)}</button></div>`;
  $('studyGenBtn').addEventListener('click', () => generateStudy(studyTab));
}
function generateStudy(tab) {
  const body = $('studyBody');
  body.innerHTML = `<div class="study-loading"><div class="orb orb--voice"><div class="orb__core"></div><div class="orb__ring"></div></div><p>Generating ${tabLabel(tab)}…</p></div>`;
  let acc = '';
  jarvis.chat(
    { model: studyModel(), messages: [{ role: 'user', content: STUDY_PROMPTS[tab](docText()) }], options: { temperature: 0.4, num_ctx: 8192 } },
    {
      onChunk: (ch) => { acc += ch; if (tab === 'summary' || tab === 'notes') body.innerHTML = '<div class="study-md">' + window.renderMarkdown(acc) + '</div>'; },
      onDone: () => { studyGen[tab] = acc; if (studyTab === tab) renderStudyContent(tab); },
      onError: (e) => { body.innerHTML = '<div class="study-err">⚠ ' + escHtml(String(e)) + '</div>'; },
    }
  );
}
function renderStudyContent(tab) {
  const body = $('studyBody');
  const raw = studyGen[tab];
  if (tab === 'summary' || tab === 'notes') {
    body.innerHTML = '<div class="study-md">' + window.renderMarkdown(raw) + '</div>' + regenBtn(tab);
    addCopyButtons(body); bindRegen(tab); return;
  }
  const data = parseJSONblock(raw);
  if (tab === 'quiz') renderQuiz(data);
  else if (tab === 'flash') renderFlash(data);
}
function parseJSONblock(s) {
  s = String(s).replace(/```json/gi, '').replace(/```/g, '').trim();
  const tryParse = (x) => { try { return JSON.parse(x); } catch { return null; } };
  const m = s.match(/\[[\s\S]*\]/);
  let r = m && tryParse(m[0]);
  if (r) return r;
  const start = s.indexOf('[');
  const lastObj = s.lastIndexOf('}');
  if (start >= 0 && lastObj > start) r = tryParse(s.slice(start, lastObj + 1) + ']');
  return r || null;
}
function regenBtn(tab) { return `<div class="study-regen"><button class="study-regen__btn" data-regen="${tab}">↻ Regenerate</button></div>`; }
function bindRegen(tab) {
  const b = $('studyBody').querySelector(`[data-regen="${tab}"]`);
  if (b) b.addEventListener('click', () => { delete studyGen[tab]; generateStudy(tab); });
}
function studyErrHtml(tab) { return '<div class="study-err">Could not read the generated ' + tabLabel(tab) + '.</div>' + regenBtn(tab); }

function renderQuiz(arr) {
  const body = $('studyBody');
  if (!Array.isArray(arr) || !arr.length) { body.innerHTML = studyErrHtml('quiz'); bindRegen('quiz'); return; }
  let html = '<div class="quiz">';
  arr.forEach((q, i) => {
    html += `<div class="quiz-q" data-ans="${q.answer}"><div class="quiz-q__t">${i + 1}. ${escHtml(q.q)}</div><div class="quiz-opts">`;
    (q.options || []).forEach((o, j) => { html += `<button class="quiz-opt" data-j="${j}">${escHtml(o)}</button>`; });
    html += '</div></div>';
  });
  html += '<div class="quiz-score" id="quizScore"></div></div>' + regenBtn('quiz');
  body.innerHTML = html;
  bindRegen('quiz');
  let answered = 0, correct = 0;
  body.querySelectorAll('.quiz-q').forEach((qel) => {
    const ans = +qel.dataset.ans;
    qel.querySelectorAll('.quiz-opt').forEach((opt) => {
      opt.addEventListener('click', () => {
        if (qel.classList.contains('done')) return;
        qel.classList.add('done');
        if (+opt.dataset.j === ans) { opt.classList.add('right'); correct++; }
        else { opt.classList.add('wrong'); const r = qel.querySelector(`.quiz-opt[data-j="${ans}"]`); if (r) r.classList.add('right'); }
        if (++answered === arr.length) $('quizScore').textContent = `Score: ${correct}/${arr.length}`;
      });
    });
  });
}
function renderFlash(arr) {
  const body = $('studyBody');
  if (!Array.isArray(arr) || !arr.length) { body.innerHTML = studyErrHtml('flash'); bindRegen('flash'); return; }
  flashArr = arr; flashIdx = 0;
  body.innerHTML = `<div class="flash">
      <div class="flash-card" id="flashCard"><div class="flash-inner">
        <div class="flash-front" id="flashFront"></div><div class="flash-back" id="flashBack"></div>
      </div></div>
      <div class="flash-ctrls"><button id="flashPrev">‹</button><span id="flashCount"></span><button id="flashNext">›</button></div>
      <p class="flash-hint">click card to flip</p>
    </div>` + regenBtn('flash');
  bindRegen('flash');
  const card = $('flashCard');
  card.addEventListener('click', () => card.classList.toggle('flipped'));
  $('flashPrev').addEventListener('click', (e) => { e.stopPropagation(); flashIdx = (flashIdx - 1 + flashArr.length) % flashArr.length; showFlash(); });
  $('flashNext').addEventListener('click', (e) => { e.stopPropagation(); flashIdx = (flashIdx + 1) % flashArr.length; showFlash(); });
  showFlash();
}
function showFlash() {
  const c = flashArr[flashIdx] || {};
  $('flashCard').classList.remove('flipped');
  $('flashFront').textContent = c.front || '';
  $('flashBack').textContent = c.back || '';
  $('flashCount').textContent = `${flashIdx + 1} / ${flashArr.length}`;
}

$('studyTabs').addEventListener('click', (e) => { const t = e.target.closest('.study-tab'); if (t) selectStudyTab(t.dataset.tab); });
$('studyClose').addEventListener('click', () => { $('studyModal').hidden = true; });
$('studyModal').addEventListener('click', (e) => { if (e.target.id === 'studyModal') $('studyModal').hidden = true; });

/* ------------------------------------------------------------------ */
/* Modes + assistant memory                                            */
/* ------------------------------------------------------------------ */
function renderModeMenu() {
  const menu = $('modeMenu');
  menu.innerHTML = '';
  for (const m of MODES) {
    const b = document.createElement('button');
    b.className = 'mode-item' + (m.id === currentMode.id ? ' is-active' : '');
    b.innerHTML = `<span class="mode-item__ico">${m.icon}</span><span><b>${m.name}</b><span class="mode-item__desc">${m.desc}</span></span>`;
    b.addEventListener('click', (e) => { e.stopPropagation(); activateMode(m.id); menu.hidden = true; });
    menu.appendChild(b);
  }
}
function setMode(id) {
  currentMode = MODES.find((m) => m.id === id) || MODES[0];
  modeValue.textContent = currentMode.name;
  localStorage.setItem('jarvis.mode', currentMode.id);
  const opt = [...modelSelect.options].find((o) => o.value.startsWith(currentMode.model));
  if (opt) setModel(opt.value);
  updateTelemetryStatic();
  renderModeMenu();
}
async function activateMode(id) {
  setMode(id);
  const apps = currentMode.apps || [];
  for (const a of apps) { try { await jarvis.sysLaunch(a); } catch {} }
  toast(apps.length ? `${currentMode.name} · opening ${apps.join(', ')}` : `Mode · ${currentMode.name}`);
}

const UNIT_MS = { second: 1000, minute: 60000, hour: 3600000 };
const fmtTime = () => new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const fmtDate = () => new Date().toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' });
function notify(title, body, speak) {
  try { new Notification(title, { body: body || '' }); } catch {}
  if (speak) sayOnce(body || title);
}
const timeOfDay = () => { const h = new Date().getHours(); return h < 12 ? 'morning' : h < 17 ? 'afternoon' : 'evening'; };
async function buildBriefing() {
  const parts = [`Good ${timeOfDay()}, Jaydeep.`, `It's ${fmtTime()}, ${fmtDate()}.`];
  try { const w = await jarvis.sysWeather(); if (w && w.ok && w.text) parts.push(`Weather is ${w.text}.`); } catch {}
  try {
    const rl = await jarvis.reminderList();
    if (rl.length) parts.push(`You have ${rl.length} reminder${rl.length > 1 ? 's' : ''}: ` + rl.slice(0, 3).map((r) => `${r.text} at ${new Date(r.fireAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`).join('; ') + '.');
    else parts.push('No reminders scheduled.');
  } catch {}
  if (memoryFacts.length) parts.push(`In case it helps: ${memoryFacts.slice(-2).map((m) => m.text).join('; ')}.`);
  return parts.join(' ');
}
function fastModel() {
  const o = [...modelSelect.options].find((x) => x.value.startsWith('llama3.2'));
  return o ? o.value : currentModel;
}
async function maybeExtractMemory(c) {
  const turns = c.messages.filter((m) => m.role === 'user').length;
  if (turns - (c._lastExtract || 0) < 3) return;
  c._lastExtract = turns;
  const convo = c.messages.slice(-12).map((m) => `${m.role}: ${m.content}`).join('\n');
  const prompt = `From this conversation, extract durable facts worth remembering long-term about the user (name, preferences, schedule, projects, goals, likes/dislikes). Respond with ONLY a JSON array of short plain strings. Use [] if there is nothing durable.\n\nCONVERSATION:\n${convo}`;
  let acc = '';
  try {
    await new Promise((res) => jarvis.chat(
      { model: fastModel(), messages: [{ role: 'user', content: prompt }], options: { temperature: 0.2, num_ctx: 4096 } },
      { onChunk: (x) => (acc += x), onDone: res, onError: res }
    ));
    const arr = parseJSONblock(acc);
    if (Array.isArray(arr)) {
      const seen = new Set(memoryFacts.map((m) => m.text.toLowerCase()));
      for (const f of arr) {
        const ft = String(f).trim();
        if (ft && ft.length < 200 && !seen.has(ft.toLowerCase())) { memoryFacts = await jarvis.memoryAdd(ft); seen.add(ft.toLowerCase()); }
      }
      renderMemList();
    }
  } catch {}
}

// Parse a spoken/typed control command. Returns an ack string, HANDLED (confirm
// flow took over), or null if it's not a built-in command.
async function tryCommand(text, opts = {}) {
  const t = text.trim();
  let m;

  if (/^(?:what'?s|what is|tell me)?\s*(?:the\s+)?time\b/i.test(t) || /\bwhat time\b/i.test(t)) return `It's ${fmtTime()}.`;
  if (/\b(?:what'?s|what is|tell me)\b.*\b(?:date|day)\b/i.test(t) || /^date$/i.test(t)) return `Today is ${fmtDate()}.`;
  m = t.match(/\bset (?:a )?timer (?:for )?(\d+)\s*(second|minute|hour)/i);
  if (m) { jarvis.reminderAdd({ text: `Your ${m[1]} ${m[2]} timer is up.`, fireAt: Date.now() + +m[1] * UNIT_MS[m[2].toLowerCase()], kind: 'timer' }); return `Timer set for ${m[1]} ${m[2]}${+m[1] > 1 ? 's' : ''}.`; }
  m = t.match(/\bremind me to (.+?) (?:in|after) (\d+)\s*(second|minute|hour)/i);
  if (m) { const what = m[1].trim(); jarvis.reminderAdd({ text: what, fireAt: Date.now() + +m[2] * UNIT_MS[m[3].toLowerCase()], kind: 'reminder' }); return `I'll remind you to ${what} in ${m[2]} ${m[3]}${+m[2] > 1 ? 's' : ''}.`; }
  m = t.match(/^(?:search|google|look up)\s+(?:for\s+)?(.+)/i);
  if (m) { jarvis.sysSearch(m[1].replace(/[.?!]+$/, '').trim()); return `Searching for ${m[1].trim()}.`; }
  if (/\b(?:take|capture|grab)\b.*\bscreenshot\b|^screenshot$/i.test(t)) { const r = await jarvis.sysScreenshot(); return r && r.ok ? 'Screenshot saved to your Pictures.' : "Couldn't take a screenshot."; }
  m = t.match(/\b(?:volume|sound)\s+(up|down)\b/i);
  if (m) { jarvis.sysVolume(m[1].toLowerCase()); return `Volume ${m[1].toLowerCase()}.`; }
  if (/\b(?:mute|unmute)\b/i.test(t)) { jarvis.sysVolume('mute'); return 'Toggled mute.'; }
  if (/\block (?:my )?(?:pc|computer|screen|laptop)\b/i.test(t)) { jarvis.sysPower('lock'); return 'Locking your PC.'; }
  if (/\b(?:put .* to sleep|go to sleep|sleep the (?:pc|computer))\b/i.test(t)) { jarvis.sysPower('sleep'); return 'Going to sleep.'; }

  // ---- media playback ----
  if (/^(?:pause|play|resume)(?:\s+(?:the\s+)?(?:music|song|track|video|media|playback|it|this))?$/i.test(t)) { await jarvis.sysExec(VK('0xB3')); return /pause/i.test(t) ? 'Paused.' : 'Resuming playback.'; }
  if (/^(?:next|skip)(?:\s+(?:song|track|this))?$/i.test(t) || /\b(?:next|skip)\s+(?:song|track)\b/i.test(t)) { await jarvis.sysExec(VK('0xB0')); return 'Next track.'; }
  if (/\b(?:previous|prev|last)\s+(?:song|track)\b/i.test(t) || /\b(?:go back|back)\s+a\s+(?:song|track)\b/i.test(t)) { await jarvis.sysExec(VK('0xB1')); return 'Previous track.'; }
  if (/\bstop\s+(?:the\s+)?(?:music|song|track|playback|media)\b/i.test(t)) { await jarvis.sysExec(VK('0xB2')); return 'Stopped.'; }

  // ---- brightness ----
  m = t.match(/\b(?:set\s+)?brightness\s+(?:to\s+)?(\d{1,3})\s*%?/i);
  if (m) { const n = Math.max(0, Math.min(100, +m[1])); await jarvis.sysExec(`(Get-WmiObject -Namespace root/WMI -Class WmiMonitorBrightnessMethods).WmiSetBrightness(1,${n})`); return `Brightness set to ${n}%.`; }
  if (/\bbrightness\b/i.test(t) && /\b(up|down|increase|decrease|raise|lower|higher|dimmer|brighter)\b/i.test(t)) {
    const up = /\b(up|increase|raise|higher|brighter)\b/i.test(t); const d = up ? 15 : -15;
    await jarvis.sysExec(`$b=(Get-WmiObject -Namespace root/WMI -Class WmiMonitorBrightness).CurrentBrightness;$n=[Math]::Max(0,[Math]::Min(100,$b+(${d})));(Get-WmiObject -Namespace root/WMI -Class WmiMonitorBrightnessMethods).WmiSetBrightness(1,$n)`);
    return `Brightness ${up ? 'up' : 'down'}.`;
  }

  // ---- window management ----
  if (/\bshow\s+(?:the\s+)?desktop\b|\bminimi[sz]e\s+all\b/i.test(t)) { await jarvis.sysExec(WINKEY('0x44')); return 'Showing the desktop.'; }
  if (/\bminimi[sz]e\b(?!\s+all)/i.test(t)) { await jarvis.sysExec(WINKEY('0x28')); return 'Minimized.'; }
  if (/\bmaximi[sz]e\b/i.test(t)) { await jarvis.sysExec(WINKEY('0x26')); return 'Maximized.'; }
  if (/\b(?:switch|next)\s+window\b|\balt[\s-]?tab\b/i.test(t)) { await jarvis.sysExec(SK('%{TAB}')); return 'Switching window.'; }

  // ---- power (destructive -> confirm first) ----
  if (/\b(?:shut\s?down|power off|turn off)\b.*\b(pc|computer|laptop|system|machine)\b|^shut\s?down$/i.test(t)) return requestConfirm(text, 'shutdown /s /t 0', 'shut down your PC', opts);
  if (/\b(?:restart|reboot)\b.*\b(pc|computer|laptop|system|machine)\b|^(?:restart|reboot)$/i.test(t)) return requestConfirm(text, 'shutdown /r /t 0', 'restart your PC', opts);
  if (/\b(?:sign|log)\s?(?:out|off)\b/i.test(t)) return requestConfirm(text, 'shutdown /l', 'sign you out', opts);
  if (/\bhibernate\b/i.test(t)) { await jarvis.sysExec('shutdown /h'); return 'Hibernating.'; }
  if (/\bempty\b.*\b(?:recycle bin|trash|recycling)\b/i.test(t)) return requestConfirm(text, 'Clear-RecycleBin -Force -ErrorAction SilentlyContinue', 'empty your Recycle Bin', opts);

  // ---- open known folders ----
  m = t.match(/\bopen\b.*\b(downloads|documents|desktop|pictures|music|videos|recycle bin)\b/i);
  if (m) {
    const f = m[1].toLowerCase();
    const map = { downloads: 'shell:Downloads', documents: 'shell:Personal', desktop: 'shell:Desktop', pictures: 'shell:My Pictures', music: 'shell:My Music', videos: 'shell:My Video', 'recycle bin': 'shell:RecycleBinFolder' };
    await jarvis.sysExec(`explorer.exe "${map[f]}"`); return `Opening ${f}.`;
  }

  // ---- system info (speak the value) ----
  if (/\bbattery\b|\bcharge\b.*\b(left|remaining)\b/i.test(t)) {
    const r = await jarvis.sysExec(`$b=Get-CimInstance Win32_Battery;if($b){"$($b.EstimatedChargeRemaining)"}else{"none"}`);
    const v = (r.out || '').trim();
    return (v && v !== 'none') ? `Battery is at ${v}%.` : "I couldn't read the battery — this might be a desktop.";
  }
  if (/\b(?:ram|memory)\b/i.test(t) && /\b(usage|used|free|how much|left|status)\b/i.test(t)) {
    const r = await jarvis.sysExec(`$o=Get-CimInstance Win32_OperatingSystem;[math]::Round(($o.TotalVisibleMemorySize-$o.FreePhysicalMemory)/$o.TotalVisibleMemorySize*100)`);
    const v = (r.out || '').trim(); return v ? `Memory is about ${v}% used.` : "I couldn't read memory usage.";
  }
  if (/\bcpu\b/i.test(t) && /\b(usage|load|how (busy|hard|much)|status)\b/i.test(t)) {
    const r = await jarvis.sysExec(`[math]::Round((Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average)`);
    const v = (r.out || '').trim(); return v ? `CPU is at about ${v}%.` : "I couldn't read CPU usage.";
  }

  // ---- type text into the focused window ----
  m = t.match(/^type\s+(.+)/i);
  if (m) { const esc = m[1].replace(/[+^%~(){}\[\]]/g, '{$&}'); await jarvis.sysExec(SK(esc)); return 'Typed it.'; }

  if (/\b(?:good morning|good afternoon|good evening|brief me|daily briefing|briefing|what'?s my day|catch me up)\b/i.test(t)) return await buildBriefing();
  if (/\bweather\b|temperature outside|how (?:hot|cold) is it/i.test(t)) { const w = await jarvis.sysWeather(); return w && w.ok ? `It's ${w.text} where you are.` : "I couldn't get the weather right now."; }
  if (/\b(?:remember|save)\b.*\bclipboard\b/i.test(t)) { const c = await jarvis.sysClipboard(); if (c && c.trim()) { const v = c.slice(0, 200); memoryFacts.push({ id: 'tmp', text: v }); jarvis.memoryAdd(v).then((l) => { memoryFacts = l; renderMemList(); }); return 'Saved your clipboard to memory.'; } return 'Your clipboard is empty.'; }
  if (/\bclipboard\b|what did i (?:just )?copy/i.test(t)) { const c = await jarvis.sysClipboard(); return c && c.trim() ? `Your clipboard says: ${c.slice(0, 300)}` : 'Your clipboard is empty.'; }
  if (/\b(?:list|show|what are|any)\b.*\breminders?\b/i.test(t)) { const rl = await jarvis.reminderList(); if (!rl.length) return 'You have no reminders.'; return 'Reminders: ' + rl.slice(0, 5).map((r) => `${r.text} at ${new Date(r.fireAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`).join('; ') + '.'; }

  m = t.match(/\b(?:turn on|activate|switch to|enter|go to)\s+([a-z]+)\s*mode\b/i);
  if (m) {
    const mode = MODES.find((x) => x.id === m[1].toLowerCase() || x.name.toLowerCase() === m[1].toLowerCase());
    if (mode) {
      setMode(mode.id);
      const apps = mode.apps || [];
      for (const a of apps) { try { await jarvis.sysLaunch(a); } catch {} }
      return apps.length ? `${mode.name} mode on — opening ${apps.join(', ')}.` : `${mode.name} mode on.`;
    }
  }
  m = t.match(/^(?:open|launch|run)\s+(.+)/i);
  if (m) { const r = await jarvis.sysLaunch(m[1].replace(/[.?!]+$/, '').trim()); return r.ok ? `Opening ${r.opened}.` : `Sorry, I couldn't find ${m[1].trim()}.`; }
  m = t.match(/^(?:close|quit|kill)\s+(.+)/i);
  if (m) { const r = await jarvis.sysClose(m[1].replace(/[.?!]+$/, '').trim()); return r.ok ? `Closing ${m[1].trim()}.` : `I can't close ${m[1].trim()} yet.`; }
  if (/\b(?:new|fresh|clear|reset)\s+(?:conversation|chat)\b/i.test(t)) { newConversation(); return 'Started a fresh conversation.'; }
  return null;
}

/* ------------------------------------------------------------------ */
/* Interaction mode (text | voice | both)                              */
/* ------------------------------------------------------------------ */
let interaction = localStorage.getItem('jarvis.interaction') || 'both';
const INTERACT_LABEL = { text: 'Muted', voice: 'Voice', both: 'Voice On' };
function applyInteraction() {
  $('interactText').textContent = INTERACT_LABEL[interaction];
  if (interaction === 'text') { voiceEnabled = false; jarvis.voiceEnable(false); setReactor('off'); }
  else if (!voiceEnabled) { voiceEnabled = true; jarvis.voiceEnable(true); setReactor('boot'); }
}
function cycleInteraction() {
  interaction = interaction === 'both' ? 'text' : interaction === 'text' ? 'voice' : 'both';
  localStorage.setItem('jarvis.interaction', interaction);
  applyInteraction();
  toast('Interaction · ' + INTERACT_LABEL[interaction]);
}
$('interactBtn').addEventListener('click', cycleInteraction);

function setInteractionTo(v) {
  interaction = v;
  localStorage.setItem('jarvis.interaction', v);
  applyInteraction();
  document.querySelectorAll('#setInteract button').forEach((b) => b.classList.toggle('is-active', b.dataset.v === v));
}
function openSetModal() {
  $('setModel').innerHTML = modelSelect.innerHTML;
  $('setModel').value = modelSelect.value;
  $('setDevice').textContent = voiceDevice;
  document.querySelectorAll('#setInteract button').forEach((b) => b.classList.toggle('is-active', b.dataset.v === interaction));
  $('setModal').hidden = false;
}
$('setClose').addEventListener('click', () => { $('setModal').hidden = true; });
$('setModal').addEventListener('click', (e) => { if (e.target.id === 'setModal') $('setModal').hidden = true; });
$('setInteract').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setInteractionTo(b.dataset.v); });
$('setModel').addEventListener('change', () => setModel($('setModel').value));
$('setMemBtn').addEventListener('click', () => { $('setModal').hidden = true; openMemModal(); });
$('setClearConvs').addEventListener('click', () => { conversations = []; newConversation(); $('setModal').hidden = true; toast('Conversation reset.'); });

$('modeBtn').addEventListener('click', (e) => { e.stopPropagation(); const mn = $('modeMenu'); mn.hidden = !mn.hidden; });
document.addEventListener('click', () => { $('modeMenu').hidden = true; });

async function loadMemory() {
  try { memoryFacts = await jarvis.memoryGet(); } catch { memoryFacts = []; }
  renderMemList();
}
function renderMemList() {
  const list = $('memList');
  if (!list) return;
  if (!memoryFacts.length) { list.innerHTML = '<div class="mem-empty">Nothing yet. Tell JARVIS “remember …”.</div>'; return; }
  list.innerHTML = '';
  for (const m of memoryFacts) {
    const row = document.createElement('div');
    row.className = 'mem-item';
    const span = document.createElement('span'); span.textContent = m.text;
    const del = document.createElement('button'); del.textContent = '×'; del.title = 'Forget';
    del.addEventListener('click', async () => { if (m.id && m.id !== 'tmp') memoryFacts = await jarvis.memoryDelete(m.id); renderMemList(); });
    row.append(span, del);
    list.appendChild(row);
  }
}
function openMemModal() { $('memModal').hidden = false; renderMemList(); $('memInput').focus(); }
$('memClose').addEventListener('click', () => { $('memModal').hidden = true; });
$('memModal').addEventListener('click', (e) => { if (e.target.id === 'memModal') $('memModal').hidden = true; });
$('memAddBtn').addEventListener('click', async () => { const v = $('memInput').value.trim(); if (!v) return; memoryFacts = await jarvis.memoryAdd(v); $('memInput').value = ''; renderMemList(); });
$('memInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('memAddBtn').click(); });
$('memClearBtn').addEventListener('click', async () => { memoryFacts = await jarvis.memoryClear(); renderMemList(); });

/* ------------------------------------------------------------------ */
/* Voice (always-listening; events drive the reactor)                  */
/* ------------------------------------------------------------------ */
let voiceEnabled = false;

function stripForSpeech(md) {
  return String(md)
    .replace(/```[\s\S]*?```/g, ' . ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*_>#`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function handleVoiceEvent(msg) {
  switch (msg.type) {
    case 'ready':      voiceEnabled = true; if (!streaming) setReactor('idle'); break;
    case 'state':      // don't let the always-on sidecar's resting states override an in-progress reply
                       if (streaming && (msg.state === 'idle' || msg.state === 'listening')) break;
                       setReactor(msg.state); break;
    case 'wake':       setReactor('listening'); break;
    case 'transcript': onVoiceTranscript(msg.text); break;
    case 'info': {
      const md = /speech engine on (\w+)/i.exec(msg.message);
      if (md) { voiceDevice = md[1].toUpperCase(); const sd = $('setDevice'); if (sd) sd.textContent = voiceDevice; updateTelemetryStatic(); }
      break;
    }
    case 'error':      toast('Voice: ' + msg.message); break;
  }
}
function onVoiceTranscript(text) {
  text = (text || '').trim();
  if (!text) return;
  if (streaming) {                       // barge-in: abort the current reply, then handle this
    aborting = true; pendingVoiceText = text;
    if (currentReqId) jarvis.cancelChat(currentReqId);
    return;
  }
  send(text, { speak: true });           // spoken input -> spoken reply
}
function toggleVoice() {
  voiceEnabled = !voiceEnabled;
  jarvis.voiceEnable(voiceEnabled);
  setReactor(voiceEnabled ? 'boot' : 'off');
  if (!voiceEnabled) jarvis.voiceStopSpeaking();
}
function initVoice() {
  if (!window.jarvis || !jarvis.onVoiceEvent) return;
  jarvis.onVoiceEvent(handleVoiceEvent);
  if (interaction !== 'text') { voiceEnabled = true; setReactor('boot'); jarvis.voiceEnable(true); }
  else { voiceEnabled = false; setReactor('off'); }
}

/* ------------------------------------------------------------------ */
/* Helpers + boot                                                      */
/* ------------------------------------------------------------------ */
let toastTimer;
function toast(msg) {
  toastEl.textContent = msg; toastEl.classList.add('is-visible');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => toastEl.classList.remove('is-visible'), 2800);
}

load();
currentMode = MODES.find((m) => m.id === (localStorage.getItem('jarvis.mode') || 'general')) || MODES[0];
modeValue.textContent = currentMode.name;
renderModeMenu();
$('interactText').textContent = INTERACT_LABEL[interaction];
loadMemory();
if (window.Reactor) Reactor.init();
renderModelPanel();
initOllama();
initVoice();
startTelemetry();
if (window.jarvis && jarvis.onReminderFire) jarvis.onReminderFire((r) => notify(r.kind === 'timer' ? '⏰ Timer' : '🔔 Reminder', r.text, interaction !== 'text'));
updateSendEnabled();
autoGrow();
input.focus();
console.log('Jarvis renderer ready');
