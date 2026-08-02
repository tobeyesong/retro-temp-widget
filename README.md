# Vital Temps — Retro Temperature Widget

A retro CRT-styled temperature monitoring widget with a pixelated clock, built as a
dependency-free static site (plain HTML/CSS/JS).

## Features

- **Simulated vital temps** — CPU, GPU, NVMe SSD and ambient sensors with random-walk
  readings, warn/crit thresholds, LED-style bars and per-sensor sparkline history.
- **Pixelated clock** — HH:MM:SS rendered on canvas with a hand-coded 5×7 bitmap font,
  blinking colon, phosphor-green glow, plus the current date.
- **Retro CRT styling** — scanlines, vignette, chunky beveled panels, Press Start 2P /
  VT323 fonts, status colors (green ok / amber warn / flashing red crit).
- **System log with causal annotations** — threshold crossings and recoveries with
  honest `possible cause:` inference (heat soak, correlated load spike, rising ambient).
- **°C/°F toggle** — header button, persisted; display-only conversion.
- **Per-sensor stats** — rolling MIN / MAX / AVG on every sensor card.
- **Fan control (simulated)** — CPU/GPU/case fans with AUTO curve, MANUAL slider and a
  30-second AUTO BOOST, TG Pro style.
- **Configurable alerts** — per-sensor WARN/CRIT thresholds (persisted), retro two-tone
  beep, desktop notifications, mute toggle.
- **Desktop extras (Electron)** — system tray with live temps, launch-at-login and
  always-on-top toggles, CSV log export and diagnostics endpoints.
- **System load panel** — real CPU % and memory usage (from the OS when running under
  Electron; simulated in a plain browser), LED bars, sustained high-load warnings.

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
{ "type": "tick", "sensor": "CPU", "value": 61.2, "status": "ok", "ts": 1730000000000 }

// event — derived log line; "cause" is an optional causal annotation
// explaining what likely triggered it (e.g. the preceding reading or event)
{ "type": "event", "ts": 1730000000000, "level": "warn",
  "text": "CPU crossed warn threshold",
  "cause": "possible cause: CPU rose 12.4°C within 30s" }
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
- `temps.js` — sensor simulation, gauges, sparklines
- `main.js` — Electron main process (frameless widget window + monitor server)
- `preload.js` — contextBridge exposing `window.vitalsBridge.send()` to the renderer
