// VITAL TEMPS — Electron main process
// Frameless always-on-top desktop widget window + local vitals monitor
// (HTTP/SSE on 127.0.0.1:7331) so external tools can watch the widget live.

const { app, BrowserWindow, Menu, Tray, nativeImage, ipcMain } = require('electron');
const http = require('http');
const os = require('os');
const { execFile, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const pkg = require('./package.json');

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
  const sensorStats = {};    // per-sensor { min, max, sum, count } since start (for /diag)
  const eventCounts = {};    // event count by level since start (for /diag)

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

      const st = sensorStats[msg.sensor]
        || (sensorStats[msg.sensor] = { min: Infinity, max: -Infinity, sum: 0, count: 0 });
      if (typeof msg.value === 'number') {
        st.min = Math.min(st.min, msg.value);
        st.max = Math.max(st.max, msg.value);
        st.sum += msg.value;
        st.count += 1;
      }

      if (tray) tray.setToolTip(trayTooltip());
    } else if (msg.type === 'event') {
      const level = msg.level || 'info';
      eventCounts[level] = (eventCounts[level] || 0) + 1;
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

  // Frameless-window controls (header buttons via preload vitalsWin).
  ipcMain.on('win-minimize', () => { if (win) win.minimize(); });
  ipcMain.on('win-toggle-maximize', () => {
    if (!win) return;
    if (win.isMaximized()) win.unmaximize(); else win.maximize();
  });

  // ---------------------------------------------------------------------------
  // System stats (real CPU/memory from Node's os module)
  // Sampled every 2s; cpuPct comes from os.cpus() time deltas between samples,
  // so the first sample falls back to a loadavg-based estimate (0 on Windows,
  // where loadavg is always [0,0,0] — real values appear from the 2nd sample).
  // ---------------------------------------------------------------------------

  let latestSysStats = null;
  let prevCpuTimes = null;

  // Real disk/network telemetry via a single long-lived `typeperf` process
  // streaming Windows performance counters as CSV every 2s:
  //   column 1 = "\PhysicalDisk(_Total)\% Disk Time" (capped 0-100)
  //   columns 2..N = per-interface "\Network Interface(*)\Bytes Total/sec" (summed)
  // If typeperf fails (non-zero exit, spawn error — e.g. localized counter names),
  // both values go null and the spawn is retried after 30s.
  let latestDiskNet = { diskPct: null, netBytesPerSec: null };
  let typeperfChild = null;
  let typeperfQuitting = false;

  function parseTypeperfLine(line) {
    // CSV with simple quoted values: "ts","disk","net1","net2",...
    const cols = [];
    const re = /"([^"]*)"/g;
    let m;
    while ((m = re.exec(line)) !== null) cols.push(m[1]);
    if (cols.length < 2) return;
    const disk = Number(cols[1]);
    let net = 0;
    for (let i = 2; i < cols.length; i++) {
      const v = Number(cols[i]);
      if (Number.isNaN(v)) return;
      net += v;
    }
    if (Number.isNaN(disk)) return;
    latestDiskNet = {
      diskPct: Math.max(0, Math.min(100, Math.round(disk))),
      netBytesPerSec: Math.round(net)
    };
  }

  function startTypeperf() {
    let child;
    try {
      child = spawn('typeperf', [
        '\\PhysicalDisk(_Total)\\% Disk Time',
        '\\Network Interface(*)\\Bytes Total/sec',
        '-si', '2'
      ], { windowsHide: true });
    } catch {
      latestDiskNet = { diskPct: null, netBytesPerSec: null };
      setTimeout(startTypeperf, 30000);
      return;
    }
    typeperfChild = child;

    let buf = '';
    let sawHeader = false;
    child.stdout.on('data', (chunk) => {
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        if (!sawHeader) { sawHeader = true; continue; } // CSV header row
        parseTypeperfLine(line);
      }
    });

    child.on('error', () => { /* handled by 'close' below */ });
    child.on('close', () => {
      if (typeperfChild === child) typeperfChild = null;
      latestDiskNet = { diskPct: null, netBytesPerSec: null };
      // Retry later in case the counters/locale are transiently unavailable.
      if (!typeperfQuitting) setTimeout(startTypeperf, 30000);
    });
  }

  // Real NVIDIA GPU telemetry via nvidia-smi. On failure keep the last good
  // value; if nvidia-smi is missing entirely (ENOENT), stop retrying and
  // report gpu: null. Never throws — the sampler interval must not stall.
  let latestGpuStats = null;
  let nvidiaSmiMissing = false;

  function sampleGpuStats() {
    if (nvidiaSmiMissing) return;
    execFile('nvidia-smi', [
      '--query-gpu=name,temperature.gpu,utilization.gpu,fan.speed,memory.used,memory.total',
      '--format=csv,noheader,nounits'
    ], { timeout: 3000, windowsHide: true }, (err, stdout) => {
      if (err) {
        if (err.code === 'ENOENT') {
          nvidiaSmiMissing = true;
          latestGpuStats = null;
        }
        return;
      }
      const line = String(stdout).split('\n').map((l) => l.trim()).find(Boolean);
      if (!line) return;
      const [name, tempC, utilPct, fanPct, memUsedMb, memTotalMb] = line.split(',').map((s) => s.trim());
      const nums = [tempC, utilPct, fanPct, memUsedMb, memTotalMb].map(Number);
      if (!name || nums.some(Number.isNaN)) return;
      latestGpuStats = {
        name,
        tempC: Math.round(nums[0]),
        utilPct: Math.round(nums[1]),
        fanPct: Math.round(nums[2]),
        memUsedMb: Math.round(nums[3]),
        memTotalMb: Math.round(nums[4])
      };
    });
  }

  function sampleSysStats() {
    const cpus = os.cpus();
    let idle = 0;
    let total = 0;
    for (const cpu of cpus) {
      idle += cpu.times.idle;
      total += cpu.times.user + cpu.times.nice + cpu.times.sys + cpu.times.idle + cpu.times.irq;
    }

    let cpuPct;
    if (prevCpuTimes && total > prevCpuTimes.total) {
      cpuPct = (1 - (idle - prevCpuTimes.idle) / (total - prevCpuTimes.total)) * 100;
    } else {
      // First sample: loadavg estimate (fraction of 1-min load over core count).
      cpuPct = Math.min(100, (os.loadavg()[0] / Math.max(1, cpus.length)) * 100);
    }
    prevCpuTimes = { idle, total };

    const memTotalMb = os.totalmem() / 1048576;
    const memUsedMb = memTotalMb - os.freemem() / 1048576;

    latestSysStats = {
      cpuPct: Math.max(0, Math.min(100, Math.round(cpuPct))),
      memUsedMb: Math.round(memUsedMb),
      memTotalMb: Math.round(memTotalMb),
      memPct: Math.round((memUsedMb / memTotalMb) * 100),
      diskPct: latestDiskNet.diskPct,
      netBytesPerSec: latestDiskNet.netBytesPerSec,
      gpu: latestGpuStats
    };

    // Stream to SSE clients only — too noisy for the JSONL log.
    const gpu = latestSysStats.gpu;
    const line = `data: ${JSON.stringify({
      type: 'sys',
      cpuPct: latestSysStats.cpuPct,
      memPct: latestSysStats.memPct,
      diskPct: latestSysStats.diskPct,
      netKBs: latestSysStats.netBytesPerSec == null
        ? null
        : Math.round(latestSysStats.netBytesPerSec / 1024),
      gpuTempC: gpu ? gpu.tempC : null,
      gpuUtilPct: gpu ? gpu.utilPct : null,
      gpuFanPct: gpu ? gpu.fanPct : null,
      ts: Date.now()
    })}\n\n`;
    for (const res of sseClients) {
      try { res.write(line); } catch { /* client vanished; 'close' will clean up */ }
    }

    if (tray) tray.setToolTip(trayTooltip());
  }

  ipcMain.handle('sys-stats', () => latestSysStats || { cpuPct: 0, memUsedMb: 0, memTotalMb: 0, memPct: 0, diskPct: null, netBytesPerSec: null, gpu: null });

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
        '  GET /state   JSON snapshot: uptime, real sys CPU/mem, latest reading per sensor, last 20 events',
        '  GET /events  Server-Sent Events stream: replays last 20 events, then live ticks/events',
        '  GET /logs    today\'s full JSONL log (application/x-ndjson)',
        '  GET /logs.csv today\'s tick readings as CSV (attachment: widget-YYYYMMDD.csv)',
        '  GET /diag    diagnostic report: versions, uptime, per-sensor min/max/avg, event counts',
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
        sys: latestSysStats,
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

    if (req.method === 'GET' && url === '/logs.csv') {
      const file = currentLogFile();
      if (!fs.existsSync(file)) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('no log file for today yet — the widget has not emitted any readings\n');
        return;
      }
      const csvName = path.basename(file).replace(/\.jsonl$/, '.csv');
      const lines = ['ts_iso,sensor,value,status'];
      for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
        if (!line.trim()) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg.type !== 'tick') continue;
        lines.push([
          new Date(msg.ts).toISOString(),
          msg.sensor,
          msg.value,
          msg.status
        ].join(','));
      }
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${csvName}"`
      });
      res.end(lines.join('\r\n') + '\r\n');
      return;
    }

    if (req.method === 'GET' && url === '/diag') {
      const perSensor = {};
      for (const [name, cur] of Object.entries(sensors)) {
        const st = sensorStats[name];
        perSensor[name] = {
          value: cur.value,
          status: cur.status,
          min: st && st.count ? Math.round(st.min * 10) / 10 : null,
          max: st && st.count ? Math.round(st.max * 10) / 10 : null,
          avg: st && st.count ? Math.round((st.sum / st.count) * 10) / 10 : null,
          samples: st ? st.count : 0
        };
      }
      sendJson(res, {
        app: { name: pkg.name, version: pkg.version },
        versions: {
          electron: process.versions.electron,
          chrome: process.versions.chrome,
          node: process.versions.node
        },
        platform: process.platform,
        arch: process.arch,
        uptime_s: Math.round((Date.now() - startedAt) / 1000),
        sys: latestSysStats,
        sensors: perSensor,
        event_counts: eventCounts,
        log_file: currentLogFile()
      });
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
  // System tray — 16x16 PNG generated in-memory (no image files needed):
  // phosphor-green field with a dark thermometer and red "mercury".
  // ---------------------------------------------------------------------------

  let tray = null;

  function crc32(buf) {
    let table = crc32.table;
    if (!table) {
      table = crc32.table = new Uint32Array(256);
      for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        table[n] = c >>> 0;
      }
    }
    let crc = 0xffffffff;
    for (const b of buf) crc = table[(crc ^ b) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  }

  function pngChunk(type, data) {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  }

  function makeTrayIconPng() {
    const W = 16, H = 16;
    const raw = Buffer.alloc(H * (1 + W * 3));
    for (let y = 0; y < H; y++) {
      const row = y * (1 + W * 3);
      raw[row] = 0; // scanline filter: none
      for (let x = 0; x < W; x++) {
        const p = row + 1 + x * 3;
        // base: phosphor green with a darker 1px border
        let r = 0x2a, g = 0xd0, b = 0x2a;
        if (x === 0 || y === 0 || x === W - 1 || y === H - 1) { r = 0x0a; g = 0x40; b = 0x0a; }
        // thermometer: dark tube (x 6..9, y 2..12) + round bulb centered (7.5, 12.5)
        const dx = x - 7.5, dy = y - 12.5;
        const inTube = x >= 6 && x <= 9 && y >= 2 && y <= 12;
        const inBulb = dx * dx + dy * dy <= 6.25;
        if (inTube || inBulb) { r = 0x05; g = 0x25; b = 0x05; }
        // red "mercury": inner tube column + bulb core
        const inMercuryTube = (x === 7 || x === 8) && y >= 7 && y <= 12;
        const inMercuryBulb = dx * dx + dy * dy <= 2.25;
        if (inMercuryTube || inMercuryBulb) { r = 0xff; g = 0x33; b = 0x33; }
        raw[p] = r; raw[p + 1] = g; raw[p + 2] = b;
      }
    }
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(W, 0);
    ihdr.writeUInt32BE(H, 4);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 2; // color type: truecolor RGB
    // bytes 10..12 (compression/filter/interlace) stay 0
    return Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      pngChunk('IHDR', ihdr),
      pngChunk('IDAT', zlib.deflateSync(raw)),
      pngChunk('IEND', Buffer.alloc(0))
    ]);
  }

  // Tooltip: real GPU temp first when available, e.g. "GPU 41C | CPU 38% | MEM 43%".
  function trayTooltip() {
    const parts = [];
    if (latestSysStats) {
      const gpu = latestSysStats.gpu;
      if (gpu) parts.push(`GPU ${gpu.tempC}C`);
      parts.push(`CPU ${latestSysStats.cpuPct}%`, `MEM ${latestSysStats.memPct}%`);
    }
    return parts.length ? parts.join(' | ') : 'VITAL TEMPS — starting…';
  }

  function toggleWindow() {
    if (!win) { createWindow(); return; }
    if (win.isVisible()) {
      win.hide();
    } else {
      win.show();
      win.focus();
    }
  }

  function rebuildTrayMenu() {
    if (!tray) return;
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Show/Hide Widget', click: toggleWindow },
      {
        label: 'Always on Top',
        type: 'checkbox',
        checked: win ? win.isAlwaysOnTop() : true,
        click: (item) => { if (win) win.setAlwaysOnTop(item.checked); }
      },
      {
        label: 'Launch at Login',
        type: 'checkbox',
        checked: app.getLoginItemSettings().openAtLogin,
        click: (item) => app.setLoginItemSettings({ openAtLogin: item.checked })
      },
      { type: 'separator' },
      { label: 'Quit', click: () => app.quit() }
    ]));
  }

  function createTray() {
    tray = new Tray(nativeImage.createFromBuffer(makeTrayIconPng()));
    tray.setToolTip('VITAL TEMPS');
    tray.on('click', toggleWindow);
    rebuildTrayMenu();
  }

  // ---------------------------------------------------------------------------
  // Widget window
  // ---------------------------------------------------------------------------

  function createWindow() {
    win = new BrowserWindow({
      width: 520,
      height: 640,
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
    startTypeperf();
    sampleSysStats();
    setInterval(sampleSysStats, 2000);
    sampleGpuStats();
    setInterval(sampleGpuStats, 3000);
    createWindow();
    createTray();
  });

  app.on('will-quit', () => {
    typeperfQuitting = true;
    if (typeperfChild) {
      try { typeperfChild.kill(); } catch { /* already gone */ }
      typeperfChild = null;
    }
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
