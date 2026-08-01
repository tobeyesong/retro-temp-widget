/* temps.js — simulated vital temperature monitor for the retro widget.
   Fills #temp-grid with sensor cards (per shared contract) and random-walks
   each reading every 2 seconds, updating value, status classes, bar width,
   and a pixelated sparkline of the last 30 readings. */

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

    var card = document.createElement('div');
    card.className = 'sensor-card';

    var nameEl = document.createElement('div');
    nameEl.className = 'sensor-name';
    nameEl.textContent = s.name;

    var valueEl = document.createElement('div');
    valueEl.className = 'sensor-value status-ok';
    valueEl.textContent = Math.round(s.temp) + '°C';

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

    card.appendChild(nameEl);
    card.appendChild(valueEl);
    card.appendChild(bar);
    card.appendChild(spark);
    grid.appendChild(card);

    s.valueEl = valueEl;
    s.fillEl = fill;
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

      var shown = Math.round(s.temp);
      var status = statusFor(s, s.temp);

      s.valueEl.textContent = shown + '°C';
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

  tick(); // paint initial state immediately
  setInterval(tick, TICK_MS);
});
