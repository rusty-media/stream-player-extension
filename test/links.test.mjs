// node --test test/links.test.mjs
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import {
  playlistInit,
  playlistTracks,
  appLink,
  classify,
  facebookFile,
  facebookVideo,
  fileSeconds,
  guessLanguage,
  isSubtitle,
  isPartial,
  joinTracks,
  joinParts,
  likeness,
  matchVideo,
  pageVideos,
  methodOf,
  openLink,
  playlistSubtitles,
  playlistVariants,
  readFileStart,
  readPlaylist,
  scanCommand,
  siteOf,
  sortStreams,
  subtitlePieces,
  wholeFile,
  wholeSize,
  youtubePage,
} from "../extension/links.js";

const kind = (url, contentType, more = {}) => classify({ url, contentType, type: "xmlhttprequest", ...more });

test("knows streams by address or type, and skips their pieces", () => {
  assert.equal(kind("https://a.test/x/index.m3u8?t=1", "text/plain"), "hls");
  assert.equal(kind("https://a.test/play", "application/vnd.apple.mpegurl; charset=utf-8"), "hls");
  assert.equal(kind("https://a.test/a.mpd", ""), "dash");
  assert.equal(kind("https://a.test/1.ts", "video/mp2t"), null);
  assert.equal(kind("https://a.test/seg", "video/MP2T"), null);
  assert.equal(kind("https://a.test/1.m4s", "video/mp4"), null);
  assert.equal(kind("https://a.test/film.mp4", "video/mp4", { size: 9e7 }), "file");
  assert.equal(kind("https://a.test/hover.mp4", "video/mp4", { size: 9e4 }), null);
  assert.equal(kind("https://a.test/film.mp4", "text/html"), null);
});

test("knows interfaces, but no advertisements or other requests", () => {
  assert.equal(kind("https://a.test/api/films", "application/json; charset=utf-8"), "api");
  assert.equal(kind("https://a.test/api/films", "application/json", { type: "script" }), null);
  assert.equal(kind("https://a.test/api/films", "application/json", { method: "POST" }), null);
  assert.equal(kind("https://ad.doubleclick.net/x.mp4", "video/mp4"), null);
  assert.equal(kind("blob:https://a.test/1", ""), null);
});

test("knows YouTube videos by the address of the page", () => {
  const page = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
  for (const url of [
    "https://www.youtube.com/watch?list=PL1&v=dQw4w9WgXcQ&t=4s",
    "https://youtu.be/dQw4w9WgXcQ?si=a",
    "https://m.youtube.com/shorts/dQw4w9WgXcQ",
    "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?rel=0",
  ]) assert.equal(youtubePage(url), page, url);
  for (const url of ["https://www.youtube.com/", "https://www.youtube.com/watch?v=x", "https://notyoutube.com/watch?v=dQw4w9WgXcQ", "chrome://extensions", undefined])
    assert.equal(youtubePage(url), null, url);
  assert.equal(kind("https://r1.googlevideo.com/videoplayback?x=1", "video/mp4"), null);
});

const facebook = (tag, more = "", asset = 7, bitrate = 1) => {
  const efg = encodeURIComponent(btoa(JSON.stringify({ vencode_tag: tag, xpv_asset_id: asset, duration_s: 74, video_id: 123, bitrate })));
  return `https://video.fsgn2-1.fna.fbcdn.net/o1/v/t2/f2/m69/AbC.mp4?_nc_cat=1&efg=${efg}&oh=00_x&oe=6${more}`;
};

test("takes the whole file of Facebook, also if the address does not tell what it is", () => {
  const piece = "https://video.fsgn2-1.fna.fbcdn.net/o1/v/t2/f2/m69/AbC.mp4?_nc_cat=1&bytestart=0&byteend=300000&oh=00_x";
  const whole = "https://video.fsgn2-1.fna.fbcdn.net/o1/v/t2/f2/m69/AbC.mp4?_nc_cat=1&oh=00_x";
  assert.equal(wholeFile(piece), whole);
  assert.equal(wholeFile(whole), whole);
  assert.equal(wholeFile("https://a.fbcdn.net/x.mp4?bytestart=0&byteend=9"), "https://a.fbcdn.net/x.mp4");
  // Elsewhere they may mean something else.
  for (const url of ["https://a.example/x.mp4?bytestart=0", "https://evilfbcdn.net/x.mp4?bytestart=0", "blob:x", ""]) assert.equal(wholeFile(url), url);
  // The size is only that of the piece.
  assert.equal(kind(piece, "video/mp4", { size: 900 }), "file");
  assert.equal(kind(whole, "video/mp4", { size: 900 }), null);
  // What is no description must not stop the noting.
  assert.equal(facebookFile(`${whole}&efg=${btoa("null")}`), null);
  assert.equal(matchVideo({ src: piece, duration: 60 }, [{ url: whole, kind: "file" }])?.url, whole);
});

test("joins the pieces of Facebook videos", () => {
  const file = facebookFile(facebook("dash_vp9-basic-gen2_720p", "&bytestart=0&byteend=917"));
  assert.equal(file.url, facebook("dash_vp9-basic-gen2_720p"));
  assert.deepEqual([file.part, file.height, file.seconds, file.asset], ["video", 720, 74, "7"]);
  assert.equal(facebookFile("https://a.fbcdn.net/x.mp4?bytestart=0&efg=!"), null);
  assert.equal(kind(facebook("dash_ln_heaac_vbr3_audio", "&bytestart=0&byteend=9"), "video/mp4", { size: 900 }), "part");
  const part = (tag, at, asset) => ({ ...facebookFile(facebook(tag, "", asset)), at });
  const parts = [
    part("dash_h264-basic-gen2_360p", 1),
    part("dash_vp9-basic-gen2_1080p", 2),
    part("dash_h264-basic-gen2_1080p", 3),
    part("dash_av1_2160p", 4),
    part("dash_ln_heaac_vbr3_audio", 5),
    part("dash_ln_heaac_vbr3_audio", 6, 8),
    part("xpv_progressive.FACEBOOK..C3.1080.dash_h264-basic-gen2_1080p", 7, 9),
  ];
  const [joined, whole, ...rest] = joinParts(parts);
  assert.deepEqual([joined.url, joined.audio, joined.at], [parts[2].url, parts[4].url, 5]);
  assert.deepEqual([whole.asset, whole.audio, rest.length], ["9", null, 0]);
  const newer = [[20, 300], [90, 4000], [50, 900]].map(([q, rate]) => facebookFile(facebook(`dash_r2av1-r1gen2vp9_q${q}`, "", 7, rate)));
  assert.equal(joinParts(newer)[0].bitrate, 4000);
  assert.equal(newer[0].id, "123");
});

test("knows which video a Facebook page shows", () => {
  for (const path of ["reel/123?s=1", "watch/?v=123", "facebook/videos/123/", "facebook/videos/some-title/123/"])
    assert.equal(facebookVideo(`https://www.facebook.com/${path}`), "123", path);
  assert.equal(facebookVideo("https://www.facebook.com/"), null);
  assert.equal(facebookVideo("https://notfacebook.com/reel/123"), null);
});

test("a page with one Facebook video leaves out those that are loaded for later", () => {
  const [main, next] = [{ asset: "7", id: "123", at: 1 }, { asset: "8", id: "456", at: 2 }];
  // The whole file does not tell the number.
  const whole = { asset: "7", id: "", at: 3 };
  const other = { url: "https://a.example/x.mp4" };
  assert.deepEqual(pageVideos([main, next, whole, other], "123"), [main, whole, other]);
  // A feed, and a page whose video is not known yet.
  assert.deepEqual(pageVideos([main, next], null), [main, next]);
  assert.deepEqual(pageVideos([main, next], "789"), [main, next]);
});

test("opens the app with the whole link", () => {
  const link = appLink("https://a.test/v.mp4?a=1&b=2", "Phim", [], "https://a.test/a.mp4");
  assert.equal(link, "https://a.test/v.mp4?a=1&b=2#stream-player&title=Phim&audio=https%3A%2F%2Fa.test%2Fa.mp4");
  assert.equal(new URL(openLink(link)).searchParams.get("url"), link);
});

test("the link names the site and the address of the page", () => {
  const link = appLink("https://a.test/v.m4s", "", [], "https://a.test/a.m4s", "https://site.test/", "https://site.test/film?id=1&x=2");
  assert.equal(link, "https://a.test/v.m4s#stream-player&audio=https%3A%2F%2Fa.test%2Fa.m4s&referer=https%3A%2F%2Fsite.test%2F&page=https%3A%2F%2Fsite.test%2Ffilm%3Fid%3D1%26x%3D2");
});

test("knows which link a video on the page plays", () => {
  const film = { kind: "hls", url: "https://a.test/film.m3u8", info: { master: true, seconds: 5400, live: false } };
  const ad = { kind: "hls", url: "https://a.test/ad.m3u8", info: { seconds: 15, live: false } };
  const file = { kind: "file", url: "https://a.test/a.mp4" };
  const live = { kind: "hls", url: "https://a.test/live.m3u8", info: { seconds: 18, live: true } };
  const blob = (duration, main = true) => ({ src: "blob:https://a.test/1", duration, main });
  assert.equal(matchVideo(blob(5401), [ad, film]), film);
  assert.equal(matchVideo(blob(15.2), [film, ad]), ad);
  assert.equal(matchVideo(blob("live"), [film, live]), live);
  // Another length, and nothing that could be it.
  assert.equal(matchVideo(blob(30), [film, ad, live]), null);
  assert.equal(matchVideo(blob(30), [film, file]), file);
  assert.equal(matchVideo(blob(30, false), [film, file]), null);
  assert.equal(matchVideo(blob(5400), [{ ...film, blocked: true }]), null);
  assert.equal(matchVideo({ src: file.url, duration: 9 }, [film, file]), file);
  assert.equal(matchVideo({ src: "https://a.test/new.mp4", duration: 9 }, []).url, "https://a.test/new.mp4");
  const reels = [{ kind: "file", url: "https://x.test/1", id: "1", seconds: 20 }, { kind: "file", url: "https://x.test/2", id: "2", seconds: 20 }];
  assert.equal(matchVideo({ ...blob(20), id: "2" }, reels), reels[1]);
  assert.equal(matchVideo({ ...blob(20), id: "3" }, reels), null);
});

test("lists the qualities of a master playlist", () => {
  const text = "#EXTM3U\r\n#EXT-X-STREAM-INF:BANDWIDTH=1\r\nlow/i.m3u8\r\n#EXT-X-STREAM-INF:BANDWIDTH=2\r\n/hd.m3u8\r\n";
  assert.deepEqual(playlistVariants(text, "https://a.test/x/m.m3u8"), ["https://a.test/x/low/i.m3u8", "https://a.test/hd.m3u8"]);
});

test("takes the whole size from a partial answer", () => {
  assert.equal(wholeSize({ "content-range": "bytes 0-99/5000", "content-length": "100" }), 5000);
  assert.equal(wholeSize({ "content-range": "bytes 0-99/*", "content-length": "100" }), null);
  assert.equal(wholeSize({ "content-length": "100" }), 100);
  assert.equal(wholeSize({}), null);
});

test("reads playlists", () => {
  const master = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=640x360\na\n#EXT-X-STREAM-INF:RESOLUTION=1920x1080\nb";
  assert.deepEqual(readPlaylist(master), { master: true, drm: false, height: 1080 });
  const media = "#EXTM3U\n#EXTINF:10.5,\n1.ts\n#EXTINF:9.5,\n2.ts\n#EXT-X-ENDLIST";
  assert.deepEqual(readPlaylist(media), { master: false, drm: false, seconds: 20, live: false });
  assert.equal(readPlaylist('#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,KEYFORMAT="com.widevine"').drm, true);
  assert.equal(readPlaylist('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="k"').drm, false);
  assert.equal(readPlaylist("<html>"), null);
});

test("finds subtitles, but not lists of preview pictures", () => {
  assert.equal(kind("https://a.test/vi.vtt", "application/octet-stream"), "subtitle");
  assert.equal(kind("https://a.test/sub?id=1", "text/vtt; charset=utf-8"), "subtitle");
  assert.equal(kind("https://a.test/vi.srt", "text/html"), null);
  assert.equal(isSubtitle("WEBVTT\n\n00:01.000 --> 00:02.000\nHello"), true);
  assert.equal(isSubtitle("[Script Info]\nTitle: x"), true);
  assert.equal(isSubtitle("WEBVTT\n\n00:01.000 --> 00:02.000\ns.jpg#xywh=0,0,9,9"), false);
  assert.equal(isSubtitle("WEBVTT\n\n00:01.000 --> 00:02.000\r\nthumbs/1.jpg"), false);
  assert.equal(isSubtitle("<html>"), false);
});

test("reads the subtitles of playlists", () => {
  const base = "https://a.test/x/master.m3u8";
  const master = `#EXTM3U
#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",NAME="Tiếng Việt, đủ",LANGUAGE="vi",URI="vi/i.m3u8?a=1,2"
#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",NAME="Forced",FORCED=YES,LANGUAGE="vi",URI="f.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="English",URI="en.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=1,SUBTITLES="s"
v.m3u8`;
  assert.deepEqual(playlistSubtitles(master, base), [
    { url: "https://a.test/x/vi/i.m3u8?a=1,2", lang: "vi", label: "Tiếng Việt, đủ" },
  ]);
  assert.equal(subtitlePieces(master, base), null);
  assert.deepEqual(subtitlePieces("#EXTM3U\r\n#EXTINF:6,\r\n1.vtt\r\n", base), ["https://a.test/x/1.vtt"]);
  assert.equal(subtitlePieces("#EXTM3U\n#EXTINF:6,\n1.ts\n", base), null);
});

test("guesses the language from the address", () => {
  const all = { "film.vi.srt": "vi", "en-US.vtt": "en", "film_eng.vtt": "en", "s.vtt?lang=vi-VN": "vi", "film.vtt": "", "vie.ass": "vi" };
  for (const [file, lang] of Object.entries(all)) assert.equal(guessLanguage(`https://a.test/${file}`), lang, file);
});

test("puts title and subtitles behind the link", () => {
  const subs = [{ url: "https://a.test/vi.vtt?x=1&y=2", lang: "vi", label: "Tiếng Việt" }, { url: "https://a.test/2.srt" }];
  assert.equal(
    appLink("https://a.test/v.m3u8?t=1", "Phim & hay", subs),
    "https://a.test/v.m3u8?t=1#stream-player&title=Phim%20%26%20hay&sub=https%3A%2F%2Fa.test%2Fvi.vtt%3Fx%3D1%26y%3D2" +
      "&lang=vi&label=Ti%E1%BA%BFng%20Vi%E1%BB%87t&sub=https%3A%2F%2Fa.test%2F2.srt",
  );
  assert.equal(appLink("https://a.test/v.m3u8", "", []), "https://a.test/v.m3u8");
});

test("reads the start of files", () => {
  const read = (s) => readFileStart(new TextEncoder().encode(s));
  assert.deepEqual(read("0000ftypisom moov vide avc1 soun mp4a"), { drm: false, video: true, audio: true });
  assert.deepEqual(read("0000ftypisom moov vide encv sinf"), { drm: true, video: true, audio: false });
  assert.equal(read("0000ftypisom mdat"), null);
  assert.equal(read("webm"), null);
});

test("puts the film before advertisements and what cannot be played", () => {
  const list = [
    { id: "ad", kind: "hls", info: { seconds: 15 } },
    { id: "drm", kind: "hls", info: { master: true, drm: true } },
    { id: "one", kind: "hls", info: { seconds: 5400 } },
    { id: "file", kind: "file", size: 5e8 },
    { id: "all", kind: "hls", info: { master: true } },
  ];
  assert.deepEqual(sortStreams(list).map((s) => s.id), ["all", "one", "file", "ad", "drm"]);
});

test("prefers what was used on the site before", () => {
  assert.equal(siteOf("https://www.phim.test/xem/1"), "phim.test");
  assert.equal(siteOf("chrome://extensions"), null);
  const used = { kind: "file", url: "https://cdn.test/a8f3c1d2e4b5/film-1080.mp4?token=secret" };
  const method = methodOf(used);
  assert.deepEqual(method, { kind: "file", host: "cdn.test", file: "film-*.mp4" });
  const list = [
    { id: "all", kind: "hls", url: "https://b.test/m.m3u8", info: { master: true } },
    { id: "other", kind: "file", url: "https://b.test/x.mp4", size: 9e8 },
    { id: "same", kind: "file", url: "https://cdn.test/b7/film-720.mp4", size: 5e8 },
    { id: "blocked", kind: "file", url: "https://cdn.test/b7/film-721.mp4", blocked: true },
  ];
  assert.deepEqual(sortStreams(list, method).map((s) => s.id), ["same", "other", "all", "blocked"]);
  assert.deepEqual(sortStreams(list).map((s) => s.id), ["all", "other", "same", "blocked"]);
  assert.equal(likeness(list[0], method), 0);
});

test("an address cannot break out of the command", () => {
  const url = "https://a.test/?a='; echo hacked; '$(id)`id`";
  const quoted = scanCommand(url).split(" -- ")[1];
  assert.equal(execFileSync("sh", ["-c", `printf %s ${quoted}`]).toString(), url);
});

const APART = `#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="far",NAME="en",URI="audio/en.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="in",NAME="en"
#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",NAME="en",URI="en.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=2,RESOLUTION=1920x1080,CODECS="avc1.64,mp4a.40.2",AUDIO="far"
video/1080.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=1,AUDIO="in"
video/360.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=1
video/240.m3u8
`;

test("knows which playlists of a master have only the picture or only the sound", () => {
  assert.deepEqual(playlistTracks(APART, "https://a.test/x/master.m3u8"), {
    silent: ["https://a.test/x/video/1080.m3u8"],
    sounds: ["https://a.test/x/audio/en.m3u8"],
  });
  assert.deepEqual(playlistTracks("#EXTM3U\n#EXTINF:4,\na.ts", "https://a.test/"), { silent: [], sounds: [] });
});

test("finds the start of a playlist, which names its tracks", () => {
  assert.equal(playlistInit('#EXTM3U\n#EXT-X-MAP:URI="init.mp4",BYTERANGE="800@0"\n#EXTINF:4,\na.m4s', "https://a.test/v/i.m3u8"), "https://a.test/v/init.mp4");
  assert.equal(playlistInit("#EXTM3U\n#EXTINF:4,\na.ts", "https://a.test/v/i.m3u8"), null);
});

const hls = (url, info) => ({ kind: "hls", url: `https://a.test/${url}`, at: 1, info: { master: false, drm: false, live: false, seconds: 600, ...info } });
const silent = hls("1080.m3u8", { audio: false, video: true });
const sound = hls("en.m3u8", { audio: true, video: false });
const master = hls("master.m3u8", { master: true, seconds: undefined });
const film = { src: "blob:x", duration: 600, main: true };

test("does not take a playlist without sound for the video, also if only its length fits", () => {
  assert.equal(matchVideo(film, [silent, sound, master]), master);
  assert.equal(matchVideo(film, [silent, hls("whole.m3u8")]).url, "https://a.test/whole.m3u8");
  // One that is known to have both, or of which nothing is known, is as good as before.
  assert.equal(matchVideo(film, [hls("both.m3u8", { audio: true, video: true })]).url, "https://a.test/both.m3u8");
});

test("offers a link without sound only for a video that made no sound yet", () => {
  assert.equal(matchVideo(film, [silent]), silent);
  assert.equal(matchVideo({ ...film, sound: true }, [silent, sound]), null);
  assert.equal(matchVideo({ ...film, sound: true, src: "" }, [{ kind: "file", url: "https://a.test/v.mp4", info: { audio: false, video: true } }]), null);
  // The file that the video itself plays.
  const own = { kind: "file", url: "https://a.test/v.mp4", info: { audio: false, video: true } };
  assert.equal(matchVideo({ src: own.url, duration: 5 }, [own]), own);
});

test("puts what has no sound or no picture last, also if it was used before", () => {
  const short = hls("whole.m3u8", { seconds: 300 });
  assert.deepEqual(sortStreams([silent, sound, short]).at(0), short);
  assert.deepEqual(sortStreams([silent, sound, short], methodOf(silent)).at(0), short);
});

test("a file of pieces' name that is loaded bit by bit is a whole one", () => {
  const range = (value) => isPartial({ "content-range": value });
  assert.equal(range("bytes 0-1492/61172556"), true);
  assert.equal(range("bytes 306376-347428/61172556"), true);
  // A piece that is a file of its own, or one of unknown length.
  for (const value of ["bytes 0-4999/5000", "bytes 0-99/*", undefined]) assert.equal(range(value), false, value);
  assert.equal(kind("https://a.test/1.m4s?e=1", "video/mp4", { size: 6e7, partial: true }), "file");
  assert.equal(kind("https://a.test/sound.m4a", "audio/mp4", { size: 6e5, partial: true }), "file");
  assert.equal(kind("https://a.test/1.m4s", "video/mp4", { size: 6e7 }), null);
  assert.equal(kind("https://a.test/1.ts", "video/mp2t", { size: 6e7, partial: true }), null);
});

/** The start of an MP4 file with these boxes in `moov`. */
const box = (name, ...numbers) => {
  const bytes = new Uint8Array(name.length + numbers.length * 4);
  bytes.set(new TextEncoder().encode(name));
  numbers.forEach((n, i) => new DataView(bytes.buffer).setUint32(name.length + i * 4, n));
  return [...bytes];
};
const mp4 = (...boxes) => new Uint8Array([...box("0000ftyp"), ...box("moov"), ...boxes.flat()]);

test("reads how long a file is", () => {
  assert.equal(fileSeconds(mp4(box("mvhd", 0, 0, 0, 1000, 7463288))), 7463.288);
  assert.equal(fileSeconds(mp4(box("mvhd", 0x01000000, 0, 0, 0, 0, 1000, 0, 5000))), 5);
  // In a file of fragments another box says it.
  assert.equal(fileSeconds(mp4(box("mvhd", 0, 0, 0, 1000, 0), box("mehd", 0, 9000))), 9);
  for (const none of [mp4(), mp4(box("mvhd", 0, 0, 0, 1000, 0)), mp4(box("mvhd", 0, 0, 0, 0, 5)), mp4(box("mvhd", 0, 0, 0, 1000, 0xffffffff)), mp4(box("mvhd", 0))])
    assert.equal(fileSeconds(none), null);
});

const track = (url, seconds, info, more) => ({ kind: "file", url: `https://a.test/${url}`, seconds, size: 1, at: 1, frame: 0, info: { drm: false, ...info }, ...more });
const PICTURE = { video: true, audio: false };
const SOUND = { video: false, audio: true };

test("puts a picture together with the sound of the same length", () => {
  const picture = track("v.m4s", 7462.9, PICTURE);
  const sound = track("a.m4s", 7463.3, SOUND);
  const [joined, ...rest] = joinTracks([sound, picture]);
  assert.deepEqual(rest, []);
  assert.equal(joined.url, picture.url);
  assert.equal(joined.audio, sound.url);
  assert.equal(joined.info.audio, true);
  // What was read before stays as it is.
  assert.equal(picture.info.audio, false);
  assert.equal(matchVideo({ src: "blob:x", duration: 7462, sound: true }, [joined]), joined);
});

test("takes no sound that may belong to another video", () => {
  const picture = track("v.m4s", 100, PICTURE);
  for (const other of [track("a.m4s", 90, SOUND), track("a.m4s", null, SOUND), track("a.m4s", 100, SOUND, { frame: 3 }), track("a.m4s", 100, { ...SOUND, drm: true })])
    assert.equal(joinTracks([picture, other]).find((s) => s.url === picture.url).audio, undefined);
  // The one that was loaded with it.
  const near = joinTracks([track("old.m4s", 100, SOUND, { at: 1 }), track("new.m4s", 100, SOUND, { at: 90 }), { ...picture, at: 80 }]);
  assert.equal(near[0].audio, "https://a.test/new.m4s");
});

test("shows no sound alone and nothing that a playlist already covers", () => {
  assert.deepEqual(joinTracks([track("a.m4s", 100, SOUND)]), []);
  assert.deepEqual(joinTracks([track("seg.m4s", null, null)]).map((s) => s.url), []);
  const film = { kind: "hls", url: "https://a.test/m.m3u8", info: { seconds: 100 } };
  assert.deepEqual(joinTracks([film, track("v.m4s", 100, PICTURE), track("a.m4s", 100, SOUND)]), [film]);
  // An advertisement is not the film, and a playlist that does not open helps nobody.
  for (const other of [{ ...film, info: { seconds: 15 } }, { ...film, info: undefined, blocked: true }])
    assert.equal(joinTracks([other, track("v.m4s", 100, PICTURE)]).length, 2);
  // Other files are not touched.
  const plain = { kind: "file", url: "https://a.test/song.mp4", size: 5e6, info: SOUND };
  assert.deepEqual(joinTracks([plain, { ...plain, url: "https://a.test/click.mp4", size: 9e4 }]), [plain]);
});

test("after a swipe, the link of the video before is not taken for the new one", () => {
  const list = (n, at) => ({ url: `https://cdn.example/${n}.m3u8`, kind: "hls", info: { master: true }, at });
  const [one, two, three] = [list(1, 10), list(2, 20), list(3, 30)];
  const video = { src: "blob:b", duration: 9, main: true };
  const past = (given, since = 0) => ({ page: "https://a.example/2", since, given });
  const old = { url: one.url, page: "https://a.example/1", src: "blob:a" };
  // Without a swipe the best one is taken, as before.
  assert.equal(matchVideo(video, [one, two]), one);
  assert.equal(matchVideo(video, [one, two], past([old], null)), one);
  assert.equal(matchVideo(video, [one, two], past([old])), two);
  assert.equal(matchVideo(video, [one], past([old])), null);
  // Not certain: one of them is for the next video, or for one that went by quickly.
  assert.equal(matchVideo(video, [one, two, three], past([old])), null);
  assert.equal(matchVideo(video, [one, two, three], past([old], 25)), three);
  // What this video or this page already has, stays: also if only the address changed, and after swiping back.
  assert.equal(matchVideo(video, [one, two, three], past([old, { url: two.url, page: "https://a.example/2", src: "blob:x" }])), two);
  assert.equal(matchVideo({ ...video, src: "blob:a" }, [one, two, three], past([old])), one);
  assert.equal(matchVideo({ ...video, src: "" }, [one], past([{ ...old, src: "" }])), null);
  // The length says more than all this.
  const long = { ...one, info: { master: true, seconds: 9 } };
  assert.equal(matchVideo(video, [long, two], past([old])), long);
});

test("of videos of almost the same length, the nearest one is taken", () => {
  const list = (n, seconds) => ({ url: `https://cdn.example/${n}.m3u8`, kind: "hls", info: { seconds }, at: n });
  const [longer, right, twin] = [list(1, 16.4), list(2, 15.1), list(3, 15.1)];
  const video = { src: "blob:b", duration: 15.08, main: true };
  assert.equal(matchVideo(video, [longer, right]), right);
  // As long as each other: the one that no other video got.
  const given = [{ url: right.url, page: "https://a.example/1", src: "blob:a" }];
  assert.equal(matchVideo(video, [longer, right, twin], { page: "https://a.example/2", since: 0, given }), twin);
  assert.equal(matchVideo(video, [longer, right, twin], { page: "https://a.example/1", since: 0, given }), right);
});
