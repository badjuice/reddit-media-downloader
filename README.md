# Reddit Media Downloader

A Chromium extension (MV3) for Helium, Chrome, Brave, Edge, etc. that downloads media from Reddit posts:

- **Reddit videos (v.redd.it) with sound.** Reddit serves video and audio as separate files. They're merged in the browser by a small built-in MP4 muxer, with no re-encoding and no ffmpeg needed.
- **RedGIFs embeds** (via the RedGIFs API, HD quality)
- **Images and GIFs** (i.redd.it, imgur, direct links)
- **Galleries:** download the item you're looking at or all of them, or open the **⋯ grid** to see every item's status (green ✓ saved, red ✗ failed) and pick single ones

## Using it

- **Hover** over a post's media to show a small download button (top-left by default). On galleries it shows `2/5` (the current item) and `All 5`.
- **Right-click** media → *Download video / image / GIF*, or *Download all N items from this post*.
  Works inside RedGIFs players embedded in Reddit too. Shift+right-click gives you the page's own menu.
- **No duplicates.** Every saved item is remembered by its media ID, so crossposts of the same file count too. Saved items show a green ✓; clicking it opens the file in its folder. If a duplicate is skipped, the toast offers *Download again*.
- Click the toolbar icon for the **download manager**: in progress, failed and done downloads with retry, cancel, show-in-folder and forget, plus quick toggles. From there, open **Settings** (folder structure, file names, duplicates, behaviour), **History** (by day, with posts grouped as expandable stacks; search, filters) and **What's new**.

## Install (Helium / any Chromium browser)

Download the code (green **Code** button → *Download ZIP*, then unzip, or `git clone`), then:


1. Open `chrome://extensions`
2. Enable **Developer mode**
3. **Load unpacked** → select this folder (the one containing `manifest.json`)

After editing the code, press the reload ↻ button on the extension card, then refresh Reddit tabs.

## Layout

```
manifest.json
src/background.js           service worker: context menu, downloads, duplicate history, RedGIFs API
src/offscreen/              fetches v.redd.it streams, muxes, returns a blob URL
src/shared/mp4mux.js        video+audio MP4 muxer (progressive or fragmented/DASH input)
src/shared/settings.js      defaults
src/content/resolve.js      post id → media list (Reddit JSON, same-origin with your session)
src/content/ui.js           hover button + toasts (shadow DOM)
src/content/reddit.js       hover/right-click detection, job tracking
src/content/redgifs-frame.js  context menu inside RedGIFs iframes
src/options/                settings page: Settings, History and What's new
src/popup/                  toolbar popup: download manager (in progress / failed / done)
src/shared/theme.css        shared colours and components for the popup and settings page
tools/gen-icons.js          regenerates icons/ (node tools/gen-icons.js)
```

## Why AI was used

I have many ideas and little time. I know exactly what I want a tool to do and how it should behave, but I don't have the hours to hand-write every line. The ideas, the design decisions and the testing are mine; the typing was done with [Claude Code](https://claude.com/claude-code).

## Credits & licence

Made by [BadJuice](https://github.com/badjuice), built with [Claude Code](https://claude.com/claude-code).
If it's useful to you, a ⭐ on the repo helps others find it.

Licensed under the [GNU General Public License v2.0](LICENSE).
