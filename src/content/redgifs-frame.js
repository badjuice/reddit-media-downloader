/* Runs inside RedGIFs frames embedded on Reddit: enables the context-menu entry over the player. */
(function () {
  'use strict';
  const m = /\/(?:ifr|watch)\/([a-z0-9]+)/i.exec(location.pathname);
  const embedded = window.top !== window;

  function announce() {
    chrome.runtime.sendMessage({
      type: 'menuState',
      single: m ? 'Download RedGIFs video' : null,
      all: null,
    }).catch(() => {});
  }

  window.addEventListener('mousedown', (e) => { if (e.button === 2) announce(); }, true);
  window.addEventListener('contextmenu', (e) => {
    announce();
    // Some players cancel the native menu; keep it available inside Reddit embeds.
    if (m && embedded) e.stopImmediatePropagation();
  }, true);
})();
