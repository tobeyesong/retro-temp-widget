/* temps.js — REAL GPU temperature monitor for the retro widget.
   Fills #temp-grid with a single GPU card fed exclusively by real readings
   from the Electron main process (nvidia-smi) via
   window.vitalsBridge.getSysStats(), polled every 2 seconds. The card shows
   the GPU name, current temperature, status classes (ok/warn/crit at
   70/85°C), an LED-style bar (temp as % of 100), a pixelated sparkline of
   the last 30 real samples, a MIN/MAX/AVG stats line, and a sub-line with
   real utilization / fan speed / VRAM usage.

   No simulation anywhere: in a plain browser (no bridge) or when the
   payload has no GPU, the card honestly reports that no real sensor data is
   available and nothing is logged or fabricated.

   Also owns the °C/°F units toggle in the header: internal values stay in
   °C everywhere (logger, bridge, thresholds, stats); only the displayed
   numbers are converted. */

/* Units module is defined immediately (not on DOMContentLoaded) so every
   other script — alerts.js, clock.js — can rely on window.VitalsUnits no
   matter when their handlers run. */
(function () {
  var STORAGE_KEY = 'vitals-units';
  var unit = 'C';
  try {
    unit = localStorage.getItem(STORAGE_KEY) === 'F' ? 'F' : 'C';
  } catch (e) { /* storage unavailable — fall back to °C */ }

  window.VitalsUnits = {
    get: function () { return unit; },
    // Convert a °C reading to the current display unit (integer).
    convert: function (c) {
      return unit === 'F' ? Math.round(c * 9 / 5 + 32) : Math.round(c);
    },
    label: function () { return unit === 'F' ? '°F' : '°C'; },
    set: function (next) {
      next = next === 'F' ? 'F' : 'C';
      if (next === unit) return;
      unit = next;
      try { localStorage.setItem(STORAGE_KEY, unit); } catch (e) { /* ignore */ }
      // Let any interested module re-render its displayed temperatures.
      window.dispatchEvent(new CustomEvent('vitals-units-change', {
        detail: { unit: unit }
      }));
    }
  };
})();

document.addEventListener('DOMContentLoaded', function () {
  var grid = document.getElementById('temp-grid');
  if (!grid) return; // no-op if the temperature panel is absent

  var HISTORY_LEN = 30;
  var TICK_MS = 2000;
  var MAX_TEMP = 100; // bar width = temp as % of 100
  var WARN_C = 70;
  var CRIT_C = 85;

  var NO_DATA_MSG =
    'NO REAL SENSOR DATA — run the desktop app (nvidia-smi required)';

  // Real readings only; starts empty until the first successful poll.
  var state = {
    online: false,  // true once at least one real reading arrived
    name: null,     // GPU model name from nvidia-smi
    temp: null,     // °C
    history: [],    // last HISTORY_LEN real temps (°C)
    min: null,
    max: null,
    sum: 0,
    count: 0,
    gpu: null       // latest full gpu payload { utilPct, fanPct, ... }
  };

  /* ---------- card DOM ---------- */

  var card = document.createElement('div');
  card.className = 'sensor-card';

  var nameEl = document.createElement('div');
  nameEl.className = 'sensor-name';
  nameEl.textContent = 'GPU';

  var valueEl = document.createElement('div');
  valueEl.className = 'sensor-value status-ok';
  valueEl.textContent = '--';

  var bar = document.createElement('div');
  bar.className = 'sensor-bar';
  var fill = document.createElement('div');
  fill.className = 'sensor-bar-fill status-ok';
  fill.style.width = '0%';
  bar.appendChild(fill);

  var spark = document.createElement('canvas');
  spark.className = 'sparkline';
  spark.width = 120;
  spark.height = 24;
  var ctx = spark.getContext('2d');

  var statsEl = document.createElement('div');
  statsEl.className = 'sensor-stats';

  var subEl = document.createElement('div');
  subEl.className = 'sensor-stats'; // reuse the stats line styling
  subEl.textContent = NO_DATA_MSG;

  card.appendChild(nameEl);
  card.appendChild(valueEl);
  card.appendChild(bar);
  card.appendChild(spark);
  card.appendChild(statsEl);
  card.appendChild(subEl);
  grid.appendChild(card);

  /* ---------- rendering ---------- */

  function setStatus(el, status) {
    el.classList.remove('status-ok', 'status-warn', 'status-crit');
    el.classList.add(status);
  }

  function statusFor(temp) {
    if (temp >= CRIT_C) return 'status-crit';
    if (temp >= WARN_C) return 'status-warn';
    return 'status-ok';
  }

  // Render everything unit-dependent: current value + stats line.
  function renderDisplayed() {
    if (!state.online) return;
    var U = window.VitalsUnits;
    valueEl.textContent = U.convert(state.temp) + U.label();
    var avg = state.sum / state.count;
    statsEl.textContent =
      'MIN ' + U.convert(state.min) + '  MAX ' + U.convert(state.max) +
      '  AVG ' + U.convert(avg) + ' ' + U.label();
  }

  function renderSub() {
    if (!state.online || !state.gpu) {
      subEl.textContent = NO_DATA_MSG;
      return;
    }
    var g = state.gpu;
    var util = typeof g.utilPct === 'number' ? Math.round(g.utilPct) + '%' : '--';
    var fan = typeof g.fanPct === 'number' ? Math.round(g.fanPct) + '%' : '--';
    var vram = (typeof g.memUsedMb === 'number' && typeof g.memTotalMb === 'number')
      ? (g.memUsedMb / 1024).toFixed(1) + '/' + (g.memTotalMb / 1024).toFixed(1) + ' GB'
      : '--';
    subEl.textContent = 'UTIL ' + util + ' | FAN ' + fan + ' | VRAM ' + vram;
  }

  function renderOffline() {
    valueEl.textContent = '--';
    setStatus(valueEl, 'status-ok');
    fill.style.width = '0%';
    setStatus(fill, 'status-ok');
    statsEl.textContent = '';
    renderSub();
    drawSparkline();
  }

  function drawSparkline() {
    var w = spark.width;
    var h = spark.height;

    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = '#050805';
    ctx.fillRect(0, 0, w, h);

    var hist = state.history;
    if (!hist.length) return; // nothing real to draw yet

    var min = Math.min.apply(null, hist);
    var max = Math.max.apply(null, hist);
    if (max - min < 2) { min -= 1; max += 1; } // avoid flat-line divide-by-zero

    var step = w / (HISTORY_LEN - 1);
    ctx.strokeStyle = '#33ff33';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (var i = 0; i < hist.length; i++) {
      // Snap to integer pixels for a crisp, unsmoothed retro line.
      var x = Math.round(i * step);
      var y = Math.round(h - 2 - ((hist[i] - min) / (max - min)) * (h - 4));
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  /* ---------- real data intake ---------- */

  function hasBridge() {
    return window.vitalsBridge &&
      typeof window.vitalsBridge.getSysStats === 'function';
  }

  // A gpu payload is usable only with a real numeric temperature.
  function validGpu(g) {
    return g && typeof g.tempC === 'number' && isFinite(g.tempC);
  }

  function ingest(gpu) {
    state.online = true;
    state.gpu = gpu;
    state.temp = gpu.tempC;
    if (typeof gpu.name === 'string' && gpu.name) {
      state.name = gpu.name;
      nameEl.textContent = 'GPU — ' + gpu.name;
    }

    state.history.push(state.temp);
    if (state.history.length > HISTORY_LEN) state.history.shift();

    if (state.min === null || state.temp < state.min) state.min = state.temp;
    if (state.max === null || state.temp > state.max) state.max = state.temp;
    state.sum += state.temp;
    state.count += 1;

    var shown = Math.round(state.temp); // °C — internal/logging value
    var status = statusFor(state.temp);

    renderDisplayed();
    setStatus(valueEl, status);

    fill.style.width = Math.max(0, Math.min(MAX_TEMP, shown)) + '%';
    setStatus(fill, status);

    renderSub();
    drawSparkline();

    // Report every real reading to the vitals logger (no-op if absent).
    window.VitalsLogger && window.VitalsLogger.record({
      sensor: 'GPU',
      value: shown,
      status: status.replace('status-', ''),
      ts: Date.now()
    });
  }

  function tick() {
    if (!hasBridge()) {
      renderOffline(); // plain browser: honest empty card, no fabricated data
      return;
    }
    var p;
    try {
      p = window.vitalsBridge.getSysStats();
    } catch (e) {
      p = null; // a throwing getter is treated like a rejection
    }
    if (!p || typeof p.then !== 'function') {
      renderOffline();
      return;
    }
    p.then(function (stats) {
      if (stats && validGpu(stats.gpu)) {
        ingest(stats.gpu);
      } else {
        // GPU unreadable (non-NVIDIA / nvidia-smi failed): stay honest.
        state.online = false;
        state.gpu = null;
        renderOffline();
      }
    }, function () {
      state.online = false;
      state.gpu = null;
      renderOffline();
    });
  }

  /* ---------- units toggle ---------- */

  // Header °C/°F toggle: flip the unit, relabel the button, and re-render
  // the displayed value immediately (stats recompute from stored °C).
  var toggle = document.getElementById('units-toggle');
  if (toggle) {
    toggle.textContent = window.VitalsUnits.label();
    toggle.addEventListener('click', function () {
      var U = window.VitalsUnits;
      U.set(U.get() === 'C' ? 'F' : 'C');
    });
  }

  // Re-render on any unit change (toggle click or another module calling set).
  window.addEventListener('vitals-units-change', function () {
    if (toggle) toggle.textContent = window.VitalsUnits.label();
    renderDisplayed();
  });

  renderOffline(); // honest initial state until the first real reading
  tick();
  setInterval(tick, TICK_MS);
});
