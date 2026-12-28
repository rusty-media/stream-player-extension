# Stream Player Link Finder

A Chrome extension that lists the video links a page plays, with their subtitles, to copy them into Stream Player. Works in
other browsers based on Chromium, too.

## Install

1. Download `stream-player-extension-<version>.zip` from the latest release and unpack it. Keep the folder: Chrome loads
   the extension from there.
2. Open `chrome://extensions` and switch on **Developer mode**.
3. Choose **Load unpacked** and select the unpacked folder. From a copy of this repository, select `extension`.

The popup tells when there is a new version. To update, download it, replace the files in the folder and press the reload button of the extension. With version 0.5.0 the extension got a fixed
ID: remove the older one first. **Remembered sites** and **Skipped videos** start empty once.

## Use

1. Open the page, start the video and switch on the subtitles you want. The icon shows how many links were found.
2. Click the icon and choose **Open in app** for the first link. The best one is on top. **Copy link** does the same by
   hand: paste the link into Stream Player. Both are marked on the link afterwards.
3. The subtitles appear with the video; choose others in the **Subtitles** menu.

**Send to a device** opens the link in Stream Player on another computer of yours. **Add to watch list** keeps it for later, for all
your devices. See [Send](#send).

**With subtitles** names what is part of the link: the subtitles of the HLS playlist and the files (`.vtt`, `.srt`,
`.ass`) that the page loaded. They, the title and the address of the page are behind a `#stream-player` in the link, which is never sent to a
server and which other players ignore. Some servers only answer their own site, so the app names it to them, without the rest of the address. **Subtitles** has their own links.

**Data interfaces** lists the JSON that the page loaded. **Copy scan** gives a command that writes a
platform pack from it, to browse the site inside the app. The command needs the source code of the app.

For YouTube, also when it is part of another page, the link is that of the video page. The app finds the video and its
captions from there. In its lists, the picture of a video gets the same button while the mouse is on it.
The version for the Chrome Web Store does nothing on YouTube.

**On the page:** each video whose link is known has its own button with **Open in app** and **Copy**. It hides while the
video plays and the pointer rests. **⋮** opens a menu to send this video to a device
or to add it to the watch list. ✕ is for a video that was taken for the wrong one: the button does not come back there.
**Skipped videos** in the list brings it back.

**Open in app** uses links that begin with `stream-player://`. On macOS they work once a `Stream Player.app`
that knows them is installed (built after version 0.2.0 was released); the browser asks before it opens the app. Other systems need **Copy link**.
When the app comes to the front, the video on the page stops.

On Facebook the link of the video is read from the page. If the page does not contain it, picture and sound, which
Facebook sends apart, are put into one link that the app joins. **Scan again** looks at the page anew without loading
it again, also for videos from before the extension was installed.

## Right-click

Right-click a video that has a button of the extension, a link to a YouTube video, a magnet link, a torrent file or a download button, and choose **Open in Stream Player**.
It is grey where nothing was found. For buttons and download links that only tell where they go when they are clicked, it can be chosen, and
says so if it was nothing. A normal click stays as it is: your usual download program gets the torrent.

- For a button that is no link, the extension clicks it for you and takes the address that the page then wants to open.
- A torrent that needs your sign-in, or whose address does not end in `.torrent`, is loaded with your cookies and becomes a magnet link. Torrents
  of private trackers are left alone then, as those do not allow it.
- Magnet links need a version of the app after 0.3.0.

## Send

There is no server in between: the link goes through your own Google Drive, into a hidden folder that belongs to Stream Player.
It works in Microsoft Edge and Chrome.

1. Turn on sync in the app: **Settings**, **Account**. It needs a version of the app that receives links.
2. Choose **Send to a device** in the extension and sign in with the same Google account. Or sign in first, with the
   picture at the top of the popup. The window of Google closes the popup; if it does not come back, open it again.
3. Enter the sync code once. The app shows it under **Settings**, **Account**, **Show sync code**. The link is sent then.

After that, **Send to…** opens a window with your devices, and a click on one of them sends the link. Devices are offered if they used sync in the last 30 days. A link opens
within seconds, or when the app is started next; after 7 days it is deleted unread.

**Add to watch list** needs the same sign-in and code, but no device: the link stays until you remove it in the app. The
app shows the list from the version on that supports it; until then the links wait in the folder.

What goes where:

- **To your Drive:** the link with its title and subtitles, and the device it is for, encrypted with a key made from the code (AES-256-GCM).
  Google sees the number, names, sizes and times of these files, but not what is in them.
- **To Google:** the sign-in. The extension only gets access to the hidden folder, not to your other files. It asks for your
  e-mail address and picture, to show which account it is and to renew the sign-in for the same one.
- **In the browser:** the key, in a form that cannot be exported; the names of your devices, the one chosen last, the e-mail address and the picture. The code
  itself is not kept. The access to Drive is only in the memory of the browser and ends after an hour. Then it is renewed, which may
  open the window of Google again.
- Pages get none of this. The button on a video is a script of the extension beside the page: it only gets the names of the devices, when you open
  its menu, and only says which video is meant. The extension makes the link itself, and only for videos.

A click on the picture shows the account and **Sign out**. That forgets all of it in this browser. It does not delete what is in Drive, and other devices stay signed in.

## What it does not do

- Protected (DRM) videos and DASH streams are shown but cannot be played.
- To save memory, a frame inside a page is only looked at once it loads a video. Torrents and links to YouTube videos in other frames
  are not known to the right-click menu.
- Some sites send picture and sound as two files. They are put into one link if both are MP4 and of the same length, as on
  Facebook and Bilibili. Others play alone: if the video on the page can be heard, its button
  does not offer the picture without the sound; the list shows it with a warning.
- The link has the quality that the page has loaded. For a better one, choose it in the player of the page first.
- Subtitles that a page loads in a format of its own (such as JSON) or that are part of the picture are not found.
- Some sites only answer their own page. The extension says so; it does not get around it.
- Advertisements that a page shows around its video stay behind. Those that are part of the stream do not.

The links stay in the memory of the browser until the tab closes. When you use one, the extension remembers for this
site what kind of link it was, its server and the pattern of its file name, and puts similar links first the next time.
The address itself is not kept, nothing is kept in private windows, and **Remembered sites** deletes it. For a video skipped with ✕,
its number, or the path of the page and its place there, is kept until **Show again**. When the list opens or a page shows a video, the extension
loads the playlists, the first piece of those in MP4, and the first 64 KB of the files and subtitles in it, once, without cookies, to see what they are. It sends nothing anywhere
else, except with **Send to a device** and **Add to watch list**: then the link goes, encrypted, to your own Drive.

When the popup opens, at most once a day, the extension asks GitHub whether there is a newer version. As with any page, GitHub sees your IP
address; nothing about you or your pages is sent. A copy of this repository and one from the Chrome Web Store do not ask.

## Development

```sh
node --test test/*.test.mjs        # tests
scripts/package.sh                 # dist/stream-player-extension-dev.zip
```

[docs/release.md](docs/release.md) tells how to release, also to the Chrome Web Store.

The files in Drive have the format of the app (`src/sync` there). `test/sync-vectors.json` is the same in both repositories. The `key` in the
manifest is public. It fixes the ID of the extension, which is part of the address that Google sends its answer to.

## License

[BSD-2-Clause](LICENSE)
