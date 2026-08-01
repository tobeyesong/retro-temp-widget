/* fans.js — simulated fan control panel in the spirit of TG Pro.
   Self-contained: injects a FAN.CONTROL panel into #extras on DOMContentLoaded
   along with its own scoped CSS (everything under .fan-panel, no collisions),
   and reads live temps by wrapping window.VitalsLogger.record (loads after
   logger.js, before temps.js — see index.html script order).

   Three simulated fans with per-fan modes:
     AUTO   — speed follows a fan curve off the hottest related sensor
              (CPU FAN<-CPU, GPU FAN<-GPU, CASE FAN<-max(CPU,GPU,NVMe SSD)),
              mapped 30°C->800RPM .. 90°C->4500RPM with per-tick smoothing
              so RPM ramps gradually instead of jumping.
     MANUAL — a 0-100% slider, RPM = 800 + pct*(4500-800)/100.
     BOOST  — global button: all fans pinned to 4500 RPM for 30s, then each
              returns to its previous mode. Button flashes with a countdown.

   Reports mode changes, BOOST start/end, and a warn event when any fan sits
   at max RPM for >60s, via window.vitalsBridge when present (Electron);
   everything is guarded so nothing throws in a plain browser. */

(function () {
  var MIN_RPM = 800;
  var MAX_RPM = 4500;
  var CURVE_LO_C = 30; // temp mapping: 30°C -> MIN_RPM
  var CURVE_HI_C = 90; // temp mapping: 90°C -> MAX_RPM
  var RAMP_PER_SEC = 320;   // AUTO smoothing: max RPM change per tick
  var TICK_MS = 1000;       // display/sim update rate
  var BOOST_MS = 30000;     // BOOST duration
  var MAX_RPM_WARN_MS = 60000; // warn after a fan holds max this long

  // Latest temperature per sensor name, fed by the logger wrapper below.
  var temps = {};

  // Wrap the vitals logger to snoop on the reading stream. fans.js loads
  // after logger.js but before temps.js, so the wrapper is always in place
  // before the first tick; still guarded in case load order ever changes.
  var _origRecord = window.VitalsLogger && window.VitalsLogger.record;
  window.VitalsLogger = window.VitalsLogger || {};
  window.VitalsLogger.record = function (r) {
    if (_origRecord) _origRecord.call(window.VitalsLogger, r);
    try {
      if (r && r.sensor && typeof r.value === 'number') {
        temps[r.sensor] = r.value;
      }
    } catch (e) { /* a bad reading must never break logging */ }
  };

  // Forward an event to the Electron main process when the preload bridge
  // exists. Never throws: absent bridge (plain browser) or a failing send
  // is ignored.
  function bridgeEvent(level, text) {
    try {
      if (window.vitalsBridge && typeof window.vitalsBridge.send === 'function') {
        window.vitalsBridge.send({ type: 'event', ts: Date.now(), level: level, text: text });
      }
    } catch (e) { /* bridge must never break the panel */ }
  }

  // Fan curve: linear 30°C->MIN_RPM .. 90°C->MAX_RPM, clamped.
  function curveRpm(tempC) {
    if (typeof tempC !== 'number') return MIN_RPM; // no data yet: idle
    if (tempC <= CURVE_LO_C) return MIN_RPM;
    if (tempC >= CURVE_HI_C) return MAX_RPM;
    return Math.round(MIN_RPM +
      ((tempC - CURVE_LO_C) / (CURVE_HI_C - CURVE_LO_C)) * (MAX_RPM - MIN_RPM));
  }

  function manualRpm(pct) {
    return Math.round(MIN_RPM + (pct / 100) * (MAX_RPM - MIN_RPM));
  }

  function buildPanel(container) {
    // ---- scoped styles (all rules live under .fan-panel) ----
    var style = document.createElement('style');
    style.textContent = [
      '.fan-panel .fan-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 14px; }',
      '.fan-panel .fan-card { border: 2px solid #1f3a1f; background: #0a100a; padding: 12px; box-shadow: inset 1px 1px 0 rgba(51,255,51,.10), inset -1px -1px 0 rgba(0,0,0,.6); }',
      '.fan-panel .fan-name { font-family: "Press Start 2P", "Courier New", monospace; font-size: 9px; color: #1a8c1a; letter-spacing: 1px; margin-bottom: 10px; }',
      '.fan-panel .fan-rpm { font-family: "Press Start 2P", "Courier New", monospace; font-size: 14px; color: #33ff33; text-shadow: 0 0 6px rgba(51,255,51,.7); margin-bottom: 4px; }',
      '.fan-panel .fan-rpm.rpm-max { color: #ffb000; text-shadow: 0 0 6px rgba(255,176,0,.7); }',
      '.fan-panel .fan-src { font-family: "VT323", "Courier New", monospace; font-size: 16px; color: #1a8c1a; margin-bottom: 8px; }',
      '.fan-panel .fan-modes { display: flex; gap: 6px; margin-bottom: 8px; }',
      '.fan-panel .fan-mode-btn { flex: 1; font-family: "Press Start 2P", "Courier New", monospace; font-size: 7px; letter-spacing: 1px; padding: 6px 2px; cursor: pointer; color: #33ff33; background: #050805; border: 2px solid #1f3a1f; }',
      '.fan-panel .fan-mode-btn.active { color: #050805; background: #33ff33; border-color: #33ff33; box-shadow: 0 0 8px rgba(51,255,51,.5); }',
      '.fan-panel .fan-slider-row { display: flex; align-items: center; gap: 8px; visibility: hidden; }',
      '.fan-panel .fan-slider-row.visible { visibility: visible; }',
      '.fan-panel .fan-slider { flex: 1; appearance: none; -webkit-appearance: none; height: 10px; background: #050805; border: 2px solid #1f3a1f; cursor: pointer; }',
      '.fan-panel .fan-slider::-webkit-slider-thumb { appearance: none; -webkit-appearance: none; width: 14px; height: 18px; background: #33ff33; box-shadow: 0 0 6px rgba(51,255,51,.7); }',
      '.fan-panel .fan-slider::-moz-range-thumb { width: 14px; height: 18px; border: none; border-radius: 0; background: #33ff33; box-shadow: 0 0 6px rgba(51,255,51,.7); }',
      '.fan-panel .fan-slider:disabled::-webkit-slider-thumb { background: #1a8c1a; box-shadow: none; }',
      '.fan-panel .fan-slider:disabled::-moz-range-thumb { background: #1a8c1a; box-shadow: none; }',
      '.fan-panel .fan-pct { font-family: "VT323", "Courier New", monospace; font-size: 16px; color: #ffb000; min-width: 40px; text-align: right; }',
      '.fan-panel .fan-boost { margin-top: 14px; width: 100%; font-family: "Press Start 2P", "Courier New", monospace; font-size: 10px; letter-spacing: 2px; padding: 12px 8px; cursor: pointer; color: #050805; background: #ffb000; border: 2px solid #ffb000; box-shadow: 0 0 12px rgba(255,176,0,.45), inset 2px 2px 0 rgba(255,255,255,.25), inset -2px -2px 0 rgba(0,0,0,.4); }',
      '.fan-panel .fan-boost.boost-active { background: #ff3333; border-color: #ff3333; box-shadow: 0 0 14px rgba(255,51,51,.6); animation: fan-boost-flash .5s steps(2, start) infinite; }',
      '@keyframes fan-boost-flash { 0%, 49% { opacity: 1; } 50%, 100% { opacity: .35; } }'
    ].join('\n');
    document.head.appendChild(style);

    // ---- panel skeleton ----
    var panel = document.createElement('section');
    panel.className = 'panel fan-panel';
    var label = document.createElement('div');
    label.className = 'panel-label';
    label.textContent = 'FAN.CONTROL';
    var grid = document.createElement('div');
    grid.className = 'fan-grid';
    var boostBtn = document.createElement('button');
    boostBtn.className = 'fan-boost';
    boostBtn.type = 'button';
    boostBtn.textContent = 'AUTO BOOST';
    panel.appendChild(label);
    panel.appendChild(grid);
    panel.appendChild(boostBtn);
    container.appendChild(panel);
    return { grid: grid, boostBtn: boostBtn };
  }

  document.addEventListener('DOMContentLoaded', function () {
    var extras = document.getElementById('extras');
    if (!extras) return; // no-op if the extras container is absent

    var ui = buildPanel(extras);

    var boost = { active: false, endsAt: 0 };

    var fans = [
      {
        name: 'CPU FAN', mode: 'AUTO', sliderPct: 50, rpm: MIN_RPM,
        maxSince: null, maxWarned: false,
        autoTarget: function () { return curveRpm(temps['CPU']); }
      },
      {
        name: 'GPU FAN', mode: 'AUTO', sliderPct: 50, rpm: MIN_RPM,
        maxSince: null, maxWarned: false,
        autoTarget: function () { return curveRpm(temps['GPU']); }
      },
      {
        name: 'CASE FAN', mode: 'AUTO', sliderPct: 50, rpm: MIN_RPM,
        maxSince: null, maxWarned: false,
        autoTarget: function () {
          var vals = [temps['CPU'], temps['GPU'], temps['NVMe SSD']]
            .filter(function (v) { return typeof v === 'number'; });
          return curveRpm(vals.length ? Math.max.apply(null, vals) : undefined);
        }
      }
    ];

    // ---- per-fan card DOM ----
    fans.forEach(function (fan) {
      var card = document.createElement('div');
      card.className = 'fan-card';

      var nameEl = document.createElement('div');
      nameEl.className = 'fan-name';
      nameEl.textContent = fan.name;

      var rpmEl = document.createElement('div');
      rpmEl.className = 'fan-rpm';
      rpmEl.textContent = fan.rpm + ' RPM';

      var srcEl = document.createElement('div');
      srcEl.className = 'fan-src';

      var modesEl = document.createElement('div');
      modesEl.className = 'fan-modes';
      var modeBtns = {};
      ['AUTO', 'MANUAL'].forEach(function (m) {
        var btn = document.createElement('button');
        btn.className = 'fan-mode-btn' + (fan.mode === m ? ' active' : '');
        btn.type = 'button';
        btn.textContent = m;
        btn.addEventListener('click', function () { setMode(fan, m); });
        modesEl.appendChild(btn);
        modeBtns[m] = btn;
      });

      var sliderRow = document.createElement('div');
      sliderRow.className = 'fan-slider-row';
      var slider = document.createElement('input');
      slider.className = 'fan-slider';
      slider.type = 'range';
      slider.min = '0';
      slider.max = '100';
      slider.value = String(fan.sliderPct);
      var pctEl = document.createElement('span');
      pctEl.className = 'fan-pct';
      pctEl.textContent = fan.sliderPct + '%';
      slider.addEventListener('input', function () {
        fan.sliderPct = parseInt(slider.value, 10) || 0;
        pctEl.textContent = fan.sliderPct + '%';
      });
      sliderRow.appendChild(slider);
      sliderRow.appendChild(pctEl);

      card.appendChild(nameEl);
      card.appendChild(rpmEl);
      card.appendChild(srcEl);
      card.appendChild(modesEl);
      card.appendChild(sliderRow);
      ui.grid.appendChild(card);

      fan.rpmEl = rpmEl;
      fan.srcEl = srcEl;
      fan.modeBtns = modeBtns;
      fan.slider = slider;
      fan.sliderRow = sliderRow;
    });

    function setMode(fan, mode) {
      if (fan.mode === mode || boost.active) return;
      fan.mode = mode;
      fan.modeBtns.AUTO.classList.toggle('active', mode === 'AUTO');
      fan.modeBtns.MANUAL.classList.toggle('active', mode === 'MANUAL');
      bridgeEvent('info', fan.name + ' mode ' + (mode === 'AUTO' ? 'MANUAL' : 'AUTO') +
        '->' + mode);
    }

    // The RPM a fan is aiming for this tick, before smoothing.
    function targetRpm(fan) {
      if (boost.active) return MAX_RPM;
      if (fan.mode === 'MANUAL') return manualRpm(fan.sliderPct);
      return fan.autoTarget();
    }

    function startBoost() {
      if (boost.active) return;
      boost.active = true;
      boost.endsAt = Date.now() + BOOST_MS;
      ui.boostBtn.classList.add('boost-active');
      bridgeEvent('info', 'AUTO BOOST engaged: all fans pinned to ' + MAX_RPM +
        ' RPM for ' + (BOOST_MS / 1000) + 's');
    }

    function endBoost() {
      boost.active = false;
      ui.boostBtn.classList.remove('boost-active');
      ui.boostBtn.textContent = 'AUTO BOOST';
      bridgeEvent('info', 'AUTO BOOST ended: fans returning to previous modes');
    }

    ui.boostBtn.addEventListener('click', startBoost);

    function tick() {
      var now = Date.now();

      if (boost.active && now >= boost.endsAt) endBoost();
      if (boost.active) {
        var remain = Math.max(0, Math.ceil((boost.endsAt - now) / 1000));
        ui.boostBtn.textContent = 'BOOST ' + remain + 'S';
      }

      fans.forEach(function (fan) {
        var target = targetRpm(fan);

        if (boost.active) {
          fan.rpm = target; // boost is an override: pin instantly, like real hardware
        } else {
          // Smoothing: approach the target gradually, never jump.
          var delta = target - fan.rpm;
          if (Math.abs(delta) <= RAMP_PER_SEC) fan.rpm = target;
          else fan.rpm += delta > 0 ? RAMP_PER_SEC : -RAMP_PER_SEC;
        }
        fan.rpm = Math.round(fan.rpm);

        // Warn if a fan has been pinned at max RPM for over a minute.
        if (fan.rpm >= MAX_RPM) {
          if (fan.maxSince === null) {
            fan.maxSince = now;
            fan.maxWarned = false;
          } else if (!fan.maxWarned && now - fan.maxSince > MAX_RPM_WARN_MS) {
            fan.maxWarned = true;
            bridgeEvent('warn', fan.name + ' at max ' + MAX_RPM + ' RPM for >60s' +
              ' — possible cause: cooling insufficient at max fan speed');
          }
        } else {
          fan.maxSince = null;
          fan.maxWarned = false;
        }

        // ---- render ----
        fan.rpmEl.textContent = fan.rpm + ' RPM';
        fan.rpmEl.classList.toggle('rpm-max', fan.rpm >= MAX_RPM);
        var modeText = boost.active ? 'BOOST' : fan.mode;
        fan.srcEl.textContent = modeText === 'MANUAL'
          ? 'MODE: MANUAL ' + fan.sliderPct + '%'
          : 'MODE: ' + modeText + ' <- ' +
            (fan.name === 'CPU FAN' ? 'CPU' : fan.name === 'GPU FAN' ? 'GPU' : 'MAX(CPU,GPU,SSD)');
        fan.sliderRow.classList.toggle('visible', fan.mode === 'MANUAL' && !boost.active);
        fan.slider.disabled = boost.active;
      });
    }

    tick(); // paint initial state immediately
    setInterval(tick, TICK_MS);
  });
})();
