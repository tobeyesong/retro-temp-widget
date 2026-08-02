// VITAL TEMPS — preload bridge
// Exposes a minimal, read-only send channel so the renderer (logger.js)
// can forward vitals events/ticks to the main process.

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('vitalsBridge', {
  // msg shapes:
  //   { type: 'event', ts, level, text, cause? }  — derived log event
  //   { type: 'tick', sensor, value, status, ts } — raw sensor reading
  send: (msg) => ipcRenderer.send('vitals', msg),
  // returns the latest system sample: { cpuPct, memUsedMb, memTotalMb, memPct }
  getSysStats: () => ipcRenderer.invoke('sys-stats')
});

// Frameless-window controls for the header buttons (minimize / maximize).
contextBridge.exposeInMainWorld('vitalsWin', {
  minimize: () => ipcRenderer.send('win-minimize'),
  toggleMaximize: () => ipcRenderer.send('win-toggle-maximize')
});
