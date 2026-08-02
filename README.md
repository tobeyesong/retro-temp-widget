# Vital Temps — Retro GPU Monitor Widget

A retro CRT-styled GPU monitoring widget with a pixelated clock, built as a
dependency-free static site (plain HTML/CSS/JS).

**Real data only** — nothing in this widget is simulated. Every number shown
comes from the machine it runs on, or the feature says so honestly instead of
making numbers up.

## Features

- **Real GPU vitals (NVIDIA only)** — temperature, utilization, fan speed and
  VRAM usage read from `nvidia-smi` by the Electron main process, with
  warn/crit status (70/85 °C), LED-style bar and a sparkline of the last 30
  real samples. Requires the desktop app on a machine with an NVIDIA GPU.
- **Honest fallback** — in a plain browser (or without an NVIDIA GPU) the
  sensor card shows "no real sensor data" instead of simulating readings.
- **Removed, not faked** — CPU temperature, SSD temperature, ambient
  temperature and fan control were dropped: they can't be read on this
  machine without admin-level drivers, and this widget shows no fake numbers.
- **Pixelated clock** — HH:MM:SS rendered on canvas with a hand-coded 5×7 bitmap font,
  blinking colon, phosphor-green glow, plus the current date.
- **Retro CRT styling** — scanlines, vignette, chunky beveled panels, Press Start 2P /
  VT323 fonts, status colors (green ok / amber warn / flashing red crit).
- **System log with causal annotations** — threshold crossings and recoveries with
  honest `possible cause:` inference (heat soak, correlated load spike, rising ambient).
- **°C/°F toggle** — header button, persisted; display-only conversion.
- **Rolling stats** — MIN / MAX / AVG over the real GPU readings.
- **Configurable alerts** — editable GPU WARN/CRIT thresholds (persisted), retro
  two-tone beep, desktop notifications, mute toggle.
- **Desktop extras (Electron)** — system tray with live temps, launch-at-login and
  always-on-top toggles, CSV log export and diagnostics endpoints.
- **System load panel** — real CPU % and memory usage from the OS when running
  under Electron.

## Run it

Just open `index.html` in a browser — no build step, no dependencies.

Or serve it locally:

```sh
python -m http.server 8000
# then visit http://localhost:8000
```

## Desktop widget (Windows)

The app can also run as a frameless, always-on-top desktop widget via Electron.

Run it in development:

```sh
npm install
npm start
```

Build the portable Windows executable:

```sh
npm run dist
```

This produces a portable exe in `dist/` (`VitalTemps-Widget-1.0.0.exe`) — that file
**is** the downloadable widget. Double-click to run it; no installation needed.

Widget controls:

- **Drag** anywhere on the widget to move it (it stays on top of other windows).
- **Right-click** → Close, or press **Esc** to close the window.
- **Ctrl+Q** quits the app.

## Real-time monitoring (LLM/agent connection)

While the Electron app is running, the main process exposes a local, read-only
monitoring server on `http://127.0.0.1:7331` (loopback only, no dependencies).
It only runs while the widget app is running — quitting the widget shuts it down.

Endpoints:

- `GET /` — plain-text index of the endpoints (start here)
- `GET /health` — liveness check, returns `{"ok": true}`
- `GET /state` — JSON snapshot: uptime, latest reading per sensor, last 20 events
- `GET /events` — Server-Sent Events stream: replays the last 20 events on
  connect, then pushes every new tick/event live
- `GET /logs` — today's full JSONL log (`application/x-ndjson`), 404 if the
  widget hasn't emitted anything yet today
- `GET /logs.csv` — today's tick readings as CSV (`ts_iso,sensor,value,status`),
  served as a `text/csv` attachment named `widget-<YYYYMMDD>.csv`; 404 if no log yet
- `GET /diag` — TG Pro-style diagnostic report: app/Electron/Chrome/Node versions,
  platform/arch, uptime, per-sensor current value/status plus min/max/avg since
  start, total event counts by level, and the active log file path

Examples:

```sh
# liveness
curl http://127.0.0.1:7331/health

# one-shot snapshot of sensors + recent events
curl http://127.0.0.1:7331/state

# watch the widget live (Ctrl+C to stop)
curl -N http://127.0.0.1:7331/events

# pull today's full log
curl http://127.0.0.1:7331/logs

# download today's readings as CSV
curl -OJ http://127.0.0.1:7331/logs.csv

# diagnostic report (versions, per-sensor min/max/avg, event counts)
curl http://127.0.0.1:7331/diag
```

### Message schema

Every sensor reading and derived log event is a single JSON object:

```jsonc
// tick — one per sensor reading
{ "type": "tick", "sensor": "GPU", "value": 61, "status": "ok", "ts": 1730000000000 }

// event — derived log line; "cause" is an optional causal annotation
// explaining what likely triggered it (e.g. the preceding reading or event)
{ "type": "event", "ts": 1730000000000, "level": "warn",
  "text": "GPU crossed warn threshold",
  "cause": "possible cause: GPU rose 12.4°C within 30s" }
```

`status` is one of `ok` / `warn` / `crit`; `level` follows the same severity idea.
`ts` is milliseconds since the Unix epoch.

### Log files

Every tick and event is also appended as JSONL (one JSON object per line) to
`logs/widget-<YYYYMMDD>.jsonl`:

- **Development** (`npm start`): `logs/` inside the project directory
- **Packaged build**: `logs/` under Electron's `userData` directory
  (e.g. `%APPDATA%/retro-temp-widget/logs`)

## Files

- `index.html` — page structure (clock panel + temp grid)
- `styles.css` — full retro CRT theme
- `clock.js` — canvas pixel clock (5×7 bitmap font)
- `temps.js` — real GPU vitals card (temp, util, fan, VRAM), gauge, sparkline
- `alerts.js` — GPU WARN/CRIT thresholds, beep + notifications
- `sysmon.js` — real CPU/memory load panel
- `logger.js` — in-memory vitals log with causal annotations
- `main.js` — Electron main process (frameless widget window + monitor server)
- `preload.js` — contextBridge exposing `window.vitalsBridge.send()` to the renderer
