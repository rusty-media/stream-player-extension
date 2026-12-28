# How the extension works

For whoever changes the code. How to use it is in [README.md](../README.md), how to release it in [release.md](release.md), and why some
parts are as they are in [superpowers/specs](superpowers/specs). Keep this file true: it changes together with the code.

## The files

Plain JavaScript modules for Manifest V3, without a build step or dependencies.

| File in `extension/` | Runs in | Does |
| --- | --- | --- |
| `background.js` | service worker | Notes the videos that tabs load, answers all messages, puts scripts into frames, menu of the right mouse button |
| `find.js` | worker and popup | Looks at the noted links and makes the list of videos of a tab (`findVideos`) |
| `links.js` | worker and popup | Everything about addresses, playlists and matching. No browser APIs except in `readFacebookPage` and `readAsPage`, so it is easy to test |
| `overlay.js` | page | The button on each video, and its ⋮ menu |
| `menu.js` | page | What is under the mouse, for the menu of the right mouse button |
| `torrent.js` | worker | Torrents and buttons that were chosen with the right mouse button |
| `popup.html`, `popup.js`, `popup.css` | popup | The list, the account, the choice of a device, settings per site |
| `send.js` | worker | Sending to a device and the watch list: the steps and their state |
| `drive.js` | worker | Sign-in with Google, the hidden folder in Drive, what is kept in IndexedDB |
| `sync.js` | worker | The format of the files in Drive and their encryption, the same as `src/sync` of the app |
| `update.js` | popup | Whether there is a newer release |

## From a request to a button

1. `background.js` sees every answer (`webRequest.onHeadersReceived`). `classify` in `links.js` says what it is: `hls`, `dash`, `file`, `part` (one
   file of a Facebook video), `subtitle`, `api` or nothing.
2. `note` writes it into `storage.session` under `tab-<id>`, one change after the other (`enqueue`). A new link sends `changed` to the tab.
3. `overlay.js` looks at the `<video>` elements of its frame (`look`) and asks the worker with `match` which link each one plays.
4. `findVideos` loads each noted playlist or the first 64 KB of a file once (`inspect`, kept for 10 minutes). If a server refuses that with 401 or
   403, the frame that loaded the link asks (`readAsPage`), as some servers only answer their own site. Then it joins picture and sound that come
   apart, adds the subtitles and sorts.
5. `matchVideo` finds the link of a `<video>`: by its address, else its number (`id`), else its length (the nearest one), else the best link that is left, and
   that only for the largest video of the page. If it is not certain, there is no button.
6. The button opens `stream-player://open?url=<link>`. The link carries title, subtitles, sound, the site of the page
   (`referer`, from `initiator` of the request) and the whole address of the tab (`page`) behind `#stream-player`. The app names only the site
   to the server and shows the address in its information window.
7. Once no window of the browser is in front, the worker sends `pause`. `overlay.js` stops the videos and keeps those of the main page stopped until
   the person clicks, scrolls or types there, or is back for 3 seconds: Facebook plays on by itself when its page is seen again.

What makes `overlay.js` look again, 0.3 seconds later:

- `changed` from the worker: a new link was noted, or the page was scanned again;
- the events `loadedmetadata`, `durationchange`, `emptied` and `play` of a video;
- `changed`, too, when the address of the tab changes, and when its title changes within 10 seconds after that;
- every 0.7 seconds, if the videos of the page differ from the last time (`state`).

`rescan` (the popup) also reads what the page loaded before the extension was there.

### Swiping: a new address without a new page

Short videos and many other pages only change the address (`history.pushState`) and go on. Then the links of the videos before are still noted,
and some pages already load the next one. So `chrome.tabs.onUpdated` notes when the person moved on (`moves` in `tab-<id>`: the last
two times), and each link that a button got is kept with its page and the `src` of its video (`shown-<id>`). Where only a guess is left,
`unused` in `links.js` takes what this video or page already had, else the only link that is not from an earlier video, else none.
A player that shows the next video with the same `src` and without a known length keeps the old link.

## Where the scripts are

Every frame with a script costs memory. `overlay.js` and `menu.js` are in the main page and in YouTube embeds by the manifest, and in other
frames once they load a video (`enter`). Both can be put in twice without harm, and stop when the extension was updated.

## Messages

| From | Message | Answer |
| --- | --- | --- |
| page | `match`, `open`, `copied`, `menuState` | the link of each video; the others have none |
| page | `videoDevices`, `videoSend` | names of the devices; what became of the link |
| popup | `rescan`, `opened` | none |
| popup only | `sendState`, `sendSignIn`, `sendCode`, `sendLink`, `sendForget` | the state of sending (`state` in `send.js`) |
| worker to page | `changed`, `pause`, `menuVideo`, `torrentLinks`, `torrentClick`, `menuNone` | |

`fromPopup` guards the messages of sending. A page gets at most the names of the devices, and names a video, never a link of its own to send.

## What is stored

| Where | Name | What |
| --- | --- | --- |
| `storage.session` | `tab-<id>` | links of a tab: at most 40 videos, 40 interfaces, 40 subtitles; new with each page load; `page` and `moves` after a swipe |
| | `shown-<id>` | the last 60 links that buttons of the tab got, with page and `src`: on Facebook, videos push each other out of `tab-<id>` |
| | `used` | the last 200 links that were opened, copied or sent |
| | `token` | access to Drive, for an hour. Never anywhere else |
| | `sendWaiting`, `sendResult` | the link that waits for a code or a device; what became of the last one |
| `storage.local` | `site:<host>` | what kind of link was used there, without the address |
| | `skip:<host>` | videos without a button |
| | `update` | the latest release and when GitHub was asked |
| IndexedDB `send` | `account`, `photo`, `key`, `devices`, `last` | the sign-in. The key cannot be exported |

`storage.session` holds 10 MB for all tabs together. When it is full, nothing new can be stored and no page gets a button, so notes about a
tab are only written with `keep`, which makes room at 8 MB: first closed tabs, then those that found nothing new for the longest time.

## Sites

- **YouTube:** the link is the page itself; the app does the rest. The number comes from the address of the page or of the picture under the mouse.
  Nothing else that YouTube loads is taken (`classify`). The package for the store has none of this: `package.sh --store` leaves out the lines between
  `// Not in the store: begin` and `// Not in the store: end` and the entry for embeds in the manifest. The rest must work without them.
- **Facebook:** picture and sound are separate files in pieces; `efg` in their address names the video, its length and its kind (`facebookFile`,
  `joinParts`). Whole files are only in the data of a page that was loaded, not of videos that come while scrolling (`readFacebookPage`, kept for 30 seconds).
  The start of the next videos is loaded, too. Where the address names one video (`/reel/`, `/videos/`, `?v=`), the popup and the number on the icon
  leave out the others (`pageVideos`); the number is the `video_id` in `efg`, but whole files often have none and get it from the data of the page.
- **Bilibili and others with two MP4 files:** joined if they are of the same length (`joinTracks`). `bilivideo.com` answers 403 without the site
  of the page. Its copies on `akamaized.net` answer everybody with what they have at the time, and 403 for the rest.

These rules may move to a repository of their own later.

## What must stay true

- The token is only in `storage.session`, the sync code is never stored, and the scope is only `drive.appdata`.
- No links, tokens or codes in the log.
- "Open in app", "Copy" and the form of the link do not change: the app reads them.
- A wrong link is worse than no button.
- Private windows leave nothing in `storage.local`.

## Tests

`node --test test/*.test.mjs`. `send.test.mjs` runs the real `background.js` with a pretended browser, `links.test.mjs` the rules for links,
`sync.test.mjs` the encryption with the vectors of the app, `torrent.test.mjs`, `release.test.mjs` and `update.test.mjs` the rest.
`overlay.js`, `menu.js` and `popup.js` have no tests of their own: try them in a browser.
