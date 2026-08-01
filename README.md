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

## Files

- `index.html` — page structure (clock panel + temp grid)
- `styles.css` — full retro CRT theme
- `clock.js` — canvas pixel clock (5×7 bitmap font)
- `temps.js` — sensor simulation, gauges, sparklines
