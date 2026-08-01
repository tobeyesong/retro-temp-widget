/*
 * clock.js — pixelated CRT clock for the retro temp widget.
 * Draws HH:MM:SS on canvas#pixel-clock (240x64) with a hand-coded
 * 5x7 pixel font, and writes the date into div#clock-date.
 * Depends on nothing else; no-ops gracefully if elements are missing.
 */
(function () {
  'use strict';

  // 5x7 bitmap font: each entry is 7 rows, each row a 5-bit mask
  // (bit 4 = leftmost column). Colon is 1 column wide.
  var FONT = {
    '0': [0x0e, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0e],
    '1': [0x04, 0x0c, 0x04, 0x04, 0x04, 0x04, 0x0e],
    '2': [0x0e, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1f],
    '3': [0x1f, 0x02, 0x04, 0x02, 0x01, 0x11, 0x0e],
    '4': [0x02, 0x06, 0x0a, 0x12, 0x1f, 0x02, 0x02],
    '5': [0x1f, 0x10, 0x1e, 0x01, 0x01, 0x11, 0x0e],
    '6': [0x06, 0x08, 0x10, 0x1e, 0x11, 0x11, 0x0e],
    '7': [0x1f, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
    '8': [0x0e, 0x11, 0x11, 0x0e, 0x11, 0x11, 0x0e],
    '9': [0x0e, 0x11, 0x11, 0x0f, 0x01, 0x02, 0x0c],
    ':': [0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x00]
  };

  var GLYPH_COLS = { ':': 1 }; // all other glyphs are 5 columns
  var GAP = 1;                 // empty columns between glyphs

  var DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
  var MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN',
                'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

  function glyphWidth(ch) {
    return GLYPH_COLS[ch] || 5;
  }

  function drawTime(ctx, canvas, text, colonOn) {
    var units = 0;
    var i;
    for (i = 0; i < text.length; i++) {
      units += glyphWidth(text[i]);
      if (i < text.length - 1) units += GAP;
    }

    // Integer pixel scale that fits the canvas; crisp integer grid.
    var scale = Math.max(1, Math.min(
      Math.floor(canvas.width / units),
      Math.floor(canvas.height / 7)
    ));
    var originX = Math.floor((canvas.width - units * scale) / 2);
    var originY = Math.floor((canvas.height - 7 * scale) / 2);

    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#33ff33';
    ctx.shadowColor = '#33ff33';
    ctx.shadowBlur = 6;

    var cx = originX;
    for (i = 0; i < text.length; i++) {
      var ch = text[i];
      if (ch === ':' && !colonOn) {
        cx += (glyphWidth(ch) + GAP) * scale;
        continue;
      }
      var rows = FONT[ch];
      if (!rows) {
        cx += (glyphWidth(ch) + GAP) * scale;
        continue;
      }
      var w = glyphWidth(ch);
      for (var r = 0; r < 7; r++) {
        for (var c = 0; c < w; c++) {
          if (rows[r] & (1 << (w - 1 - c))) {
            ctx.fillRect(cx + c * scale, originY + r * scale, scale, scale);
          }
        }
      }
      cx += (w + GAP) * scale;
    }
  }

  function twoDigit(n) {
    return (n < 10 ? '0' : '') + n;
  }

  function formatDate(d) {
    return DAYS[d.getDay()] + ' ' + twoDigit(d.getDate()) + ' ' +
           MONTHS[d.getMonth()] + ' ' + d.getFullYear();
  }

  function init() {
    var canvas = document.getElementById('pixel-clock');
    var dateEl = document.getElementById('clock-date');

    // Date panel: update immediately and once a minute; works even if
    // the canvas is absent.
    if (dateEl) {
      var updateDate = function () {
        dateEl.textContent = formatDate(new Date());
      };
      updateDate();
      setInterval(updateDate, 60 * 1000);
    }

    if (!canvas || !canvas.getContext) return;
    var ctx = canvas.getContext('2d');
    if (!ctx) return;

    var lastKey = '';
    function tick() {
      var now = new Date();
      // Colon blinks every 500ms.
      var colonOn = Math.floor(now.getTime() / 500) % 2 === 0;
      var key = now.getHours() + ':' + now.getMinutes() + ':' +
                now.getSeconds() + ':' + colonOn;
      if (key !== lastKey) {
        lastKey = key;
        var text = twoDigit(now.getHours()) + ':' +
                   twoDigit(now.getMinutes()) + ':' +
                   twoDigit(now.getSeconds());
        drawTime(ctx, canvas, text, colonOn);
      }
      requestAnimationFrame(tick);
    }
    tick();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
