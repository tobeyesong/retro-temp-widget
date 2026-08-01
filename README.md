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

## Files

- `index.html` — page structure (clock panel + temp grid)
- `styles.css` — full retro CRT theme
- `clock.js` — canvas pixel clock (5×7 bitmap font)
- `temps.js` — sensor simulation, gauges, sparklines
- `main.js` — Electron main process (frameless widget window)
