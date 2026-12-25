# Stream Player Link Finder

A Chrome extension that lists the video links a page plays, with their subtitles, to copy them into Stream Player. Works in
other browsers based on Chromium, too.

## Install

1. Download `stream-player-extension-<version>.zip` from the latest release and unpack it. Keep the folder: Chrome loads
   the extension from there.
2. Open `chrome://extensions` and switch on **Developer mode**.
3. Choose **Load unpacked** and select the unpacked folder. From a copy of this repository, select `extension`.

To update, replace the files in the folder and press the reload button of the extension.

## Use

1. Open the page, start the video and switch on the subtitles you want. The icon shows how many links were found.
2. Click the icon and choose **Open in app** for the first link. The best one is on top. **Copy link** does the same by
   hand: paste the link into Stream Player. Both are marked on the link afterwards.
3. The subtitles appear with the video; choose others in the **Subtitles** menu.

**With subtitles** names what is part of the link: the subtitles of the HLS playlist and the files (`.vtt`, `.srt`,
`.ass`) that the page loaded. They and the title are behind a `#stream-player` in the link, which is never sent to a
server and which other players ignore. **Subtitles** has their own links.

**Data interfaces** lists the JSON that the page loaded. **Copy scan** gives a command that writes a
platform pack from it, to browse the site inside the app. The command needs the source code of the app.

For YouTube, also when it is part of another page, the link is that of the video page. The app finds the video and its
captions from there.

**On the page:** each video whose link is known has its own button with **Open in app** and **Copy**. It hides while the
video plays and the pointer rests. ✕ is for a video that was taken for the wrong one: the button does not come back there.
**Skipped videos** in the list brings it back.

**Open in app** uses links that begin with `stream-player://`. On macOS they work once a `Stream Player.app`
that knows them is installed (built after version 0.2.0 was released); the browser asks before it opens the app. Other systems need **Copy link**.

On Facebook the link of the video is read from the page. If the page does not contain it, picture and sound, which
Facebook sends apart, are put into one link that the app joins. **Scan again** looks at the page anew without loading
it again, also for videos from before the extension was installed.

## What it does not do

- Protected (DRM) videos and DASH streams are shown but cannot be played.
- Some sites send picture and sound as two files. Except for Facebook, each plays alone.
- Subtitles that a page loads in a format of its own (such as JSON) or that are part of the picture are not found.
- Some sites only answer their own page. The extension says so; it does not get around it.
- Advertisements that a page shows around its video stay behind. Those that are part of the stream do not.

The links stay in the memory of the browser until the tab closes. When you use one, the extension remembers for this
site what kind of link it was, its server and the pattern of its file name, and puts similar links first the next time.
The address itself is not kept, nothing is kept in private windows, and **Remembered sites** deletes it. For a video skipped with ✕,
its number, or the path of the page and its place there, is kept until **Show again**. When the list opens or a page shows a video, the extension
loads the playlists, and the first 64 KB of the files and subtitles in it, once, without cookies, to see what they are. It sends nothing anywhere else.

## Development

```sh
node --test test/links.test.mjs    # tests
scripts/package.sh                 # dist/stream-player-extension-<version>.zip
```

## License

[BSD-2-Clause](LICENSE)
