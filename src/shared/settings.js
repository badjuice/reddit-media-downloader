// Shared between the service worker (importScripts), content scripts and the options page.
(function (root) {
  'use strict';
  const DEFAULTS = {
    folder: 'Reddit',
    template: '{subreddit}/{date}_{title}_{id}',
    preventDuplicates: true,
    allowIfDeleted: true,
    gifFormat: 'gif', // 'gif' | 'mp4' for animated gallery images
    saveAs: false,
    hoverButton: true,
    hoverCorner: 'top-left', // 'top-left' | 'top-right'
    maxTitle: 80,
  };

  async function getSettings() {
    try {
      return { ...DEFAULTS, ...(await chrome.storage.sync.get(DEFAULTS)) };
    } catch {
      return { ...DEFAULTS };
    }
  }

  root.RMD = Object.assign(root.RMD || {}, { DEFAULTS, getSettings });
})(globalThis);
