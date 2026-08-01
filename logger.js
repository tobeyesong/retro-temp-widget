/* logger.js — in-memory vitals log with causal annotations for the retro widget.
   Exposes window.VitalsLogger.record({ sensor, value, status, ts }), called by
   temps.js on every tick. Derives LOG EVENTS from the reading stream:
     (a) status transitions per sensor (crossed warn/crit thresholds),
     (b) recoveries back below a threshold,
     (c) causal annotations from simple transparent rules — always prefixed
         with 'possible cause:' because they are inference, not certainty.
   Renders the last ~50 events newest-first into #system-log, and forwards
   every event and tick to the Electron main process when the preload bridge
   (window.vitalsBridge) is present. Safe no-ops in a plain browser. */

(function () {
  var MAX_RENDERED = 50;   // lines shown in the SYSTEM LOG panel
  var MAX_KEPT = 200;      // events retained in memory
  var HISTORY_MS = 120000; // per-sensor reading history retained
  var HEAT_SOAK_MS = 60000;
  var SPIKE_WINDOW_MS = 30000;
  var SPIKE_MIN_RISE = 4;
  var SPIKE_MIN_SENSORS = 3;
  var AMBIENT_WINDOW_MS = 60000;
  var AMBIENT_MIN_RISE = 3;
  var SPIKE_EVENT_COOLDOWN_MS = 60000;

  // Thresholds mirror the sensor config in temps.js (logger has no other
  // way to know them; keep in sync if temps.js changes).
  var THRESHOLDS = {
    'CPU': { warn: 70, crit: 85 },
    'GPU': { warn: 70, crit: 85 },
    'NVMe SSD': { warn: 60, crit: 75 },
    'AMBIENT': { warn: 35, crit: 45 }
  };

  var SEVERITY = { ok: 0, warn: 1, crit: 2 };

  var sensors = {}; // name -> { value, status, history: [{ts, value}] }
  var events = [];
  var logEl = null;
  var lastSpikeEventTs = 0;

  function thresholdsFor(name) {
    return THRESHOLDS[name] || { warn: 70, crit: 85 };
  }

  function statusOfValue(name, value) {
    var t = thresholdsFor(name);
    if (value >= t.crit) return 'crit';
    if (value >= t.warn) return 'warn';
    return 'ok';
  }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function fmtTime(ts) {
    var d = new Date(ts);
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
  }

  // Forward to the Electron main process when the preload bridge exists.
  // Never throws: absent bridge (plain browser) or a failing send is ignored.
  function bridgeSend(msg) {
    try {
      if (window.vitalsBridge && typeof window.vitalsBridge.send === 'function') {
        window.vitalsBridge.send(msg);
      }
    } catch (e) { /* bridge must never break logging */ }
  }

  function pushEvent(ev) {
    events.push(ev);
    if (events.length > MAX_KEPT) events.shift();
    bridgeSend({ type: 'event', ts: ev.ts, level: ev.level, text: ev.text, cause: ev.cause });
    render();
  }

  // Highest severity another sensor reached within the past `ms`.
  function maxSeverityInWindow(name, now, ms) {
    var s = sensors[name];
    if (!s) return 0;
    var max = 0;
    for (var i = 0; i < s.history.length; i++) {
      var h = s.history[i];
      if (h.ts >= now - ms) {
        var sev = SEVERITY[statusOfValue(name, h.value)];
        if (sev > max) max = sev;
      }
    }
    return max;
  }

  function riseInWindow(name, now, ms) {
    var s = sensors[name];
    if (!s) return 0;
    var min = null;
    for (var i = 0; i < s.history.length; i++) {
      var h = s.history[i];
      if (h.ts >= now - ms && (min === null || h.value < min)) min = h.value;
    }
    return min === null ? 0 : s.value - min;
  }

  // Sensors that each rose >= SPIKE_MIN_RISE °C within the last 30s.
  function spikedSensors(now) {
    var names = [];
    for (var name in sensors) {
      if (Object.prototype.hasOwnProperty.call(sensors, name) &&
          riseInWindow(name, now, SPIKE_WINDOW_MS) >= SPIKE_MIN_RISE) {
        names.push(name);
      }
    }
    return names;
  }

  // Build the 'possible cause: ...' annotation for a warn/crit transition.
  function inferCause(sensor, newSev, now) {
    var parts = [];

    // Rule 1: heat soak — another sensor hit equal-or-higher severity recently.
    for (var other in sensors) {
      if (Object.prototype.hasOwnProperty.call(sensors, other) &&
          other !== sensor &&
          maxSeverityInWindow(other, now, HEAT_SOAK_MS) >= newSev) {
        parts.push('heat soak from ' + other);
        break;
      }
    }

    // Rule 2: correlated load spike — 3+ sensors each rose >=4°C in 30s.
    // (The standalone spike event itself is emitted from record().)
    if (spikedSensors(now).length >= SPIKE_MIN_SENSORS) {
      parts.push('correlated load spike across sensors');
    }

    // Rule 3: rising ambient temperature.
    if (sensor !== 'AMBIENT' &&
        riseInWindow('AMBIENT', now, AMBIENT_WINDOW_MS) >= AMBIENT_MIN_RISE) {
      parts.push('rising ambient temperature');
    }

    // One 'possible cause:' prefix — honest that this is inference.
    return parts.length ? 'possible cause: ' + parts.join('; ') : undefined;
  }

  function record(reading) {
    if (!reading || !reading.sensor) return;
    var name = reading.sensor;
    var value = Math.round(reading.value);
    var status = reading.status;
    var ts = reading.ts || Date.now();

    bridgeSend({ type: 'tick', sensor: name, value: value, status: status, ts: ts });

    var s = sensors[name];
    if (!s) {
      s = sensors[name] = { value: value, status: status, history: [] };
      pushEvent({
        ts: ts,
        level: 'info',
        text: name + ' sensor online at ' + value + '°C (status ' + status.toUpperCase() + ')'
      });
    }

    s.history.push({ ts: ts, value: value });
    while (s.history.length && s.history[0].ts < ts - HISTORY_MS) s.history.shift();

    var prevValue = s.value;
    var prevStatus = s.status;
    s.value = value;
    s.status = status;

    var prevSev = SEVERITY[prevStatus];
    var newSev = SEVERITY[status];

    // Correlated load spike check runs on every tick, not just transitions,
    // and is throttled so a sustained spike logs once per cooldown period.
    var spiked = spikedSensors(ts);
    if (spiked.length >= SPIKE_MIN_SENSORS &&
        ts - lastSpikeEventTs >= SPIKE_EVENT_COOLDOWN_MS) {
      lastSpikeEventTs = ts;
      pushEvent({
        ts: ts,
        level: 'warn',
        text: 'correlated load spike across sensors (' + spiked.join(', ') +
              ' each rose >=' + SPIKE_MIN_RISE + '°C within 30s)'
      });
    }

    if (newSev === prevSev) return;

    var t = thresholdsFor(name);
    if (newSev > prevSev) {
      // (a) escalation: crossed a threshold
      var crossed = status === 'crit' ? t.crit : t.warn;
      var ev = {
        ts: ts,
        level: status === 'crit' ? 'crit' : 'warn',
        text: name + ' ' + prevValue + '°C->' + value + '°C status ' +
              prevStatus + '->' + status.toUpperCase() +
              ': crossed ' + crossed + '°C threshold'
      };
      var cause = inferCause(name, newSev, ts);
      if (cause) ev.cause = cause;
      pushEvent(ev);
    } else {
      // (b) recovery: back below a threshold
      var below = prevStatus === 'crit' ? t.crit : t.warn;
      pushEvent({
        ts: ts,
        level: status === 'ok' ? 'info' : 'warn',
        text: name + ' ' + prevValue + '°C->' + value + '°C status ' +
              prevStatus.toUpperCase() + '->' + status.toUpperCase() +
              ': recovered below ' + below + '°C threshold'
      });
    }
  }

  function render() {
    if (!logEl) return;
    while (logEl.firstChild) logEl.removeChild(logEl.firstChild);

    if (!events.length) {
      var empty = document.createElement('div');
      empty.className = 'log-line level-info';
      empty.textContent = '-- awaiting sensor data --';
      logEl.appendChild(empty);
      return;
    }

    var start = Math.max(0, events.length - MAX_RENDERED);
    for (var i = events.length - 1; i >= start; i--) { // newest first
      var ev = events[i];
      var line = document.createElement('div');
      line.className = 'log-line level-' + ev.level;
      line.textContent = '[' + fmtTime(ev.ts) + '] ' + ev.level.toUpperCase() +
                         ' ' + ev.text + (ev.cause ? ' — ' + ev.cause : '');
      logEl.appendChild(line);
    }
  }

  document.addEventListener('DOMContentLoaded', function () {
    logEl = document.getElementById('system-log');
    render();
  });

  window.VitalsLogger = { record: record };
})();
