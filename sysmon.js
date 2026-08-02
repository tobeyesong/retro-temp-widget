/* sysmon.js — CPU / memory load panel (SYS.LOAD).
   Self-contained: injects a .sysmon-panel into #extras on DOMContentLoaded
   along with its own scoped CSS (everything under .sysmon-panel, no
   collisions), like alerts.js does.

   Four LED-style rows (CPU, MEM, DISK, NET), same segmented bar idiom as
   the temp sensor bars: green <60%, amber 60-85%, red >85%. The MEM row
   also shows absolute 'used/total GB' with one decimal. DISK is a plain
   percentage bar like CPU/MEM. NET has no percentage semantics: it shows
   formatted throughput ('850 B/s', '245 KB/s', '12.4 MB/s') and its bar is
   scaled against a 1 Gbps link (125000000 bytes/s = 100%). Either may be
   null (unavailable) — then it shows '--' and an empty bar.

   Data source:
     - Electron: window.vitalsBridge.getSysStats() (returns a Promise
       resolving to { cpuPct, memUsedMb, memTotalMb, memPct, diskPct,
       netBytesPerSec }) polled every
       2s for REAL system stats. Rejections fall back to the last good
       values and never throw.
     - Plain browser (no bridge): honest no-data state — nothing is
       fabricated.

   Sends a warn event via window.vitalsBridge.send when cpuPct or memPct
   stays >90% for 60s continuously, rate-limited to one event per 5 min per
   metric. All bridge calls are guarded so nothing throws when absent. */

(function () {
  var TICK_MS = 2000;          // poll rate

  var HIGH_PCT = 90;           // sustained-above-this triggers a warn event
  var HIGH_HOLD_MS = 60000;    // ...held continuously for this long
  var WARN_COOLDOWN_MS = 300000; // min gap between repeated warns per metric

  // Same thresholds as the temp sensor bars.
  function statusFor(pct) {
    if (pct > 85) return 'crit';
    if (pct >= 60) return 'warn';
    return 'ok';
  }

  var NET_FULL_SCALE_BPS = 125000000; // 1 Gbps link = 100% of the NET bar

  // Human-readable throughput: '850 B/s', '245 KB/s', '12.4 MB/s'.
  function formatBps(bytesPerSec) {
    if (bytesPerSec < 1024) return Math.round(bytesPerSec) + ' B/s';
    if (bytesPerSec < 1024 * 1024) return Math.round(bytesPerSec / 1024) + ' KB/s';
    return (bytesPerSec / (1024 * 1024)).toFixed(1) + ' MB/s';
  }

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

  // Tracks "value stayed above HIGH_PCT for HIGH_HOLD_MS" per metric and
  // fires the warn event once per cooldown window.
  function makeHighWatcher() {
    return { since: null, lastWarn: 0 };
  }

  function checkHigh(watcher, pct, name, now) {
    if (pct > HIGH_PCT) {
      if (watcher.since === null) watcher.since = now;
      if (now - watcher.since >= HIGH_HOLD_MS &&
          now - watcher.lastWarn >= WARN_COOLDOWN_MS) {
        watcher.lastWarn = now;
        bridgeEvent('warn', 'HIGH ' + name + ': ' + Math.round(pct) +
          '% sustained over 60s');
      }
    } else {
      watcher.since = null; // dipped below the threshold: reset the hold timer
    }
  }

  function buildPanel(container) {
    // ---- scoped styles (all rules live under .sysmon-panel) ----
    var style = document.createElement('style');
    style.textContent = [
      '.sysmon-panel .sysmon-row { border: 2px solid #1f3a1f; background: #0a100a; padding: 12px; box-shadow: inset 1px 1px 0 rgba(51,255,51,.10), inset -1px -1px 0 rgba(0,0,0,.6); margin-bottom: 12px; }',
      '.sysmon-panel .sysmon-row:last-child { margin-bottom: 0; }',
      '.sysmon-panel .sysmon-head { display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 8px; }',
      '.sysmon-panel .sysmon-name { font-family: "Press Start 2P", "Courier New", monospace; font-size: 9px; color: #1a8c1a; letter-spacing: 1px; }',
      '.sysmon-panel .sysmon-pct { font-family: "Press Start 2P", "Courier New", monospace; font-size: 14px; color: #33ff33; text-shadow: 0 0 6px rgba(51,255,51,.7); }',
      '.sysmon-panel .sysmon-pct.status-warn { color: #ffb000; text-shadow: 0 0 6px rgba(255,176,0,.7); }',
      '.sysmon-panel .sysmon-pct.status-crit { color: #ff3333; text-shadow: 0 0 8px rgba(255,51,51,.8); animation: sysmon-crit-flash .7s steps(2, start) infinite; }',
      '.sysmon-panel .sysmon-bar { height: 12px; border: 2px solid #1f3a1f; background: #050805; overflow: hidden; margin-bottom: 6px; }',
      '.sysmon-panel .sysmon-bar-fill { height: 100%; width: 0%; transition: width .4s steps(8); background-image: repeating-linear-gradient(to right, rgba(0,0,0,0) 0px, rgba(0,0,0,0) 6px, rgba(0,0,0,.55) 6px, rgba(0,0,0,.55) 8px); background-color: #33ff33; box-shadow: 0 0 8px rgba(51,255,51,.5); }',
      '.sysmon-panel .sysmon-bar-fill.status-warn { background-color: #ffb000; box-shadow: 0 0 8px rgba(255,176,0,.5); }',
      '.sysmon-panel .sysmon-bar-fill.status-crit { background-color: #ff3333; box-shadow: 0 0 8px rgba(255,51,51,.6); animation: sysmon-crit-flash .7s steps(2, start) infinite; }',
      '.sysmon-panel .sysmon-detail { font-family: "VT323", "Courier New", monospace; font-size: 16px; color: #1a8c1a; }',
      '@keyframes sysmon-crit-flash { 0%, 49% { opacity: 1; } 50%, 100% { opacity: .25; } }'
    ].join('\n');
    document.head.appendChild(style);

    // ---- panel skeleton ----
    var panel = document.createElement('section');
    panel.className = 'panel sysmon-panel';
    var label = document.createElement('div');
    label.className = 'panel-label';
    label.textContent = 'SYS.LOAD';
    panel.appendChild(label);

    function makeRow(name, hasDetail) {
      var row = document.createElement('div');
      row.className = 'sysmon-row';
      var head = document.createElement('div');
      head.className = 'sysmon-head';
      var nameEl = document.createElement('div');
      nameEl.className = 'sysmon-name';
      nameEl.textContent = name;
      var pctEl = document.createElement('div');
      pctEl.className = 'sysmon-pct';
      pctEl.textContent = '--%';
      head.appendChild(nameEl);
      head.appendChild(pctEl);
      var bar = document.createElement('div');
      bar.className = 'sysmon-bar';
      var fill = document.createElement('div');
      fill.className = 'sysmon-bar-fill';
      bar.appendChild(fill);
      row.appendChild(head);
      row.appendChild(bar);
      var detailEl = null;
      if (hasDetail) {
        detailEl = document.createElement('div');
        detailEl.className = 'sysmon-detail';
        row.appendChild(detailEl);
      }
      panel.appendChild(row);
      return { pctEl: pctEl, fill: fill, detailEl: detailEl };
    }

    container.appendChild(panel);
    return {
      cpu: makeRow('CPU', false),
      mem: makeRow('MEM', true),
      disk: makeRow('DISK', false),
      net: makeRow('NET', false)
    };
  }

  // No bridge (plain browser): no real data exists — show an honest
  // no-data state instead of fabricating numbers.
  function renderNoData(rows) {
    rows.cpu.pctEl.textContent = '--';
    rows.cpu.fill.style.width = '0%';
    rows.mem.pctEl.textContent = '--';
    rows.mem.fill.style.width = '0%';
    rows.mem.detailEl.textContent = 'run the desktop app for real stats';
    rows.disk.pctEl.textContent = '--';
    rows.disk.fill.style.width = '0%';
    rows.net.pctEl.textContent = '--';
    rows.net.fill.style.width = '0%';
  }

  document.addEventListener('DOMContentLoaded', function () {
    var extras = document.getElementById('extras');
    if (!extras) return; // no-op if the extras container is absent

    var rows = buildPanel(extras);
    var cpuWatch = makeHighWatcher();
    var memWatch = makeHighWatcher();
    var lastGood = null;

    function hasRealStats() {
      return window.vitalsBridge &&
        typeof window.vitalsBridge.getSysStats === 'function';
    }

    function render(stats) {
      var cpuPct = Math.max(0, Math.min(100, stats.cpuPct));
      var memPct = Math.max(0, Math.min(100, stats.memPct));

      var cpuStatus = statusFor(cpuPct);
      rows.cpu.pctEl.textContent = Math.round(cpuPct) + '%';
      rows.cpu.pctEl.className = 'sysmon-pct' +
        (cpuStatus === 'ok' ? '' : ' status-' + cpuStatus);
      rows.cpu.fill.className = 'sysmon-bar-fill status-' + cpuStatus;
      rows.cpu.fill.style.width = cpuPct + '%';

      var memStatus = statusFor(memPct);
      rows.mem.pctEl.textContent = Math.round(memPct) + '%';
      rows.mem.pctEl.className = 'sysmon-pct' +
        (memStatus === 'ok' ? '' : ' status-' + memStatus);
      rows.mem.fill.className = 'sysmon-bar-fill status-' + memStatus;
      rows.mem.fill.style.width = memPct + '%';
      rows.mem.detailEl.textContent =
        (stats.memUsedMb / 1024).toFixed(1) + '/' +
        (stats.memTotalMb / 1024).toFixed(1) + ' GB';

      // DISK: plain percentage bar like CPU/MEM; null = unavailable.
      if (typeof stats.diskPct === 'number') {
        var diskPct = Math.max(0, Math.min(100, stats.diskPct));
        var diskStatus = statusFor(diskPct);
        rows.disk.pctEl.textContent = Math.round(diskPct) + '%';
        rows.disk.pctEl.className = 'sysmon-pct' +
          (diskStatus === 'ok' ? '' : ' status-' + diskStatus);
        rows.disk.fill.className = 'sysmon-bar-fill status-' + diskStatus;
        rows.disk.fill.style.width = diskPct + '%';
      } else {
        rows.disk.pctEl.textContent = '--';
        rows.disk.pctEl.className = 'sysmon-pct';
        rows.disk.fill.className = 'sysmon-bar-fill status-ok';
        rows.disk.fill.style.width = '0%';
      }

      // NET: throughput text, bar scaled against a 1 Gbps link; null = unavailable.
      if (typeof stats.netBytesPerSec === 'number') {
        var netPct = Math.max(0, Math.min(100,
          stats.netBytesPerSec / NET_FULL_SCALE_BPS * 100));
        var netStatus = statusFor(netPct);
        rows.net.pctEl.textContent = formatBps(stats.netBytesPerSec);
        rows.net.pctEl.className = 'sysmon-pct' +
          (netStatus === 'ok' ? '' : ' status-' + netStatus);
        rows.net.fill.className = 'sysmon-bar-fill status-' + netStatus;
        rows.net.fill.style.width = netPct + '%';
      } else {
        rows.net.pctEl.textContent = '--';
        rows.net.pctEl.className = 'sysmon-pct';
        rows.net.fill.className = 'sysmon-bar-fill status-ok';
        rows.net.fill.style.width = '0%';
      }

      var now = Date.now();
      checkHigh(cpuWatch, cpuPct, 'CPU LOAD', now);
      checkHigh(memWatch, memPct, 'MEMORY USAGE', now);
    }

    function tick() {
      if (hasRealStats()) {
        var p;
        try {
          p = window.vitalsBridge.getSysStats();
        } catch (e) {
          p = null; // a throwing getter is treated like a rejection
        }
        if (p && typeof p.then === 'function') {
          p.then(function (stats) {
            if (stats && typeof stats.cpuPct === 'number' &&
                typeof stats.memPct === 'number') {
              lastGood = stats;
              render(stats);
            } else if (lastGood) {
              render(lastGood); // malformed payload: keep last good values
            } else {
              renderNoData(rows);
            }
          }, function () {
            if (lastGood) render(lastGood); // rejection: keep last good values
            else renderNoData(rows);
          });
          return;
        }
      }
      renderNoData(rows); // no bridge: no real data to show
    }

    tick(); // paint initial state immediately
    setInterval(tick, TICK_MS);
  });
})();
