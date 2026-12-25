# Less memory with many tabs

Status: approved on 2026-12-25.

## Why

With many tabs open, the browser gets heavy. The extension runs in every frame of every tab, and each of these costs
memory, also where there is no video.

Measured on 2026-12-25 in headless Edge (JavaScript memory of a page after it was cleaned up):

| | No frames in the page | 40 frames in the page |
|---|---|---|
| Without the extension | 0.4 MB | 7.8 MB |
| Now | + 0.2 MB | + 8.0 MB |
| With an almost empty script instead | + 0.2 MB | + 7.5 MB |

So the length of the scripts hardly matters. What counts is in how many frames they are.

## Goal

- The scripts are in the main page, and in a frame only if a video was found there.
- The page with 40 frames needs at most 0.5 MB more than without the extension, also after the popup was opened.
- The buttons on videos, YouTube, the right-click menu in the main page and the popup work as before.

Not a goal: making the pages themselves smaller, putting tabs to sleep, or shorter scripts.

## Approaches

1. **Main page, and frames with a video.** Saves almost everything. The right-click menu no longer knows torrents and links to
   YouTube videos inside frames without a video. **Chosen by the user.**
2. **Only tabs with a video.** Saves the most, but the menu could not know torrents before it opens.
3. **Only clean up.** Hardly saves memory.

## Design

- `manifest.json`: `all_frames` becomes `false`.
- Players of YouTube inside other pages always have a video: a second entry in `manifest.json` names their addresses.
- `background.js`: when a video link is seen for a frame other than the main one, the scripts are put into that frame half a second later.
  Scripts that are there already do nothing. Subtitles and interfaces alone are no reason.
- **Scan again**, which also runs when the popup opens, reads the frames from inside the page (`world: "MAIN"`), as this needs no
  space of its own. Then only the main page and frames with a video get the scripts.
- After an installation or update, open tabs get the scripts in the main page only. A video in a frame gets its button
  with the next link that is found there, after **Scan again**, or when the page is loaded again.
- The menu becomes grey when the pointer goes into a frame without scripts.
- Cleaning up:
  - Scripts of an older version take away all that they listen to. Now `menu.js` never does, and `overlay.js` leaves three.
  - `menu.js` and `overlay.js` let go of the elements under the pointer when the page goes into the background. (Not when the pointer
    leaves the page: it also does so for the right-click menu, which needs them.)
  - What is remembered of a Facebook page goes away with its tab.

## Checks

- Tests first, for: which frames get the scripts, that a frame without a video gets none, an update, and scanning again.
- In Edge: the measurement above again, before and after the popup was opened; a video in a frame of another site; a YouTube player inside another page;
  the picture button on YouTube; the menu on a torrent link and over a frame.

## What it does not solve

30 tabs with 10 frames each: from about 60 MB to about 6 MB. This is calculated, not measured. If the pages themselves need the most, only fewer
active tabs help.

## Result

Measured in the same way: the page with 40 frames needs 0.33 MB more than without the extension, and 0.34 MB after the popup was opened.
After an update nothing of the old scripts listens any more, but the browser keeps about 0.2 MB for them in each open main page until it is loaded again.
