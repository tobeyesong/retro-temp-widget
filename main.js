// VITAL TEMPS — Electron main process
// Frameless always-on-top desktop widget window + local vitals monitor
// (HTTP/SSE on 127.0.0.1:7331) so external tools can watch the widget live.

const { app, BrowserWindow, Menu, ipcMain } = require('electron');
const http = require('http');
const fs = require('fs');
const path = require('path');

// Single instance: if a second copy is launched, focus the existing window.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  let win = null;

  // ---------------------------------------------------------------------------
  // Vitals monitoring state
  // ---------------------------------------------------------------------------

  const startedAt = Date.now();
  const sensors = {};        // latest reading per sensor: { CPU: {value, status}, ... }
  const events = [];         // ring buffer of the last 500 events/ticks
  const MAX_EVENTS = 500;
  const sseClients = new Set();

  // Log dir: userData for packaged builds, project dir in dev.
  function resolveLogDir() {
    const base = app.isPackaged ? app.getPath('userData') : __dirname;
    return path.join(base, 'logs');
  }

  function currentLogFile() {
    const d = new Date();
    const ymd = String(d.getFullYear())
      + String(d.getMonth() + 1).padStart(2, '0')
      + String(d.getDate()).padStart(2, '0');
    return path.join(resolveLogDir(), `widget-${ymd}.jsonl`);
  }

  function appendJsonl(obj) {
    try {
      const dir = resolveLogDir();
      fs.mkdirSync(dir, { recursive: true });
      fs.appendFileSync(currentLogFile(), JSON.stringify(obj) + '\n');
    } catch (err) {
      console.error('vitals: failed to write log:', err.message);
    }
  }

  function recordVitals(msg) {
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'tick' && msg.sensor) {
      sensors[msg.sensor] = { value: msg.value, status: msg.status };
    }

    events.push(msg);
    if (events.length > MAX_EVENTS) events.splice(0, events.length - MAX_EVENTS);

    appendJsonl(msg);

    const line = `data: ${JSON.stringify(msg)}\n\n`;
    for (const res of sseClients) {
      try { res.write(line); } catch { /* client vanished; 'close' will clean up */ }
    }
  }

  ipcMain.on('vitals', (_event, msg) => recordVitals(msg));

  // ---------------------------------------------------------------------------
  // HTTP + SSE monitor server (Node built-ins only)
  // ---------------------------------------------------------------------------

  const MONITOR_PORT = 7331;
  let monitorServer = null;

  function sendJson(res, obj, code = 200) {
    const body = JSON.stringify(obj, null, 2);
    res.writeHead(code, { 'Content-Type': 'application/json' });
    res.end(body + '\n');
  }

  function handleRequest(req, res) {
    const url = req.url.split('?')[0];

    if (req.method === 'GET' && url === '/') {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end([
        'VITAL TEMPS — real-time monitor',
        '',
        'Endpoints:',
        '  GET /        this help text',
        '  GET /health  {"ok":true} liveness check',
        '  GET /state   JSON snapshot: uptime, latest reading per sensor, last 20 events',
        '  GET /events  Server-Sent Events stream: replays last 20 events, then live ticks/events',
        '  GET /logs    today\'s full JSONL log (application/x-ndjson)',
        '',
        'Message schema (rendered by the widget, streamed here):',
        '  tick:  { "type": "tick", "sensor": "CPU", "value": 61.2, "status": "ok", "ts": 1730000000000 }',
        '  event: { "type": "event", "ts": 1730000000000, "level": "warn", "text": "...", "cause": "..." }',
        '',
        'Examples:',
        '  curl http://127.0.0.1:7331/state',
        '  curl -N http://127.0.0.1:7331/events',
        ''
      ].join('\n'));
      return;
    }

    if (req.method === 'GET' && url === '/health') {
      sendJson(res, { ok: true });
      return;
    }

    if (req.method === 'GET' && url === '/state') {
      sendJson(res, {
        uptime_s: Math.round((Date.now() - startedAt) / 1000),
        sensors,
        recent_events: events.slice(-20)
      });
      return;
    }

    if (req.method === 'GET' && url === '/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive'
      });
      res.write(': connected\n\n');
      for (const ev of events.slice(-20)) {
        res.write(`data: ${JSON.stringify(ev)}\n\n`);
      }
      sseClients.add(res);
      req.on('close', () => sseClients.delete(res));
      return;
    }

    if (req.method === 'GET' && url === '/logs') {
      const file = currentLogFile();
      if (!fs.existsSync(file)) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('no log file for today yet — the widget has not emitted any readings\n');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
      fs.createReadStream(file).pipe(res);
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('not found — try GET / for the endpoint index\n');
  }

  function startMonitorServer() {
    monitorServer = http.createServer(handleRequest);
    monitorServer.on('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        console.error(`vitals monitor: port ${MONITOR_PORT} already in use — continuing without monitor server`);
      } else {
        console.error('vitals monitor error:', err.message);
      }
      monitorServer = null;
    });
    monitorServer.listen(MONITOR_PORT, '127.0.0.1', () => {
      console.log(`vitals monitor listening on http://127.0.0.1:${MONITOR_PORT}`);
    });
  }

  // ---------------------------------------------------------------------------
  // Widget window
  // ---------------------------------------------------------------------------

  function createWindow() {
    win = new BrowserWindow({
      width: 520,
      height: 420,
      minWidth: 360,
      minHeight: 300,
      frame: false,
      resizable: true,
      alwaysOnTop: true,
      backgroundColor: '#0a0e0a',
      title: 'VITAL TEMPS',
      webPreferences: {
        // Static local files only — keep the sandbox tight.
        nodeIntegration: false,
        contextIsolation: true,
        preload: path.join(__dirname, 'preload.js')
      }
    });

    win.setMenuBarVisibility(false);
    win.loadFile('index.html');

    // Right-click anywhere → context menu with Close.
    win.webContents.on('context-menu', () => {
      Menu.buildFromTemplate([
        { label: 'Close', click: () => win.close() }
      ]).popup({ window: win });
    });

    // Esc closes the window.
    win.webContents.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && input.key === 'Escape') {
        win.close();
      }
    });

    win.on('closed', () => { win = null; });
  }

  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  app.whenReady().then(() => {
    // CmdOrCtrl+Q quits the app even though the window is frameless/menu-less.
    const menu = Menu.buildFromTemplate([
      {
        label: 'App',
        submenu: [
          { role: 'quit', accelerator: 'CmdOrCtrl+Q' }
        ]
      }
    ]);
    Menu.setApplicationMenu(menu);

    startMonitorServer();
    createWindow();
  });

  app.on('will-quit', () => {
    for (const res of sseClients) {
      try { res.end(); } catch { /* already gone */ }
    }
    sseClients.clear();
    if (monitorServer) monitorServer.close();
  });

  app.on('window-all-closed', () => {
    app.quit();
  });
}
