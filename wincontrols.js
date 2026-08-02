/* wincontrols.js — wires the header minimize/maximize buttons to the
   frameless Electron window via window.vitalsWin (preload). In a plain
   browser the buttons simply do nothing. */
(function () {
  document.addEventListener('DOMContentLoaded', function () {
    var minBtn = document.getElementById('win-minimize');
    var maxBtn = document.getElementById('win-maximize');
    if (!minBtn && !maxBtn) return;

    function bridge() {
      return (typeof window.vitalsWin === 'object' && window.vitalsWin) || null;
    }

    if (minBtn) {
      minBtn.addEventListener('click', function () {
        var b = bridge();
        if (b) { try { b.minimize(); } catch (e) { /* no-op */ } }
      });
    }
    if (maxBtn) {
      maxBtn.addEventListener('click', function () {
        var b = bridge();
        if (b) { try { b.toggleMaximize(); } catch (e) { /* no-op */ } }
      });
    }
  });
})();
