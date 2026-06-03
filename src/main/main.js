'use strict';

const { app, BrowserWindow, ipcMain, shell, dialog, clipboard, nativeImage, session } = require('electron');
const path = require('path');
const fs = require('fs');
const { PDFParse } = require('pdf-parse');

// Load an optional project-root .env into process.env WITHOUT clobbering real
// environment variables (zero-dependency). Must run before ./ollama is required
// since that module reads OLLAMA_HOST at load time. Children we spawn (the
// Python voice helper) inherit these too.
(function loadDotEnv() {
  try {
    const txt = fs.readFileSync(path.join(__dirname, '..', '..', '.env'), 'utf8');
    for (const line of txt.split(/\r?\n/)) {
      const s = line.trim();
      if (!s || s.startsWith('#')) continue;
      const eq = s.indexOf('=');
      if (eq === -1) continue;
      const key = s.slice(0, eq).trim();
      let val = s.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
      if (key && !(key in process.env)) process.env[key] = val;
    }
  } catch {}
})();

const ollama = require('./ollama');
const { spawn } = require('child_process');
const WebSocket = require('ws');

let mainWindow = null;

// Abort controllers for in-flight streaming chats, keyed by requestId.
const activeChats = new Map();

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 800,
    minWidth: 920,
    minHeight: 640,
    frame: false, // we draw our own purple/black title bar
    backgroundColor: '#0b0710',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  mainWindow.once('ready-to-show', () => mainWindow.show());

  // External links open in the user's browser, never inside the app.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http')) shell.openExternal(url);
    return { action: 'deny' };
  });

  if (process.argv.includes('--dev')) {
    mainWindow.webContents.openDevTools({ mode: 'detach' });

    // Forward renderer console + crashes to the terminal for verification.
    mainWindow.webContents.on('console-message', (...args) => {
      const ev = args[0];
      const message = ev && typeof ev.message === 'string' ? ev.message : args[2];
      if (message) console.log('[renderer]', message);
    });
    mainWindow.webContents.on('render-process-gone', (_e, details) => {
      console.error('[renderer-gone]', details && details.reason);
    });
  }
}

app.whenReady().then(() => {
  // Local trusted app — allow mic (for the reactor's voice visualizer) and other perms.
  try {
    session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(true));
    session.defaultSession.setPermissionCheckHandler(() => true);
  } catch {}
  createWindow();
  // Warm the app index off the critical path so the first "open X" is instant.
  setTimeout(() => { try { appIndex(); } catch {} }, 1200);
  setTimeout(() => { try { rescheduleAll(); } catch {} }, 1500);
  // Warm the persistent PowerShell so the first PC-control command is fast too.
  setTimeout(() => { try { warmPS(); } catch {} }, 1800);
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

/* ------------------------------------------------------------------ */
/* IPC: window controls                                                */
/* ------------------------------------------------------------------ */
ipcMain.on('window:minimize', () => mainWindow?.minimize());
ipcMain.on('window:maximize', () => {
  if (!mainWindow) return;
  mainWindow.isMaximized() ? mainWindow.unmaximize() : mainWindow.maximize();
});
ipcMain.on('window:close', () => mainWindow?.close());

/* ------------------------------------------------------------------ */
/* IPC: Ollama                                                         */
/* ------------------------------------------------------------------ */
ipcMain.handle('ollama:status', () => ollama.status());
ipcMain.handle('ollama:models', () => ollama.listModels());
ipcMain.handle('ollama:warm', (_e, model) => ollama.warm(model));

ipcMain.on('chat:send', async (event, { requestId, model, messages, options }) => {
  const controller = new AbortController();
  activeChats.set(requestId, controller);

  try {
    await ollama.chatStream(
      { model, messages, options },
      (chunk) => event.sender.send('chat:chunk', { requestId, chunk }),
      controller.signal
    );
    event.sender.send('chat:done', { requestId });
  } catch (err) {
    if (controller.signal.aborted) {
      event.sender.send('chat:done', { requestId });
    } else {
      event.sender.send('chat:error', {
        requestId,
        error: String((err && err.message) || err),
      });
    }
  } finally {
    activeChats.delete(requestId);
  }
});

ipcMain.on('chat:cancel', (_event, { requestId }) => {
  activeChats.get(requestId)?.abort();
  activeChats.delete(requestId);
});

/* ------------------------------------------------------------------ */
/* Voice helper (Python sidecar over a local WebSocket)                */
/* ------------------------------------------------------------------ */
const VOICE_ROOT = path.join(__dirname, '..', '..', 'voice');
const VOICE_PY = path.join(VOICE_ROOT, '.venv', 'Scripts', 'python.exe');
const VOICE_SCRIPT = path.join(VOICE_ROOT, 'jarvis_voice.py');

let voiceProc = null;
let voiceWS = null;
let voiceReady = false;

function toRenderer(msg) {
  mainWindow?.webContents.send('voice:event', msg);
}

function startVoice() {
  if (voiceProc) {
    sendVoiceCmd({ type: 'set_listening', on: true });
    return;
  }
  try {
    voiceProc = spawn(VOICE_PY, [VOICE_SCRIPT], { cwd: path.join(__dirname, '..', '..') });
  } catch (e) {
    toRenderer({ type: 'error', message: 'voice failed to start: ' + e.message });
    voiceProc = null;
    return;
  }
  voiceProc.stdout.on('data', (d) => console.log('[voice]', d.toString().trim()));
  voiceProc.stderr.on('data', (d) => console.log('[voice:err]', d.toString().trim()));
  voiceProc.on('exit', (code) => {
    console.log('[voice] exited with', code);
    voiceProc = null;
    voiceReady = false;
    try { voiceWS && voiceWS.close(); } catch {}
    voiceWS = null;
    toRenderer({ type: 'state', state: 'off' });
  });
  connectVoiceWS();
}

function connectVoiceWS(attempt = 0) {
  if (!voiceProc) return;
  const ws = new WebSocket('ws://127.0.0.1:8765');
  ws.on('open', () => { voiceWS = ws; console.log('[voice] ws connected'); });
  ws.on('message', (data) => {
    let msg;
    try { msg = JSON.parse(data.toString()); } catch { return; }
    if (msg.type === 'ready') voiceReady = true;
    toRenderer(msg);
  });
  ws.on('close', () => {
    if (voiceWS === ws) voiceWS = null;
    if (voiceProc && attempt < 150) setTimeout(() => connectVoiceWS(attempt + 1), 400);
  });
  ws.on('error', () => { try { ws.close(); } catch {} });
}

function sendVoiceCmd(obj) {
  try {
    if (voiceWS && voiceWS.readyState === WebSocket.OPEN) voiceWS.send(JSON.stringify(obj));
  } catch {}
}

ipcMain.on('voice:enable', (_e, on) => {
  if (on) startVoice();
  else sendVoiceCmd({ type: 'set_listening', on: false });
});
ipcMain.on('voice:speak', (_e, text) => sendVoiceCmd({ type: 'speak', text }));
ipcMain.on('voice:speakDone', () => sendVoiceCmd({ type: 'speak_done' }));
ipcMain.on('voice:stopSpeaking', () => sendVoiceCmd({ type: 'stop_speaking' }));
ipcMain.handle('voice:status', () => ({ running: !!voiceProc, ready: voiceReady }));

app.on('before-quit', () => { try { voiceProc && voiceProc.kill(); } catch {} });

/* ------------------------------------------------------------------ */
/* Assistant memory (facts JARVIS remembers, persisted to disk)        */
/* ------------------------------------------------------------------ */
function memFile() {
  return path.join(app.getPath('userData'), 'jarvis-memory.json');
}
function memLoad() {
  try { return JSON.parse(fs.readFileSync(memFile(), 'utf8')); } catch { return []; }
}
function memSave(list) {
  try { fs.writeFileSync(memFile(), JSON.stringify(list, null, 2)); } catch {}
}

ipcMain.handle('memory:get', () => memLoad());
ipcMain.handle('memory:add', (_e, text) => {
  const list = memLoad();
  const t = String(text || '').trim();
  if (t && !list.some((m) => m.text.toLowerCase() === t.toLowerCase())) {
    list.push({ id: 'm' + Date.now(), text: t, at: Date.now() });
    memSave(list);
  }
  return list;
});
ipcMain.handle('memory:delete', (_e, id) => {
  const list = memLoad().filter((m) => m.id !== id);
  memSave(list);
  return list;
});
ipcMain.handle('memory:clear', () => { memSave([]); return []; });

/* ------------------------------------------------------------------ */
/* PDF ingestion (Study tutor)                                         */
/* ------------------------------------------------------------------ */
ipcMain.handle('pdf:pick', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: 'Open a PDF to study',
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
    properties: ['openFile'],
  });
  if (res.canceled || !res.filePaths.length) return null;
  const fp = res.filePaths[0];
  try {
    const parser = new PDFParse({ data: fs.readFileSync(fp) });
    const r = await parser.getText();
    parser.destroy();
    return { name: path.basename(fp), text: r.text || '', pages: r.total || 0 };
  } catch (e) {
    return { error: String(e.message || e) };
  }
});

/* ------------------------------------------------------------------ */
/* PC control — launch apps & websites (Phase 3)                       */
/* ------------------------------------------------------------------ */
const WEB = {
  claude: 'https://claude.ai', chatgpt: 'https://chat.openai.com', gpt: 'https://chat.openai.com',
  gemini: 'https://gemini.google.com', perplexity: 'https://perplexity.ai',
  youtube: 'https://youtube.com', gmail: 'https://mail.google.com', google: 'https://google.com',
  github: 'https://github.com', maps: 'https://maps.google.com', whatsapp: 'https://web.whatsapp.com',
  spotify: 'https://open.spotify.com', netflix: 'https://netflix.com', drive: 'https://drive.google.com',
  translate: 'https://translate.google.com', stackoverflow: 'https://stackoverflow.com',
  reddit: 'https://reddit.com', twitter: 'https://twitter.com', x: 'https://x.com',
};
const ALIASES = {
  vscode: 'visual studio code', vs: 'visual studio code', code: 'visual studio code',
  lunar: 'lunar client', feather: 'feather launcher', liquid: 'liquidlauncher',
  curseforge: 'curseforge', mc: 'minecraft', browser: 'chrome', cmd: 'command prompt',
};
const EXE = {
  chrome: 'chrome.exe', brave: 'brave.exe', edge: 'msedge.exe', firefox: 'firefox.exe',
  'visual studio code': 'Code.exe', discord: 'Discord.exe', steam: 'steam.exe',
  spotify: 'Spotify.exe', notepad: 'notepad.exe', 'lunar client': 'lunarclient.exe',
  'feather launcher': 'Feather Launcher.exe', curseforge: 'CurseForge.exe', roblox: 'RobloxPlayerBeta.exe',
  zoom: 'Zoom.exe', itunes: 'iTunes.exe', calculator: 'Calculator.exe',
};

const normApp = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const alias = (q) => ALIASES[normApp(q)] || q;

let _appIndex = null;
function appIndex() {
  if (_appIndex) return _appIndex;
  _appIndex = [];
  const roots = [
    path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    path.join(process.env.ProgramData || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
  ];
  const walk = (d) => {
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.name.toLowerCase().endsWith('.lnk')) _appIndex.push({ name: e.name.replace(/\.lnk$/i, ''), path: full });
    }
  };
  roots.forEach(walk);
  return _appIndex;
}
function findApp(query) {
  const q = normApp(alias(query));
  if (!q) return null;
  let best = null, score = 0;
  for (const a of appIndex()) {
    const n = normApp(a.name);
    let s = 0;
    if (n === q) s = 100;
    else if (n.startsWith(q)) s = 80;
    else if (n.includes(q)) s = 60;
    else {
      const qt = q.split(' '), nt = new Set(n.split(' '));
      const o = qt.filter((t) => nt.has(t)).length;
      if (o) s = 30 + o * 12;
    }
    if (s > score) { score = s; best = a; }
  }
  return score >= 42 ? best : null;
}
function launchApp(query) {
  const a = findApp(query);
  if (a) { shell.openPath(a.path); return { ok: true, opened: a.name, kind: 'app' }; }
  const q = normApp(alias(query)).replace(/ /g, '');
  for (const k in WEB) { if (q === k || normApp(query).split(' ').includes(k)) { shell.openExternal(WEB[k]); return { ok: true, opened: k, kind: 'web' }; } }
  try { spawn('cmd', ['/c', 'start', '', query], { detached: true, stdio: 'ignore' }).unref(); return { ok: true, opened: query, kind: 'start' }; }
  catch { return { ok: false, query }; }
}
function closeApp(query) {
  const exe = EXE[normApp(alias(query))];
  if (!exe) return { ok: false, query };
  try { spawn('taskkill', ['/IM', exe, '/F'], { detached: true }); return { ok: true, closed: exe }; }
  catch { return { ok: false, query }; }
}

ipcMain.handle('sys:launch', (_e, q) => launchApp(q));
ipcMain.handle('sys:close', (_e, q) => closeApp(q));
ipcMain.handle('sys:apps', () => appIndex().map((a) => a.name));

ipcMain.handle('sys:search', (_e, q) => {
  shell.openExternal('https://www.google.com/search?q=' + encodeURIComponent(q));
  return { ok: true };
});
ipcMain.handle('sys:volume', (_e, dir) => {
  const code = { up: 175, down: 174, mute: 173 }[dir] || 174;
  try { spawn('powershell', ['-NoProfile', '-Command', `(New-Object -ComObject WScript.Shell).SendKeys([char]${code})`], { detached: true }); return { ok: true }; }
  catch (e) { return { ok: false, error: String(e) }; }
});
ipcMain.handle('sys:power', (_e, act) => {
  try {
    if (act === 'lock') spawn('rundll32', ['user32.dll,LockWorkStation'], { detached: true });
    else if (act === 'sleep') spawn('rundll32', ['powrprof.dll,SetSuspendState', '0,1,0'], { detached: true });
    return { ok: true };
  } catch (e) { return { ok: false, error: String(e) }; }
});
ipcMain.handle('sys:clipboard', () => clipboard.readText());
ipcMain.handle('sys:weather', async () => {
  try {
    const r = await fetch('https://wttr.in/?format=%C,+%t', { signal: AbortSignal.timeout(5000) });
    const text = (await r.text()).trim();
    return text && !/unknown|sorry/i.test(text) ? { ok: true, text } : { ok: false };
  } catch { return { ok: false }; }
});

/* ---- Persistent reminders / timers (survive restart) ---- */
function remFile() { return path.join(app.getPath('userData'), 'jarvis-reminders.json'); }
function remLoad() { try { return JSON.parse(fs.readFileSync(remFile(), 'utf8')); } catch { return []; } }
function remSave(l) { try { fs.writeFileSync(remFile(), JSON.stringify(l, null, 2)); } catch {} }
const remTimers = new Map();
function fireReminder(r) {
  remTimers.delete(r.id);
  remSave(remLoad().filter((x) => x.id !== r.id));
  mainWindow?.webContents.send('reminder:fire', { text: r.text, kind: r.kind });
}
function scheduleReminder(r) {
  const delay = r.fireAt - Date.now();
  const t = setTimeout(() => fireReminder(r), Math.max(80, Math.min(delay, 2 ** 31 - 1)));
  remTimers.set(r.id, t);
}
function rescheduleAll() { for (const r of remLoad()) scheduleReminder(r); }

ipcMain.handle('reminder:add', (_e, { text, fireAt, kind }) => {
  const list = remLoad();
  const r = { id: 'r' + Date.now() + Math.random().toString(36).slice(2, 6), text, fireAt, kind: kind || 'reminder' };
  list.push(r); remSave(list); scheduleReminder(r);
  return r;
});
ipcMain.handle('reminder:list', () => remLoad().sort((a, b) => a.fireAt - b.fireAt));
ipcMain.handle('reminder:cancel', (_e, id) => {
  const t = remTimers.get(id); if (t) clearTimeout(t); remTimers.delete(id);
  const list = remLoad().filter((x) => x.id !== id); remSave(list);
  return list;
});

// Capture the whole virtual screen (all monitors) to a PNG at `out`.
function capturePng(out) {
  const ps = `Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=[System.Windows.Forms.SystemInformation]::VirtualScreen; $bmp=New-Object System.Drawing.Bitmap($b.Width,$b.Height); $g=[System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($b.X,$b.Y,0,0,$bmp.Size); $bmp.Save('${out.replace(/\\/g, '\\\\')}',[System.Drawing.Imaging.ImageFormat]::Png); $g.Dispose(); $bmp.Dispose();`;
  return new Promise((res, rej) => {
    const p = spawn('powershell', ['-NoProfile', '-Command', ps]);
    p.on('exit', (c) => (c === 0 ? res() : rej(new Error('exit ' + c))));
    p.on('error', rej);
  });
}

ipcMain.handle('sys:screenshot', async () => {
  try {
    const dir = app.getPath('pictures');
    try { fs.mkdirSync(dir, { recursive: true }); } catch {}
    const out = path.join(dir, `jarvis-${Date.now()}.png`);
    await capturePng(out);
    return { ok: true, path: out };
  } catch (e) { return { ok: false, error: String(e) }; }
});

// Capture the screen and hand it back as a base64 PNG so the vision model can
// "see" it. Briefly hides our own window first so JARVIS doesn't occlude what
// Jaydeep is asking about, and downscales the image so it's quick to process
// on the 6GB GPU. The temp file is deleted right after.
ipcMain.handle('sys:visionGrab', async () => {
  const wasVisible = !!mainWindow && mainWindow.isVisible() && !mainWindow.isMinimized();
  const out = path.join(app.getPath('temp'), `jarvis-vision-${Date.now()}.png`);
  try {
    if (wasVisible) { mainWindow.hide(); await new Promise((r) => setTimeout(r, 240)); }
    await capturePng(out);
  } catch (e) {
    if (wasVisible) { try { mainWindow.show(); } catch {} }
    return { ok: false, error: String(e) };
  }
  if (wasVisible) { try { mainWindow.show(); } catch {} }
  try {
    let img = nativeImage.createFromPath(out);
    if (img.isEmpty()) return { ok: false, error: 'empty capture' };
    if (img.getSize().width > 1280) img = img.resize({ width: 1280 });
    return { ok: true, b64: img.toPNG().toString('base64') };
  } catch (e) {
    return { ok: false, error: String(e) };
  } finally {
    try { fs.unlinkSync(out); } catch {}
  }
});

/* ------------------------------------------------------------------ */
/* General system control — run a PowerShell command (the "do          */
/* anything" engine). The renderer decides what to send and gates      */
/* destructive commands behind a confirmation, so this just executes.  */
/*                                                                      */
/* LATENCY: cold-spawning powershell.exe per command costs ~100-300ms. */
/* We keep ONE long-lived PowerShell process and pipe one-liners to it  */
/* over stdin, framed with unique markers so we can read back each      */
/* command's output + success. Commands are serialized through a queue. */
/* If the warm process is unavailable it falls back to a cold spawn.    */
/* ------------------------------------------------------------------ */
const PS_OUT = '<<JV_OUT>>';
const PS_DONE = '<<JV_DONE>>';
let psProc = null;
let psBuf = '';
let psQueue = [];      // pending { resolve, timer }
let psCurrent = null;  // in-flight command

function startPS() {
  try {
    psProc = spawn('powershell',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', '-'],
      { windowsHide: true });
  } catch { psProc = null; return null; }
  psBuf = '';
  psProc.stdout.on('data', (d) => { psBuf += d.toString(); drainPS(); });
  psProc.stderr.on('data', () => {});   // merged into stdout via *>&1 below
  const die = () => {
    const cur = psCurrent; psCurrent = null;
    try { psProc && psProc.kill(); } catch {}
    psProc = null; psBuf = '';
    if (cur) { clearTimeout(cur.timer); cur.resolve({ ok: false, error: 'powershell exited' }); }
    // pending commands fall back to cold spawn on next call
    const pending = psQueue.splice(0); for (const q of pending) q.cold();
  };
  psProc.on('exit', die);
  psProc.on('error', die);
  return psProc;
}

function drainPS() {
  if (!psCurrent) return;
  const marker = psBuf.indexOf(PS_DONE);
  if (marker === -1) return;
  const lineEnd = psBuf.indexOf('\n', marker);
  if (lineEnd === -1) return;                       // wait for the full DONE line
  const doneLine = psBuf.slice(marker, lineEnd).trim();
  let raw = psBuf.slice(0, marker);
  psBuf = psBuf.slice(lineEnd + 1);
  const oi = raw.indexOf(PS_OUT);
  let out = oi !== -1 ? raw.slice(oi + PS_OUT.length) : raw;
  out = out.replace(/^\r?\n/, '').trimEnd();
  if (out.length > 8000) out = out.slice(0, 8000);
  const ok = /True\s*$/.test(doneLine);
  const cur = psCurrent; psCurrent = null;
  clearTimeout(cur.timer);
  cur.resolve({ ok, out, err: ok ? '' : out, code: ok ? 0 : 1 });
  pumpPS();
}

function pumpPS() {
  if (psCurrent || !psQueue.length) return;
  if (!psProc && !startPS()) { const q = psQueue.shift(); return q.cold(); }
  const q = psQueue.shift();
  psCurrent = q;
  q.timer = setTimeout(() => {
    if (psCurrent === q) {
      psCurrent = null;
      try { psProc && psProc.kill(); } catch {}   // a hung command — restart the shell
      psProc = null; psBuf = '';
      q.resolve({ ok: false, error: 'timed out' });
      pumpPS();
    }
  }, q.timeoutMs);
  // One framed statement: run the command, capture all streams, emit markers.
  const wrapped =
    `try{$o=@(& {${q.command}} 2>&1)|Out-String;Write-Output '${PS_OUT}';Write-Output $o;Write-Output ('${PS_DONE}'+$?)}` +
    `catch{Write-Output '${PS_OUT}';Write-Output $_.Exception.Message;Write-Output '${PS_DONE}False'}\n`;
  try { psProc.stdin.write(wrapped); }
  catch { psCurrent = null; clearTimeout(q.timer); q.cold(); }
}

// Cold fallback: spawn a one-shot PowerShell (original behavior).
function runPSCold(command, timeoutMs = 20000) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (r) => { if (!done) { done = true; resolve(r); } };
    let p;
    try {
      p = spawn('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command], { windowsHide: true });
    } catch (e) { return finish({ ok: false, error: String(e) }); }
    let out = '', err = '';
    p.stdout.on('data', (d) => { out += d.toString(); if (out.length > 8000) out = out.slice(0, 8000); });
    p.stderr.on('data', (d) => { err += d.toString(); if (err.length > 4000) err = err.slice(0, 4000); });
    const timer = setTimeout(() => { try { p.kill(); } catch {} finish({ ok: false, error: 'timed out' }); }, timeoutMs);
    p.on('error', (e) => { clearTimeout(timer); finish({ ok: false, error: String(e) }); });
    p.on('exit', (code) => { clearTimeout(timer); finish({ ok: code === 0, code, out: out.trim(), err: err.trim() }); });
  });
}

// Multi-line commands can't be framed over the warm stdin protocol — use cold.
function runPS(command, timeoutMs = 20000) {
  if (/[\r\n]/.test(command)) return runPSCold(command, timeoutMs);
  return new Promise((resolve) => {
    psQueue.push({ command, timeoutMs, resolve, timer: null, cold: () => runPSCold(command, timeoutMs).then(resolve) });
    pumpPS();
  });
}

// Warm the shell at startup so the very first command is fast too.
function warmPS() { try { runPS('1'); } catch {} }

ipcMain.handle('sys:exec', (_e, command) => {
  if (typeof command !== 'string' || !command.trim()) return { ok: false, error: 'empty command' };
  return runPS(command);
});

app.on('before-quit', () => { try { psProc && psProc.kill(); } catch {} });
