// Shared between the service worker (importScripts), content scripts and the options page.
(function (root) {
  'use strict';
  const DEFAULTS = {
    folder: 'Reddit',
    // How saved files are sorted into folders inside `folder`:
    // 'subreddit' | 'user' | 'type' | 'flat' | 'custom' (custom = `template` controls the whole path)
    organize: 'subreddit',
    fileName: '{date}_{title}_{id}',
    template: '{subreddit}/{date}_{title}_{id}',
    preventDuplicates: true,
    allowIfDeleted: true,
    saveAs: false,
    bubble: 'during', // browser download bubble: 'during' our downloads hidden, 'always' hidden, 'show'
    gifBar: true, // playback bar on GIFs and GIF-like looping videos
    hoverButton: true,
    alwaysShowButton: false, // a download button on every post's media, not only while hovering
    markSaved: true, // frame posts already downloaded (green), failed (red) or downloading (blue)
    maxDownloads: '2', // how many files download at the same time ('1'…'5')
    hoverCorner: 'top-left', // 'top-left' | 'top-right'
    maxTitle: 80,
  };

  // Folder part used by each organize mode (custom uses `template` as-is).
  const ORGANIZE = {
    subreddit: '{subreddit}',
    user: 'u_{author}',
    type: '{type}',
    flat: '',
  };

  async function getSettings() {
    try {
      const raw = await chrome.storage.sync.get(null);
      const s = { ...DEFAULTS, ...raw };
      // 0.1.x stored only `template` (a full path). Keep a customised one working.
      if (raw.organize === undefined && raw.template !== undefined && raw.template !== DEFAULTS.template) s.organize = 'custom';
      // 0.3.3-0.3.5 had an on/off switch.
      if (raw.bubble === undefined && raw.hideBrowserUi === false) s.bubble = 'show';
      return s;
    } catch {
      return { ...DEFAULTS };
    }
  }

  root.RMD = Object.assign(root.RMD || {}, { DEFAULTS, ORGANIZE, getSettings });
})(globalThis);
