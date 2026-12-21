/* ═══════════════════════════════════════════════════════════
   WORLD MONITOR — pwa.js
   Installable-web-app glue: service worker registration, install
   button (Chromium prompt + iOS Safari instructions) and an
   online/offline badge on the header LIVE pill.
   ═══════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  /* ── service worker ── */
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('sw.js').catch(function () { /* non-fatal */ });
    });
  }

  function isStandalone() {
    return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
           window.navigator.standalone === true;
  }
  function markStandalone() {
    document.documentElement.classList.toggle('is-standalone', isStandalone());
  }
  markStandalone();
  if (window.matchMedia) {
    try {
      window.matchMedia('(display-mode: standalone)')
        .addEventListener('change', markStandalone);
    } catch (e) { /* older Safari */ }
  }

  /* ── online / offline badge ── */
  var livePill = document.querySelector('.topbar .live');
  function syncNet() {
    var off = navigator.onLine === false;
    document.body.classList.toggle('is-offline', off);
    if (livePill) {
      var last = livePill.lastChild;
      if (last && last.nodeType === 3) last.nodeValue = off ? 'OFFLINE' : 'LIVE';
    }
  }
  window.addEventListener('online', syncNet);
  window.addEventListener('offline', syncNet);
  syncNet();

  /* ── install button ── */
  var btn = document.getElementById('installBtn');
  if (!btn) return;
  var deferred = null;
  var ua = navigator.userAgent || '';
  var isIOS = /iphone|ipad|ipod/i.test(ua) ||
              (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  var isAndroid = /android/i.test(ua);

  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    deferred = e;
    if (!isStandalone()) btn.hidden = false;
  });
  window.addEventListener('appinstalled', function () {
    btn.hidden = true;
    deferred = null;
  });

  // iOS Safari (and other browsers without a prompt) still get the button,
  // opening plain add-to-home-screen instructions.
  if (isIOS && !isStandalone()) btn.hidden = false;
  if (isStandalone()) btn.hidden = true;

  function helpOverlay() {
    var ov = document.createElement('div');
    ov.className = 'overlay';
    ov.id = 'installHelp';
    var steps = isIOS
      ? 'Tap the <b>Share</b> button in Safari\u2019s toolbar, then choose <b>Add to Home Screen</b>.'
      : 'Open the browser menu (<b>\u22ee</b>) and choose <b>Install app</b> / <b>Add to Home screen</b>.';
    ov.innerHTML =
      '<div class="modal" role="dialog" aria-modal="true" aria-label="Install World Monitor">' +
        '<div class="modal-head">' +
          '<span class="brand"><span class="brand-name">INSTALL WORLD MONITOR</span></span>' +
          '<button class="iconbtn x" type="button" aria-label="Close">\u2715</button></div>' +
        '<div class="guide-body">' +
          '<p>World Monitor runs as a full-screen app on your phone or desktop, keeps its icon on your home screen and opens instantly from cache when you are offline.</p>' +
          '<p>' + steps + '</p>' +
        '</div>' +
        '<div class="modal-foot">' +
          '<span class="mono" style="color:var(--muted);font-size:11px">FREE \u00b7 NO ACCOUNT \u00b7 OFFLINE SNAPSHOTS</span>' +
          '<button class="btn" type="button" data-close>Done</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(ov);
    function close() {
      ov.remove();
      document.removeEventListener('keydown', onKey);
    }
    function onKey(e) { if (e.key === 'Escape') close(); }
    ov.addEventListener('click', function (e) {
      if (e.target === ov || (e.target.closest && e.target.closest('.x,[data-close]'))) close();
    });
    document.addEventListener('keydown', onKey);
  }

  btn.addEventListener('click', function () {
    if (deferred) {
      var p = deferred;
      deferred = null;
      btn.hidden = true;
      try { p.prompt(); } catch (e) { /* ignore */ }
      return;
    }
    if (isAndroid || isIOS || /chrome|edg|opera/i.test(ua)) helpOverlay();
    else helpOverlay();
  });
})();
