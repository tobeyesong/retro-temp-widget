/* alerts.js — ALERTS panel: custom per-sensor WARN/CRIT thresholds,
 * retro WebAudio beep + browser Notification + bridge events (TG Pro style).
 * Self-contained: injects its own panel + scoped CSS into #extras.
 * Load order: after logger.js and fans.js, before temps.js (wraps the logger).
 */
(function () {
  'use strict';

  var THRESH_KEY = 'vitals-alert-thresholds';
  var MUTE_KEY = 'vitals-alerts-muted';
  var BEEP_COOLDOWN_MS = 10000;

  var DEFAULTS = {
    'CPU': { warn: 70, crit: 85 },
    'GPU': { warn: 70, crit: 85 },
    'NVMe SSD': { warn: 60, crit: 75 },
    'AMBIENT': { warn: 35, crit: 45 }
  };

  function loadThresholds() {
    try {
      var raw = localStorage.getItem(THRESH_KEY);
      if (!raw) return cloneDefaults();
      var saved = JSON.parse(raw);
      var out = cloneDefaults();
      Object.keys(DEFAULTS).forEach(function (name) {
        var s = saved && saved[name];
        if (s) {
          if (isFiniteNum(s.warn)) out[name].warn = Number(s.warn);
          if (isFiniteNum(s.crit)) out[name].crit = Number(s.crit);
        }
      });
      return out;
    } catch (e) {
      return cloneDefaults();
    }
  }

  function cloneDefaults() {
    var out = {};
    Object.keys(DEFAULTS).forEach(function (name) {
      out[name] = { warn: DEFAULTS[name].warn, crit: DEFAULTS[name].crit };
    });
    return out;
  }

  function isFiniteNum(v) {
    return typeof v === 'number' && isFinite(v);
  }

  function saveThresholds(t) {
    try {
      localStorage.setItem(THRESH_KEY, JSON.stringify(t));
    } catch (e) { /* storage unavailable */ }
  }

  function loadMuted() {
    try {
      return localStorage.getItem(MUTE_KEY) === '1';
    } catch (e) {
      return false;
    }
  }

  function saveMuted(m) {
    try {
      localStorage.setItem(MUTE_KEY, m ? '1' : '0');
    } catch (e) { /* storage unavailable */ }
  }

  var thresholds = loadThresholds();
  var muted = loadMuted();
  var lastBeepAt = {};   // per-sensor beep rate limiting
  var prevBand = {};     // per-sensor band: 'ok' | 'warn' | 'crit'
  var audioCtx = null;

  /* ---------- audio ---------- */

  function getAudioCtx() {
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      if (!audioCtx) audioCtx = new AC();
      if (audioCtx.state === 'suspended') {
        audioCtx.resume().catch(function () {});
      }
      return audioCtx;
    } catch (e) {
      return null;
    }
  }

  function playBeep() {
    var ctx = getAudioCtx();
    if (!ctx) return;
    try {
      var now = ctx.currentTime;
      // short two-tone square-wave alarm: 880Hz then 660Hz
      [[880, 0, 0.15], [660, 0.18, 0.15]].forEach(function (tone) {
        var osc = ctx.createOscillator();
        var gain = ctx.createGain();
        osc.type = 'square';
        osc.frequency.value = tone[0];
        gain.gain.setValueAtTime(0.08, now + tone[1]);
        gain.gain.exponentialRampToValueAtTime(0.001, now + tone[1] + tone[2]);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + tone[1]);
        osc.stop(now + tone[1] + tone[2]);
      });
    } catch (e) { /* audio unavailable */ }
  }

  /* ---------- notifications ---------- */

  function sendNotification(title) {
    try {
      if (typeof Notification === 'undefined') return;
      if (Notification.permission === 'granted') {
        new Notification(title);
      } else if (Notification.permission === 'default') {
        // lazy permission request on first alert; fall back silently if denied
        Notification.requestPermission().then(function (p) {
          if (p === 'granted') new Notification(title);
        }).catch(function () {});
      }
    } catch (e) { /* notifications unavailable */ }
  }

  /* ---------- bridge ---------- */

  function sendBridgeEvent(level, text) {
    try {
      if (window.vitalsBridge && typeof window.vitalsBridge.send === 'function') {
        window.vitalsBridge.send({ type: 'event', ts: Date.now(), level: level, text: text });
      }
    } catch (e) { /* bridge unavailable */ }
  }

  /* ---------- alert logic ---------- */

  function bandFor(sensor, value) {
    var t = thresholds[sensor] || DEFAULTS[sensor];
    if (!t) return 'ok';
    if (value >= t.crit) return 'crit';
    if (value >= t.warn) return 'warn';
    return 'ok';
  }

  function handleTick(rec) {
    if (!rec || typeof rec.sensor !== 'string' || !isFiniteNum(rec.value)) return;
    var sensor = rec.sensor;
    if (!DEFAULTS[sensor]) return; // unknown sensor, ignore
    var band = bandFor(sensor, rec.value);
    var prev = prevBand[sensor] || 'ok';
    prevBand[sensor] = band;

    // only act on upward crossings
    var crossed = (prev === 'ok' && band !== 'ok') || (prev === 'warn' && band === 'crit');
    if (!crossed) return;

    var t = thresholds[sensor];
    var v = Math.round(rec.value);

    if (band === 'crit') {
      var now = Date.now();
      if (!muted && (!lastBeepAt[sensor] || now - lastBeepAt[sensor] >= BEEP_COOLDOWN_MS)) {
        lastBeepAt[sensor] = now;
        playBeep();
      }
      sendNotification('VITAL TEMPS ALERT: ' + sensor + ' ' + v + '°C >= crit ' + t.crit + '°C');
      sendBridgeEvent('crit', 'ALERT: ' + sensor + ' ' + v + '°C exceeded custom crit threshold ' + t.crit + '°C');
    } else {
      sendBridgeEvent('warn', 'ALERT: ' + sensor + ' ' + v + '°C exceeded custom warn threshold ' + t.warn + '°C');
    }
  }

  /* ---------- CSS ---------- */

  var CSS = [
    '.alerts-panel .alerts-table { width: 100%; border-collapse: collapse; font-family: "VT323", monospace; font-size: 18px; color: #33ff33; }',
    '.alerts-panel .alerts-table th { font-family: "Press Start 2P", monospace; font-size: 8px; color: #ffb000; text-align: left; padding: 4px 6px; border-bottom: 1px solid #1a3a1a; }',
    '.alerts-panel .alerts-table td { padding: 4px 6px; border-bottom: 1px solid #102410; }',
    '.alerts-panel .alerts-name { letter-spacing: 1px; }',
    '.alerts-panel input.alerts-thr { width: 60px; background: #050805; border: 1px solid #33ff33; color: #33ff33; font-family: "VT323", monospace; font-size: 18px; padding: 2px 4px; outline: none; }',
    '.alerts-panel input.alerts-thr:focus { border-color: #ffb000; box-shadow: 0 0 6px rgba(255,176,0,.5); }',
    '.alerts-panel .alerts-unit { color: #2a9a2a; margin-left: 2px; }',
    '.alerts-panel .alerts-row[data-band="warn"] .alerts-name { color: #ffb000; }',
    '.alerts-panel .alerts-row[data-band="crit"] .alerts-name { color: #ff3333; animation: alerts-blink 0.8s steps(2) infinite; }',
    '.alerts-panel .alerts-controls { display: flex; gap: 8px; margin-top: 10px; }',
    '.alerts-panel .alerts-btn { background: #050805; border: 2px solid #33ff33; color: #33ff33; font-family: "Press Start 2P", monospace; font-size: 8px; padding: 6px 10px; cursor: pointer; box-shadow: inset 0 0 0 1px #0a0e0a, 2px 2px 0 #021202; }',
    '.alerts-panel .alerts-btn:hover { background: #0c1f0c; }',
    '.alerts-panel .alerts-btn:active { transform: translate(1px,1px); box-shadow: inset 0 0 0 1px #0a0e0a; }',
    '.alerts-panel .alerts-btn.alerts-muted { border-color: #ff3333; color: #ff3333; }',
    '@keyframes alerts-blink { 50% { opacity: 0.25; } }'
  ].join('\n');

  /* ---------- UI ---------- */

  function buildPanel() {
    var extras = document.getElementById('extras');
    if (!extras) return;

    var style = document.createElement('style');
    style.textContent = CSS;
    document.head.appendChild(style);

    var section = document.createElement('section');
    section.className = 'panel alerts-panel';

    var label = document.createElement('div');
    label.className = 'panel-label';
    label.textContent = 'ALERTS';
    section.appendChild(label);

    var table = document.createElement('table');
    table.className = 'alerts-table';
    table.innerHTML = '<thead><tr><th>SENSOR</th><th>WARN</th><th>CRIT</th></tr></thead>';
    var tbody = document.createElement('tbody');

    Object.keys(DEFAULTS).forEach(function (sensor) {
      var tr = document.createElement('tr');
      tr.className = 'alerts-row';
      tr.dataset.sensor = sensor;
      tr.dataset.band = 'ok';

      var tdName = document.createElement('td');
      tdName.className = 'alerts-name';
      tdName.textContent = sensor.toUpperCase();
      tr.appendChild(tdName);

      ['warn', 'crit'].forEach(function (kind) {
        var td = document.createElement('td');
        var input = document.createElement('input');
        input.className = 'alerts-thr';
        input.type = 'number';
        input.min = '-50';
        input.max = '150';
        input.step = '1';
        input.value = thresholds[sensor][kind];
        input.title = sensor + ' ' + kind.toUpperCase() + ' threshold (°C)';
        input.addEventListener('change', function () {
          var n = parseInt(input.value, 10);
          if (!isNaN(n) && isFinite(n)) {
            thresholds[sensor][kind] = n;
            input.value = n;
            saveThresholds(thresholds);
            // re-evaluate band so next crossing re-arms correctly
            prevBand[sensor] = 'ok';
          } else {
            input.value = thresholds[sensor][kind];
          }
        });
        td.appendChild(input);
        var unit = document.createElement('span');
        unit.className = 'alerts-unit';
        unit.textContent = '°C';
        td.appendChild(unit);
        tr.appendChild(td);
      });

      tbody.appendChild(tr);
    });

    table.appendChild(tbody);
    section.appendChild(table);

    var controls = document.createElement('div');
    controls.className = 'alerts-controls';

    var muteBtn = document.createElement('button');
    muteBtn.type = 'button';
    muteBtn.className = 'alerts-btn';
    function renderMute() {
      muteBtn.textContent = muted ? 'UNMUTE' : 'MUTE';
      muteBtn.classList.toggle('alerts-muted', muted);
    }
    muteBtn.addEventListener('click', function () {
      muted = !muted;
      saveMuted(muted);
      renderMute();
    });
    renderMute();
    controls.appendChild(muteBtn);

    var testBtn = document.createElement('button');
    testBtn.type = 'button';
    testBtn.className = 'alerts-btn';
    testBtn.textContent = 'TEST ALARM';
    testBtn.addEventListener('click', function () {
      playBeep();
    });
    controls.appendChild(testBtn);

    section.appendChild(controls);
    extras.appendChild(section);
  }

  /* ---------- logger wrap ---------- */

  function wrapLogger() {
    if (!window.VitalsLogger || typeof window.VitalsLogger.record !== 'function') {
      // logger.js must load first; retry shortly in case of ordering surprises
      setTimeout(wrapLogger, 50);
      return;
    }
    var original = window.VitalsLogger.record.bind(window.VitalsLogger);
    window.VitalsLogger.record = function (rec) {
      original(rec);
      handleTick(rec);
      // reflect current band in the table row highlight
      try {
        var row = document.querySelector('.alerts-panel .alerts-row[data-sensor="' + rec.sensor + '"]');
        if (row) row.dataset.band = bandFor(rec.sensor, rec.value);
      } catch (e) { /* DOM unavailable */ }
    };
  }

  document.addEventListener('DOMContentLoaded', function () {
    buildPanel();
    wrapLogger();
  });
})();
