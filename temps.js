/* temps.js — simulated vital temperature monitor for the retro widget.
   Fills #temp-grid with sensor cards (per shared contract) and random-walks
   each reading every 2 seconds, updating value, status classes, bar width,
   a pixelated sparkline of the last 30 readings, and a MIN/MAX/AVG stats
   line. Also owns the °C/°F units toggle in the header: internal values stay
   in °C everywhere (logger, bridge, thresholds, stats); only the displayed
   numbers are converted. */

/* Units module is defined immediately (not on DOMContentLoaded) so every
   other script — fans.js, alerts.js, clock.js — can rely on
   window.VitalsUnits no matter when their handlers run. */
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

  var sensors = [
    { name: 'CPU', base: 55, warn: 70, crit: 85 },
    { name: 'GPU', base: 62, warn: 70, crit: 85 },
    { name: 'NVMe SSD', base: 45, warn: 60, crit: 75 },
    { name: 'AMBIENT', base: 28, warn: 35, crit: 45 }
  ];

  // Build a card per sensor, exactly matching the shared contract structure.
  sensors.forEach(function (s) {
    s.temp = s.base;
    s.history = [];
    for (var i = 0; i < HISTORY_LEN; i++) s.history.push(s.base);

    // Rolling stats, stored in °C and converted only for display.
    s.min = s.base;
    s.max = s.base;
    s.sum = 0;
    s.count = 0;

    var card = document.createElement('div');
    card.className = 'sensor-card';

    var nameEl = document.createElement('div');
    nameEl.className = 'sensor-name';
    nameEl.textContent = s.name;

    var valueEl = document.createElement('div');
    valueEl.className = 'sensor-value status-ok';

    var bar = document.createElement('div');
    bar.className = 'sensor-bar';
    var fill = document.createElement('div');
    fill.className = 'sensor-bar-fill status-ok';
    fill.style.width = Math.round(s.temp) + '%';
    bar.appendChild(fill);

    var spark = document.createElement('canvas');
    spark.className = 'sparkline';
    spark.width = 120;
    spark.height = 24;

    var statsEl = document.createElement('div');
    statsEl.className = 'sensor-stats';

    card.appendChild(nameEl);
    card.appendChild(valueEl);
    card.appendChild(bar);
    card.appendChild(spark);
    card.appendChild(statsEl);
    grid.appendChild(card);

    s.valueEl = valueEl;
    s.fillEl = fill;
    s.statsEl = statsEl;
    s.ctx = spark.getContext('2d');
    s.sparkCanvas = spark;
  });

  function statusFor(s, temp) {
    if (temp >= s.crit) return 'status-crit';
    if (temp >= s.warn) return 'status-warn';
    return 'status-ok';
  }

  function setStatus(el, status) {
    el.classList.remove('status-ok', 'status-warn', 'status-crit');
    el.classList.add(status);
  }

  // Render everything unit-dependent for one sensor: current value + stats.
  function renderDisplayed(s) {
    var U = window.VitalsUnits;
    s.valueEl.textContent = U.convert(s.temp) + U.label();
    var avg = s.count > 0 ? s.sum / s.count : s.temp;
    s.statsEl.textContent =
      'MIN ' + U.convert(s.min) + '  MAX ' + U.convert(s.max) +
      '  AVG ' + U.convert(avg) + ' ' + U.label();
  }

  function drawSparkline(s) {
    var ctx = s.ctx;
    var w = s.sparkCanvas.width;
    var h = s.sparkCanvas.height;
    var hist = s.history;

    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = '#050805';
    ctx.fillRect(0, 0, w, h);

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

  function tick() {
    sensors.forEach(function (s) {
      // Random walk ±1.5°C around base, clamped to ±8°C of base and [0, 100].
      s.temp += (Math.random() * 3 - 1.5);
      s.temp = Math.max(s.base - 8, Math.min(s.base + 8, s.temp));
      s.temp = Math.max(0, Math.min(MAX_TEMP, s.temp));

      s.history.push(s.temp);
      if (s.history.length > HISTORY_LEN) s.history.shift();

      // Update rolling stats in °C.
      if (s.temp < s.min) s.min = s.temp;
      if (s.temp > s.max) s.max = s.temp;
      s.sum += s.temp;
      s.count += 1;

      var shown = Math.round(s.temp); // °C — internal/logging value
      var status = statusFor(s, s.temp);

      renderDisplayed(s);
      setStatus(s.valueEl, status);

      s.fillEl.style.width = shown + '%';
      setStatus(s.fillEl, status);

      drawSparkline(s);

      // Report every tick to the vitals logger (no-op if logger.js absent).
      window.VitalsLogger && window.VitalsLogger.record({
        sensor: s.name,
        value: shown,
        status: status.replace('status-', ''),
        ts: Date.now()
      });
    });
  }

  // Header °C/°F toggle: flip the unit, relabel the button, and re-render
  // every displayed value immediately (stats recompute from stored °C).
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
    sensors.forEach(renderDisplayed);
  });

  tick(); // paint initial state immediately
  setInterval(tick, TICK_MS);
});
