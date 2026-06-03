'use strict';

/**
 * Preload: the only bridge between the (sandboxed) UI and the Node main process.
 * Everything the renderer can do is explicitly whitelisted here on `window.jarvis`.
 */

const { contextBridge, ipcRenderer } = require('electron');

// Track in-flight streaming chats so chunks reach the right caller.
const chatHandlers = new Map();

ipcRenderer.on('chat:chunk', (_e, { requestId, chunk }) => {
  chatHandlers.get(requestId)?.onChunk?.(chunk);
});
ipcRenderer.on('chat:done', (_e, { requestId }) => {
  chatHandlers.get(requestId)?.onDone?.();
  chatHandlers.delete(requestId);
});
ipcRenderer.on('chat:error', (_e, { requestId, error }) => {
  chatHandlers.get(requestId)?.onError?.(error);
  chatHandlers.delete(requestId);
});

contextBridge.exposeInMainWorld('jarvis', {
  // ---- Window controls (custom title bar) ----
  windowMinimize: () => ipcRenderer.send('window:minimize'),
  windowMaximize: () => ipcRenderer.send('window:maximize'),
  windowClose: () => ipcRenderer.send('window:close'),

  // ---- Ollama (the brain) ----
  ollamaStatus: () => ipcRenderer.invoke('ollama:status'),
  listModels: () => ipcRenderer.invoke('ollama:models'),
  ollamaWarm: (model) => ipcRenderer.invoke('ollama:warm', model),

  /**
   * Start a streaming chat.
   * @param {{model:string, messages:Array, options?:object}} payload
   * @param {{onChunk?:fn, onDone?:fn, onError?:fn}} handlers
   * @returns {string} requestId — pass to `cancelChat` to abort.
   */
  chat(payload, handlers) {
    const requestId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    chatHandlers.set(requestId, handlers || {});
    ipcRenderer.send('chat:send', { requestId, ...payload });
    return requestId;
  },

  cancelChat(requestId) {
    // don't delete the handler — let the main process's chat:done finalize/save the partial
    ipcRenderer.send('chat:cancel', { requestId });
  },

  // ---- Assistant memory ----
  memoryGet: () => ipcRenderer.invoke('memory:get'),
  memoryAdd: (text) => ipcRenderer.invoke('memory:add', text),
  memoryDelete: (id) => ipcRenderer.invoke('memory:delete', id),
  memoryClear: () => ipcRenderer.invoke('memory:clear'),

  // ---- Study tutor ----
  pdfPick: () => ipcRenderer.invoke('pdf:pick'),

  // ---- PC control ----
  sysLaunch: (q) => ipcRenderer.invoke('sys:launch', q),
  sysClose: (q) => ipcRenderer.invoke('sys:close', q),
  sysApps: () => ipcRenderer.invoke('sys:apps'),
  sysSearch: (q) => ipcRenderer.invoke('sys:search', q),
  sysVolume: (dir) => ipcRenderer.invoke('sys:volume', dir),
  sysPower: (act) => ipcRenderer.invoke('sys:power', act),
  sysScreenshot: () => ipcRenderer.invoke('sys:screenshot'),
  sysVisionGrab: () => ipcRenderer.invoke('sys:visionGrab'),
  sysExec: (command) => ipcRenderer.invoke('sys:exec', command),
  sysClipboard: () => ipcRenderer.invoke('sys:clipboard'),
  sysWeather: () => ipcRenderer.invoke('sys:weather'),
  reminderAdd: (r) => ipcRenderer.invoke('reminder:add', r),
  reminderList: () => ipcRenderer.invoke('reminder:list'),
  reminderCancel: (id) => ipcRenderer.invoke('reminder:cancel', id),
  onReminderFire: (cb) => ipcRenderer.on('reminder:fire', (_e, r) => cb(r)),

  // ---- Voice helper ----
  voiceEnable: (on) => ipcRenderer.send('voice:enable', on),
  voiceSpeak: (text) => ipcRenderer.send('voice:speak', text),
  voiceSpeakDone: () => ipcRenderer.send('voice:speakDone'),
  voiceStopSpeaking: () => ipcRenderer.send('voice:stopSpeaking'),
  voiceStatus: () => ipcRenderer.invoke('voice:status'),
  onVoiceEvent: (cb) => ipcRenderer.on('voice:event', (_e, msg) => cb(msg)),
});
