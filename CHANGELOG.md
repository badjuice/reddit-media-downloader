# Changelog

Every change to Reddit Media Downloader, newest first. Entries are grouped as **Added**, **Changed**, **Removed** and **Fixed**.
This file is also shown in the "What's new" section of the extension's settings page.

## [0.3.20] - 2026-11-30

### Changed
- **Shorter README for users.** The project page now opens with the logo and a one-line description, then lists what the extension does in plain words and how to install it. The technical notes (file layout, how it works inside) and the "Why AI was used" section are gone from it.

### Fixed
- **Canceled videos now go to the failed list straight away.** Canceling a Reddit video (v.redd.it) while its picture and sound were still being fetched did nothing visible: it stayed under *In progress* and kept downloading the whole file, and only reached the failed list once it had all arrived. Cancel now stops the fetch at once, and the video moves to *Failed* (marked *Canceled*) so you can retry it later.
- **Canceling a file still waiting its turn works.** A file queued behind others (see *Downloads at once*) used to start anyway once a slot freed up. It now goes straight to the failed list as *Canceled*, and *Cancel all* includes the files still waiting.

## [0.3.19] - 2026-11-30

### Fixed
- **The hover button no longer spills out of small pictures.** With sizes added, labels such as *Album · 17 files · 37 MB* could be wider than a small thumbnail, so the button stuck out past its edge. When it doesn't fit, it now shrinks step by step until it does:
  1. smaller text, icon and padding;
  2. the label loses its fixed width;
  3. the leading word goes (*17 files · 37 MB*, *48 MB*), since the icon already shows what it is;
  4. even smaller text;
  5. only as a last resort, the label ends in "…".
  The full label is always in the tooltip. On larger pictures nothing changes.

## [0.3.18] - 2026-11-30

### Added
- **"Download page" button on feeds.** On a subreddit, the front page, a user's posts or search results, a floating button at the bottom centre downloads every post with media that is loaded on the page and not saved yet (*Download page 18 posts · 240 MB*). Posts loaded later, as you scroll, are added to it. The details:
  - **Size:** the total grows as the sizes come in, with **≥** and a small spinner while it is still adding up. Hovering the button says how many sizes are known so far.
  - **While downloading:** it shows how many posts are left and the overall percentage.
  - **When done:** it reads *Page saved* once everything is downloaded.
  - **No message pile-up:** each post downloads without its own message. One summary appears at the end if something failed, with **Retry** unless every failure was media removed from the site.
  - **Lookups:** posts are looked up together, up to 100 per request to Reddit, instead of one request per post.
- **"…" grid of every post on the page**, next to *Download page*. Hover over **…** to open it, or click it to keep it open. Each square shows the post's preview with its number, a type badge (**VIDEO**, **IMAGE**, **GIF**, or *N ITEMS* for galleries) and its size. It also shows a green frame when saved, a red one when failed, and a progress ring while downloading. Click a square to download the post (open it when saved), right-click it to scroll the page to it. The header shows the number of posts, how many are saved and the total size.
- **Sizes on the buttons.** The hover button shows the size before you download: *Video · 30 MB* on single posts, *All 12 · 34 MB* on galleries, with **≥** while some are still being looked up. The gallery's **⋯** grid shows the total too. Sizes come from the servers' headers, without downloading anything:
  - **Reddit videos:** the best video stream plus its sound;
  - **RedGIFs:** the HD file;
  - **Gallery images:** each image's file.
- **New settings, like the RealBooru and Erome downloaders have:**
  - **Downloads at once** (1–5, default 2): how many files download at the same time; the rest wait their turn. Useful for a whole page.
  - **Always show the button**: a small download button on every post's media (bottom corner, on the side chosen for the hover button), with its type and size, instead of only while hovering.
  - **Mark posts** (on by default): a green frame and ✓ over posts you already downloaded (slightly darkened), a red frame and ✗ on failed ones, blue while downloading.

### Changed
- **Files of one download now start in parallel** (2 at a time by default, see *Downloads at once*), instead of strictly one after another.

## [0.3.17] - 2026-11-30

### Changed
- **Wider popup.** The toolbar popup is now 460px wide instead of 390px, so the extension's name stays on one line next to *Open Settings* instead of wrapping onto a second line, and file names in the list have more room. If a name still doesn't fit, it ends with "…" instead of wrapping.

## [0.3.16] - 2026-11-30

### Added
- **The toolbar icon shows failed downloads.** A red number on the icon counts the failed downloads waiting in the popup, until they are retried or cleared, so they aren't missed. While files are downloading, the icon shows a blue number with how many are in progress. After a clean finish, it shows a green check for a few seconds. Hovering the icon says the same in words.
- **Clicking "Saved" opens the file.** Clicking the button on media that is already downloaded now opens the file on your computer, in the app it belongs to. If the browser doesn't allow that, the file opens in a browser tab. If that isn't possible either, the file is shown in its folder, as before. This needs the new *"Open downloaded files"* permission.
- **"Clear list" asks first.** The popup's Clear button now asks for confirmation before emptying the list.

### Changed
- **Media removed from the site can't be retried.** A failure such as *"This RedGIFs video was removed"* or an HTTP 404/410 can never succeed, so it no longer offers Retry:
  - the button on the page shows **Removed**, and clicking it does nothing;
  - the popup shows no Retry button for it, and **Retry all** skips it;
  - the end-of-download message has no Retry button when every failure is of this kind.

### Fixed
- **Downloads survive a dropped connection.** When the connection drops in the middle of a file, the download now continues from the byte it reached instead of failing with *"network error"*. It also continues when the file simply stops arriving for 30 seconds. It tries up to 8 times. If the site doesn't support continuing, the file starts again from the beginning. Only when every try fails does it give up, with a clear message (*"The connection kept dropping (got 3.1 of 5.8 MB after 8 tries to resume). Retry later."*). This was the cause of files that kept failing with *"network error"*, even on Retry, on a slow or unsteady connection.
- **Interrupted saves are resumed.** When the browser itself loses the connection while saving a file (a *network* or *server* interruption), the extension now asks it to continue the download, up to 5 times with a growing pause, instead of marking it as failed.
- **"Uncaught (in promise) Error: Extension context invalidated"** after the extension was reloaded or updated. The page script of the old version kept running in open tabs and failed as soon as it talked to the extension. Now:
  - the new version takes over every open Reddit tab as soon as it is installed or updated, so no reload is needed;
  - an old copy that is still running notices it has been replaced, removes its buttons and stops quietly;
  - if it can no longer work, a message offers a **Refresh** button.
  This needs the new *"scripting"* permission, used only on Reddit tabs.

## [0.3.15] - 2026-11-29

### Added
- **Playback bar on GIFs.** A thin bar along the bottom of every playing GIF shows how far it is through its loop. Hover it for a thicker bar with the time (*0.8 s / 1.1 s*); click or drag it to jump. It works on:
  - **GIF-like videos:** looping videos without controls. Players that already have their own seek bar are left alone.
  - **Real .gif images.** A browser can't say where an animated image is in its loop, so the GIF is decoded by the extension (the browser's own decoder) and played on a canvas laid exactly over the image. The frame timings are read from the file, so the bar is exact and dragging shows the right frame.
  - It is only done while nothing covers the GIF, so a blur, spoiler or NSFW overlay is never uncovered. Small GIFs (thumbnails, avatars) get no bar, and the decoder is freed when a GIF scrolls out of view.
  - It can be turned off with **Progress bar on GIFs** in the settings.

### Changed
- **Popup: only the list scrolls.** The header, tabs, notices and footer stay in place instead of the whole popup scrolling. The list's scrollbar is always shown instead of hiding until you scroll.

## [0.3.14] - 2026-11-29

### Fixed
- **The download button no longer covers a post's flair.** It used to step around the post title only. When a flair (or an NSFW / spoiler tag) sat next to or under the title, over the top of the media, the button landed on it. Now it is placed below every header element that reaches over the top of the media: title, flair, and NSFW and spoiler tags. It still keeps the small gap from the edges and stays in place between gallery slides.

## [0.3.13] - 2026-11-29

### Fixed
- **"Uncaught TypeError: Cannot read properties of undefined (reading 'onChanged')"** on a page that was still loading while the extension was reloaded. The browser can still start the old copy of the page script in that case, and the old copy no longer has access to the extension. It now checks for that first and stops quietly. Refresh the page to use the new version.

## [0.3.12] - 2026-11-29

### Added
- **Clear error messages.** Failed downloads say what went wrong and what to do, instead of a browser code like "Download failed (FILE_NO_SPACE)". For example: "Your disk is full, so the file couldn't be saved. Free up some space (or choose a download folder on another drive in the browser's settings), then retry." This covers disk, permission, file name length, antivirus, network and server problems.
- **Problem banner in the popup** for problems that affect every download, like a full disk. It stays for 30 minutes or until dismissed, and goes away by itself once a download succeeds again.

### Changed
- When the disk is full:
- The rest of a multi-item download is stopped straight away with the same reason, instead of each item failing on its own.

### Fixed
- "Uncaught (in promise) Error: IO error: … FILE_ERROR_NO_SPACE" on the extensions page when the disk was full. Errors from the browser's storage no longer escape: they're logged, reported in the popup, and never leave a download stuck in progress.
- A download that hit an unexpected error is always marked as failed with a reason, instead of staying in progress.

## [0.3.11] - 2026-11-29

### Changed
- The download manager popup and the settings page sidebar show the extension's full name, "Reddit Media Downloader", instead of just "Media Downloader".

## [0.3.10] - 2026-11-29

### Fixed
- Since 0.3.9 the hover button could sit on top of the post's title, because on some posts Reddit's media container reaches up behind the title. The button now anchors to the frame the picture is shown in: in a gallery that's the slide, which has the same size for every picture, so the button still doesn't move when you press next. It is also never placed over the title.
- The button kept its place while a gallery slide is moving, instead of following the slide.

### Changed
- A slightly larger gap (12 px) between the button and the top and side edges of the media, so it never looks stuck to an edge.

## [0.3.9] - 2026-11-29

### Changed
- The hover button now sits in the corner of the space the media is shown in, instead of following the corner of the picture itself. In a gallery, pictures of different sizes and shapes no longer make it jump or glide around when you press next: it stays in the same place for every slide. The "Button position" setting still chooses the top-left or top-right corner.

## [0.3.8] - 2026-11-29

### Added
- A **"Star project on GitHub"** button in the settings sidebar, under "Made by BadJuice". It links to the project's repository.
- A "Built with Claude Code · GPL-2.0" line under the credits.
- The project's GitHub page as the extension's homepage, shown on the browser's extensions page.
- GPL-2.0 licence, plus "Why AI was used" and "Credits & licence" sections in the README.

### Changed
- "BadJuice" in the credits is now the link to the GitHub profile.
- Version bumped from 0.3.7 to 0.3.8.

### Removed
- The separate "GitHub" link in the credits. The name now links to the profile, and the star button links to the project.

## [0.3.7] - 2026-11-29

### Changed
- The popup updates its lists row by row instead of redrawing everything whenever anything changes. Progress bars glide to their new value, and rows that didn't change stay untouched; for example, a button you're hovering no longer flickers.
- All "waiting" bars in the popup move in sync.
- Version bumped from 0.3.6 to 0.3.7.

### Fixed
- The animated "Preparing" bar in the popup's In progress tab twitched and jumped back to the start while waiting. Every progress update (several per second, from any download) redrew the whole list and restarted the animation.

## [0.3.6] - 2026-11-29

### Added
- **"Always hide"** option for the browser's download bubble. The bubble then stays closed for every download while the extension is enabled, and is never switched back on in between. Downloads are still listed in the browser's downloads page (Ctrl+J).
- If the browser refuses to hide its download bubble, the settings page now shows the browser's error under the option and suggests turning off "Show downloads when they're done" in the browser's download settings instead.

### Changed
- The "Don't pop up the browser's download bubble" switch is now a three-way choice under Behaviour, **Browser's download bubble**: "While saving" (default, same as before), "Always hide" and "Show". Each choice explains itself on hover. Turning the old switch off carries over as "Show".
- In "While saving" mode the bubble comes back 4 seconds after the last download finishes, up from 2.5 seconds.
- Changing the option takes effect immediately, without waiting for the next download.
- The bubble is only switched back on when the extension had hidden it, instead of on every background restart.
- Version bumped from 0.3.5 to 0.3.6.

## [0.3.5] - 2026-11-29

### Added
- Icons on the change-type badges in the changelog and its legend: plus for Added, arrows for Changed, minus for Removed, wrench for Fixed.
- Every changelog entry starts with its type's icon in that type's colour instead of a grey bullet, so you can see what kind of change it is without looking back at the badge.
- Each group of entries has a coloured left edge and a light tint in its type's colour.

### Changed
- Version bumped from 0.3.4 to 0.3.5.

## [0.3.4] - 2026-11-29

### Added
- The History page is split into days ("Today", "Yesterday", then the date), each with a header showing how many files were saved that day.
- Clicking a day's header collapses or expands it, and collapsed days stay collapsed the next time you open the page.
- Files saved from the same post are grouped into one **stack**: a layered thumbnail with a "×N" count, the post title, the subreddit, the number of files and, for mixed posts, a breakdown such as "2 videos, 3 images".
- Clicking a stack (or its arrow) expands it to list each file with its own thumbnail, file name, position in the post, "Show in folder" and "Forget" buttons. The stack's own buttons open the folder and forget every file from that post.
- A type tag (Video, GIF, Image, or Mixed for stacks) drawn on top of every thumbnail, on the History page and in the popup.

### Changed
- "Show more" on the History page now loads 100 more posts at a time, counting posts instead of single files, and ignores collapsed days.
- Popup thumbnails show the type tag in place of the short "VID / GIF / IMG" text that only appeared when there was no preview image.
- Version bumped from 0.3.3 to 0.3.4.

### Removed
- The "Forget all" button and its confirmation from the popup's Done tab. Forgetting everything is now done only from the History page. The popup keeps "Clear list" and the per-item forget button.
- The coloured strip along the bottom of History thumbnails, replaced by the type tag.
- The "Export" button on the History page.

## [0.3.3] - 2026-11-29

### Added
- New setting under Behaviour, **"Don't pop up the browser's download bubble"** (on by default). While the extension is saving files, the browser's own downloads popup no longer opens after every finished file; progress is in the extension's popup instead. It turns back on 2.5 seconds after the last of the extension's downloads finishes, so a gallery doesn't make it flash between files.
- The `downloads.ui` permission, which the browser requires for hiding its download bubble.

### Changed
- Version bumped from 0.3.2 to 0.3.3.

## [0.3.2] - 2026-11-29

### Added
- **"Clear list"** in the popup's Done tab, and a ✕ button on each done item. These only tidy the popup's list: the items still count as downloaded, so they won't be downloaded twice, and they stay on the History page. Downloading an item again puts it back in the list.
- Downloads that were still running when the extension's background worker restarted are picked up again and keep showing progress. If the browser download is already gone, the item moves to Failed instead of hanging in "In progress" forever.

### Changed
- In the popup, clearing the list and forgetting downloads are now separate actions. Grey "Clear list" / ✕ buttons only hide items from the list. Red trash buttons forget items, so they can be downloaded again, and forgetting all still asks for confirmation (the prompt points to "Clear list" for anyone who only wants to tidy up).
- The popup's Failed tab "Clear" button is now a grey "Clear list" button, because it only removes entries from the list.
- The History page's "Clear all" button is renamed "Forget all", with a tooltip explaining what it does.
- The Done tab's empty message explains that cleared items are still remembered.
- Each download now records which browser download it belongs to, so its state can be followed outside the extension.
- Version bumped from 0.3.1 to 0.3.2.

### Removed
- The download count next to "History" in the settings sidebar.

### Fixed
- Resuming a failed download from the browser's own download list (Ctrl+J) didn't update the popup. The item now moves from Failed back to In progress with live progress, then to Done when it finishes, and counts as downloaded again.

## [0.3.1] - 2026-11-29

### Changed
- The popup's settings button is now a labelled "Open Settings" button instead of an icon-only one.
- When the popup's Done list is longer than 40 items, it shows "Showing the latest 40 of N" instead of a link to the History page.
- The popup's quick toggles are centred in the footer.
- The History page's "Saved in total" counter is now orange, to stand apart from the Images counter.
- Version bumped from 0.3.0 to 0.3.1.

### Removed
- The History and What's new buttons in the popup header. Both stay available from the settings page's sidebar.
- The "All settings →" link in the popup footer, which duplicated "Open Settings".
- The "This week" counter on the History page.

### Fixed
- Clicking "Clear" and then "Cancel" didn't close the confirmation prompt, in the popup and on the History page.
- On the History page, "Show more" stayed visible when a filter or search left only a few results, and also after clicking it.
- The popup could show its empty-state message on top of a non-empty list.
- Cause of all three: the components' own layout styles overrode the `hidden` flag. Hidden elements now always stay hidden on every extension page.

## [0.3.0] - 2026-11-29

### Added
- **Download manager popup**: clicking the toolbar icon now opens a popup with three tabs: **In progress** (blue), **Failed** (red) and **Done** (green), each with a live count.
- In progress: thumbnail, post title, subreddit, media type and gallery position, a live progress bar with percentage or stage ("Merging", "Contacting RedGIFs"…), and a cancel button per item.
- "Cancel all" for everything in progress.
- Failed: each item shows the reason it failed, with a **Retry** button and a button to remove it from the list.
- "Retry all" and "Clear" for the failed list.
- Failed downloads are remembered across browser restarts and can be retried from the popup without the Reddit tab open. Retries keep the original file name and gallery number.
- Done: the 40 most recent downloads with "Show in folder" and "Forget" buttons, search, "Clear" (with confirmation), and a link to the full history.
- The popup opens on the most relevant tab: In progress if something is downloading, otherwise Failed if something failed, otherwise Done.
- The In progress tab's dot blinks while downloads are running.
- Friendly empty states for each tab.
- Quick toggles in the popup footer for "Hover button" and "Skip duplicates", plus buttons for the full history, what's new and all settings.
- Thumbnails for every download, including single videos, images and RedGIFs posts (taken from the post's preview).
- The download history records when each download finished.
- **History page** on the settings page: totals for everything saved, videos, GIFs, images and this week. Thumbnails, "r/subreddit · type · time ago · file name" for each entry, filters for Videos / GIFs / Images, and "Show in folder" and "Forget" buttons on every row.
- Sidebar navigation on the settings page with separate **Settings**, **History** and **What's new** pages, plus a history count in the sidebar. The popup links straight to each page.
- Colour coding across the extension: blue for files and folders, violet for duplicates, orange for behaviour and main actions, teal for history, pink for what's new, green for done or success, red for failed or destructive actions. Videos, GIFs and images have their own colours (blue, pink, teal).
- Settings sections now have a coloured icon, coloured title, short description and a coloured top edge. Toggles, inputs, token chips and the preview box pick up their section's colour.
- Coloured buttons by purpose: orange for main actions (Retry), blue for informational ones (Export, Show in folder), red for destructive ones (Clear, Forget, Cancel), grey for neutral ones.
- Legend of the Added / Changed / Removed / Fixed badges at the top of the changelog.
- A shared theme stylesheet for the settings page and popup, with light and dark variants.

### Changed
- The toolbar icon opens the popup instead of the settings page.
- History and the changelog moved off the settings page into their own pages, so the settings page only has settings.
- The changelog shows every version as its own card, with the installed version highlighted, instead of hiding older versions behind a button.
- The credits ("Made by BadJuice" and the GitHub link) moved into the sidebar.
- Reddit tabs clear an item's red "failed" state when it's retried or cleared from the popup.
- On narrow windows, the settings sidebar turns into a top bar.
- Version bumped from 0.2.1 to 0.3.0.

### Removed
- The "Show older versions" button in the changelog.
- Opening the settings page directly from the toolbar icon. Use the popup's settings button instead.

## [0.2.1] - 2026-11-29

### Changed
- The hover button now sits on the top-left corner (or top-right, per the setting) of the picture currently on screen, in galleries as well as single posts.
- While a gallery slides to the next or previous item, the button holds still. Once the new picture has settled, it glides to that picture's corner in about 0.2 seconds.
- The visible media area is now clipped to the post card, so off-screen gallery slides can't pull the button or the hover area outside the post.
- Version bumped from 0.2.0 to 0.2.1.

### Removed
- Gallery anchoring to the area every image would cover if stretched to fill the gallery, along with its fallback of pinning the first position for the whole hover.

### Fixed
- On galleries the hover button could sit beside the picture instead of on it, because Reddit doesn't always stretch smaller images to fill the gallery.
- If the picture was briefly mostly hidden, the hover button fell back to the corner of the whole media box, outside the image.

## [0.2.0] - 2026-11-29

### Added
- **Media grid**: on posts with more than one item, a new "⋯" button opens a grid with a thumbnail of every item (1 to 20+), numbered in gallery order. It opens on hover and also on click, and stays open while the pointer is over the button or the grid.
- Grid cells show each item's status: a white number for not downloaded yet, a green number, green outline and check badge for downloaded, a red number, red outline and cross badge for failed, and a dimmed thumbnail with a progress ring while downloading.
- Click a grid cell to download that item, retry it if it failed, or show it in its folder if it's already saved.
- The item currently shown in the gallery is outlined in the grid.
- Grid header with the item count and a live summary ("3 saved · 1 failed · 2 to go").
- Each grid cell has a tooltip with its number, media type and status (including the failure reason).
- The grid adapts to the number of items: up to 4 in one row, then 3, 4 or 5 columns, with slightly smaller cells for big galleries. It opens below the button, or above it when there's no room below.
- Animations: the grid opens with a small scale-and-fade and its cells appear one after another. A finished item's check badge pops in with a green pulse, and a failed item shakes, both in the grid and on the hover button.
- Placeholder icon in grid cells when Reddit provides no thumbnail.
- **Folder structure options** on the settings page: by subreddit (as before), by user (`u_name`), by media type (Videos / GIFs / Images), all in one folder, or a fully custom pattern.
- Explanations on hover for each folder structure option, with an example path.
- Explanations on hover for every file name token.
- New `{type}` token (Videos, GIFs or Images) for custom patterns.
- Gallery items now carry their size and a thumbnail from Reddit's data.

### Changed
- Failed downloads stay marked as failed (red) until retried, instead of resetting after 6 seconds. Clicking the item, its grid cell or "All" retries it.
- "All" now retries failed items along with downloading the ones not saved yet, and its tooltip says so.
- On galleries, the hover button is anchored to the area every image covers when fitted into the gallery, so it doesn't move when swiping to the next or previous item. If the images are too different in shape, it keeps its first position for as long as you hover the post. (Replaced in 0.2.1.)
- The hover button's labels have a fixed width, so the button no longer changes size while swiping (`2/5` → `10/20`) or while progress ticks.
- The hover button and grid are slightly more transparent.
- When every gallery item is saved, the "All" button shows a check and "All" instead of "All saved".
- The file name box on the settings page now holds only the file name, and the folder comes from the folder structure choice. With "Custom" it holds the whole path, as before.
- Switching to "Custom" starts from the structure currently in use, so nothing changes until you edit it.
- If you had customised the file name pattern in an earlier version, it is kept and the setting switches to "Custom" automatically.
- Posts by deleted accounts go into a `u_unknown` folder when sorting by user.
- Version bumped from 0.1.1 to 0.2.0.

### Removed
- The "Animated gallery images: GIF / MP4" setting. Animated items are now always saved in their original format (see Fixed).
- The gallery "All" button's "· N new" suffix. The grid shows that information now.

### Fixed
- Animated gallery items could be converted: an uploaded GIF saved as MP4, or an uploaded MP4 saved as GIF. Reddit records the original type of each item, and that original format is now always downloaded. The other format is only used as a fallback if the original isn't available.
- Animated gallery items that were originally MP4 were labelled "GIF". They are now labelled "Video".
- The hover button jumped when swiping between gallery images of different shapes.

## [0.1.1] - 2026-11-29

### Added
- "What's new" section on the settings page, which reads this changelog from inside the extension.
- Colour-coded **Added**, **Changed**, **Removed** and **Fixed** badges for each group of changes in the changelog view.
- "Installed" tag on the changelog entry that matches the installed version.
- Older versions in the changelog are collapsed behind a "Show older versions" button.
- Installed version number shown at the top of the changelog section.
- Credits footer on the settings page: "Made by BadJuice", with a link to BadJuice's GitHub profile.
- `CHANGELOG.md` in the project.
- Gallery images now get a list of possible file addresses instead of one: the format Reddit uses for the image's source, the file type Reddit lists, then `.jpg`, `.png`, `.webp` and `.gif`, and finally Reddit's full-size source image.
- Before downloading, the extension checks the possible addresses one by one (a quick header request, falling back to fetching a single byte) and uses the first one that really exists. Web pages returned in place of an image are rejected.
- Failed post lookups are logged to the page's DevTools console with an `[RMD]` prefix.

### Changed
- The hover button now appears straight away on every post that has media, with a spinner inside it while the post's details load.
- The loading button is a compact round button showing only the spinner.
- The hover button is now anchored to the picture actually on screen, not Reddit's media container. It skips the blurred backdrop image, allows for black letterbox bars on videos and images, and stays within the visible part of the media when it is cropped or scrolled.
- The visible picture is re-detected every 300 ms, so the button follows gallery swipes and layout changes.
- The hover button is positioned before it fades in.
- Post details are looked up through `/comments/<id>.json` first, then `/api/info.json`, then the full `www.reddit.com` address.
- Error messages now name the address that failed: post lookups, video and audio streams, RedGIFs API calls (with the RedGIFs ID) and failed downloads.
- The saved file's extension follows the address that actually worked (for example `.png` instead of `.jpg`), and the download history records the real file name.
- Animated gallery items keep both the GIF and MP4 versions as options. The "Animated gallery images" setting decides which one is tried first.
- Version bumped from 0.1.0 to 0.1.1.

### Removed
- Delayed display of the hover button on link and text posts. The loading spinner handles that case now.
- The "Save" text that appeared next to the spinner while a post was loading.

### Fixed
- Some gallery images failed with "HTTP 404" in the notice and "file wasn't available on site" in the downloads list, because the guessed file extension was wrong.
- A failed attempt no longer leaves a failed entry in the browser's downloads list, because addresses are checked before downloading.
- The hover button could sit outside the media, over Reddit's blurred backdrop or the letterbox bars beside narrow images and videos.
- The hover button could flash in the top-left corner of the window for one frame before moving into place.
- The loading button said "Save" while it was still loading.

## [0.1.0] - 2026-11-29

First version.

### Added
- **Reddit videos with sound.** Reddit stores the picture and the sound as separate files. The extension downloads both and merges them into one MP4 in the browser, without re-encoding and without ffmpeg.
- Built-in MP4 merger that handles both regular MP4 files and the fragmented DASH/CMAF files Reddit streams. It keeps edit lists (audio priming), lines up tracks that start at different times, interleaves audio and video in half-second chunks, and puts the index at the start of the file so it plays immediately.
- Best video quality is picked from Reddit's stream description (highest resolution, then highest bitrate), along with the best audio.
- If Reddit's stream description can't be read, the extension falls back to the video's direct address and the usual audio file names.
- Videos without sound (and Reddit's GIF-style videos) are saved without looking for audio.
- If merging fails, the video is still saved without sound and the notice says so.
- **RedGIFs** downloads in HD through the RedGIFs API, with a temporary access token that is cached and renewed automatically.
- Images and GIFs from `i.redd.it`, `i.imgur.com` and other direct image links.
- Imgur `.gifv` links are saved as `.mp4`.
- Images embedded inside text posts are treated like a gallery.
- Crossposts are traced back to the original post's media.
- Reddit's own MP4 copy of external GIF links is used when nothing else is available.
- **Galleries:** download the item being viewed, or every item in the post.
- **Hover button** over a post's media: shows the media type (Video, GIF, Image), or `2/5` and `All 5` on galleries, and follows the current gallery item as you swipe.
- The hover button shows live progress as a ring with a percentage, "Merging" while audio and video are joined, a green check when finished, and an error icon with the reason on failure.
- Clicking a saved item's check mark opens the file in its folder.
- The gallery "All" button shows how many items are new ("All 5 · 2 new") or "All saved".
- **Right-click menu** on media: "Download video / GIF / image", "Download this image (2 of 5)" and "Download all 5 items from this post". Labels note when something is already saved.
- The right-click entries also work inside RedGIFs players embedded in Reddit. The file is still named after the Reddit post.
- RedGIFs pages opened directly also get the right-click entry. Their progress shows as a badge on the toolbar icon.
- **Notices** in the bottom-left corner: progress bar, result summary, and "Show in folder", "Download again" and "Retry" buttons. They pause while hovered and are styled so Reddit's own styles can't affect them.
- **No duplicates:** every saved item is remembered by its media ID, so the same file posted in several places counts as one. A duplicate is skipped with an "Already downloaded" notice that offers "Show in folder" and "Download again".
- Option to allow downloading again when the saved file has been deleted from disk.
- The same item can't be downloaded twice at the same time.
- Saved marks update live across all open Reddit tabs and the settings page.
- **Settings page** (opened from the toolbar icon): folder inside Downloads, file name pattern with clickable tokens (`{subreddit}`, `{title}`, `{id}`, `{author}`, `{date}`, `{time}`, `{index}`, `{mediaid}`) and a live preview, duplicate options, hover button on/off, button corner, GIF or MP4 for animated gallery items, and "Ask where to save". Changes save automatically.
- Default file names start with the post date so they sort chronologically: `Reddit/{subreddit}/{date}_{title}_{id}`. Items in multi-item posts get `_01`, `_02` and so on.
- File names are cleaned for Windows: invalid characters and reserved names such as `CON` are handled, and long titles are shortened.
- **Download history** on the settings page: search, open the original post, forget single entries, clear all (with confirmation) and export to JSON.
- Light and dark themes on the settings page, following the system setting.
- Support for old.reddit.com posts.
- Extension icons, and a script that generates them (`tools/gen-icons.js`).
- README with installation steps and an overview of the code.
- Git repository with `.gitignore` and `.gitattributes`.

### Changed
- Download progress messages from the background page are limited to one every 150 ms, so long downloads don't flood the extension with updates.
- While developing, link and text posts waited for their post details before showing the hover button, to avoid it flashing on posts with nothing to download. This was replaced in 0.1.1.

### Fixed
- Merged videos built from fragmented (DASH/CMAF) files started about 0.07 seconds late, because the delay caused by B-frames wasn't trimmed.
- After that fix, the video track ended about 0.03 seconds early. The track length is now correct.
- Imgur `.gifv` links were saved as `.gif` instead of `.mp4`.
- Websites can stop the browser's right-click menu from opening on their media. The extension now keeps it available over Reddit media and inside embedded RedGIFs players. Shift+right-click still gives the page's own behaviour.
- The right-click entry could stay visible on RedGIFs pages that aren't a video player.
