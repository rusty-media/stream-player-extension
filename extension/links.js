// What a request is, and what a playlist says. No browser functions in here,
// so that Node can test it.

const FILES = ["mp4", "webm", "mkv", "m4v", "mov"];
// Pieces of a stream that the playlist already covers.
const PIECES = ["ts", "m4s", "aac", "m4a", "key", "init"];
// Of these, some sites have one long file for the picture and one for the sound.
const TRACKS = ["m4s", "m4a"];
// What the app can read.
const SUBTITLES = ["vtt", "webvtt", "srt", "ass", "ssa"];
const SUBTITLE_TYPES = ["text/vtt", "application/x-subrip", "text/srt", "text/x-ssa", "text/x-ass"];
const MAX_SUBTITLES = 30;
const AD_HOSTS = ["doubleclick.net", "googlesyndication.com", "imasdk.googleapis.com", "2mdn.net", "adnxs.com"];
// Nothing that YouTube loads is a link for the app: it opens those videos by the address of the page.
const YOUTUBE = /(^|\.)(googlevideo|youtube(-nocookie)?)\.com$/;
export const MIN_FILE = 1024 * 1024;

export function extension(url) {
  const file = new URL(url).pathname.split("/").pop();
  return file.includes(".") ? file.split(".").pop().toLowerCase() : "";
}

/** The page of the YouTube video that an address shows or embeds, or null. */
export function youtubePage(url) {
  // Not in the store: begin
  if (!/^https?:/.test(url ?? "")) return null;
  const { hostname, pathname, searchParams } = new URL(url);
  const [, first, second] = pathname.split("/");
  let id = null;
  if (hostname === "youtu.be") id = first;
  else if (/(^|\.)youtube(-nocookie)?\.com$/.test(hostname)) {
    id = first === "watch" ? searchParams.get("v") : ["shorts", "live", "embed", "v"].includes(first) ? second : null;
  }
  if (/^[\w-]{11}$/.test(id ?? "")) return `https://www.youtube.com/watch?v=${id}`;
  // Not in the store: end
  return null;
}

/** Whether an address is on the servers for the files of Facebook. */
export const onFacebookServer = (url) => /^https?:/.test(url ?? "") && new URL(url).hostname.endsWith(".fbcdn.net");

/** The address of the whole file, when Facebook loads only a piece of it. All others stay as they are. */
export function wholeFile(url) {
  if (!onFacebookServer(url)) return url;
  return url.replace(/([?&])(bytestart|byteend)=\d*(?=&|$)/g, "$1").replace(/&{2,}/g, "&").replace(/[?&]+$/, "").replace("?&", "?");
}

/** What Facebook says about a video file in its address, or null for other addresses.
 * Its player loads picture and sound apart and in pieces; without the last two parameters
 * the address is that of the whole file. */
export function facebookFile(url) {
  const { pathname, searchParams } = new URL(url);
  if (!onFacebookServer(url) || !pathname.endsWith(".mp4")) return null;
  let about;
  try {
    about = JSON.parse(atob(searchParams.get("efg").replace(/-/g, "+").replace(/_/g, "/")));
  } catch {
    return null;
  }
  if (!about || typeof about !== "object") return null;
  const tag = String(about.vencode_tag ?? "");
  return {
    url: wholeFile(url),
    asset: String(about.xpv_asset_id ?? about.video_id ?? pathname),
    part: tag.includes("progressive") ? "whole" : tag.includes("audio") ? "audio" : "video",
    height: Number(/_(\d+)p/.exec(tag)?.[1] ?? 0),
    id: String(about.video_id ?? ""),
    bitrate: Number(about.bitrate) || 0,
    // Easier to decode than VP9 and AV1.
    fast: /h264|avc/.test(tag),
    seconds: Number(about.duration_s) || null,
  };
}

/** One entry for each Facebook video, with the best picture up to 1080p and its sound. */
export function joinParts(parts) {
  const videos = new Map();
  for (const p of parts) videos.set(p.asset, [...(videos.get(p.asset) ?? []), p]);
  // Newer videos do not name a height, only how good each picture is.
  const height = (p) => (p.height <= 1080 ? p.height : -p.height);
  const better = (a, b) => height(b) - height(a) || b.fast - a.fast || b.bitrate - a.bitrate;
  return [...videos.values()].flatMap((all) => {
    const whole = all.find((p) => p.part === "whole");
    const picture = whole ?? all.filter((p) => p.part === "video").sort(better)[0];
    if (!picture) return [];
    const audio = whole ? null : all.find((p) => p.part === "audio")?.url;
    const id = all.find((p) => p.id)?.id ?? "";
    const frame = all.find((p) => p.frame !== undefined)?.frame;
    return [{ ...picture, id, frame, kind: "file", audio, at: Math.max(...all.map((p) => p.at)) }];
  });
}

/** The number of the video that a Facebook page shows, or null for pages with several. */
export function facebookVideo(url) {
  if (!isFacebook(url)) return null;
  const { pathname, searchParams } = new URL(url);
  return /\/(?:reel|videos)\/(?:[^/]+\/)?(\d+)/.exec(pathname)?.[1] ?? searchParams.get("v");
}

export function isFacebook(url) {
  return /(^|\.)facebook\.com$/.test(/^https?:/.test(url ?? "") ? new URL(url).hostname : "");
}

/** The videos that belong to a page. Facebook loads the start of the next ones, too: where the address names one video (`id`), only that
 * one counts. If it was not found, all stay. */
export function pageVideos(streams, id) {
  const own = new Set(streams.filter((s) => id && s.asset && s.id === id).map((s) => s.asset));
  return own.size ? streams.filter((s) => !s.asset || own.has(s.asset)) : streams;
}

/** Runs inside the frame that loaded a link, so that the server sees a request of its own site: the address after redirects and the
 * text, or null. With `most`, that is only the start of a file, one character for each byte. */
export async function readAsPage(url, most) {
  try {
    const headers = most ? { Range: `bytes=0-${most - 1}` } : {};
    const answer = await fetch(url, { credentials: "omit", headers, signal: AbortSignal.timeout(6000) });
    if (!answer.ok) return null;
    if (!most) return { url: answer.url, text: await answer.text() };
    const reader = answer.body.getReader();
    let text = "";
    while (text.length < most) {
      const { done, value } = await reader.read();
      if (done) break;
      for (const byte of value.subarray(0, most - text.length)) text += String.fromCharCode(byte);
    }
    // The server may send the whole file.
    await reader.cancel();
    return { url: answer.url, text };
  } catch {
    return null;
  }
}

/** Runs inside a Facebook page: the whole files that its data names. */
export function readFacebookPage() {
  const found = [];
  const walk = (o) => {
    if (!o || typeof o !== "object") return;
    const url = o.browser_native_hd_url || o.browser_native_sd_url;
    if (typeof url === "string") found.push({ id: String(o.id ?? ""), url, hd: Boolean(o.browser_native_hd_url) });
    Object.values(o).forEach(walk);
  };
  for (const script of document.querySelectorAll('script[type="application/json"]')) {
    if (!script.textContent.includes("browser_native_")) continue;
    try {
      walk(JSON.parse(script.textContent));
    } catch {
      // Not what it says it is.
    }
  }
  return found;
}

/** Returns "hls", "dash", "file", "subtitle", "api" "part" or null. `size` is the whole size, if known, and `partial` whether only a part of the file was loaded. */
export function classify({ url, method = "GET", type, contentType = "", size = null, partial = false }) {
  if (method !== "GET" || !/^https?:/.test(url)) return null;
  const { hostname } = new URL(url);
  if (YOUTUBE.test(hostname)) return null;
  if (facebookFile(url)) return "part";
  if (AD_HOSTS.some((h) => hostname === h || hostname.endsWith("." + h))) return null;
  const mime = contentType.split(";")[0].trim().toLowerCase();
  const ext = extension(url);
  if (mime.includes("mpegurl") || ext === "m3u8") return "hls";
  if (mime === "application/dash+xml" || ext === "mpd") return "dash";
  if (SUBTITLE_TYPES.includes(mime) || (SUBTITLES.includes(ext) && mime !== "text/html")) return "subtitle";
  if (partial && TRACKS.includes(ext)) return "file";
  if (PIECES.includes(ext)) return null;
  if (mime.startsWith("video/") || (FILES.includes(ext) && !/^(text|image)\//.test(mime))) {
    if (mime === "video/mp2t" || mime === "video/iso.segment") return null;
    // Of a piece, the size says nothing.
    return size !== null && size < MIN_FILE && wholeFile(url) === url ? null : "file";
  }
  if (type === "xmlhttprequest" && /[/+]json$/.test(mime)) return "api";
  return null;
}

/** The size of the whole file, also when only a part of it was sent. */
export function wholeSize(headers) {
  const range = /\/(\d+)\s*$/.exec(headers["content-range"] ?? "");
  const size = range ? range[1] : headers["content-range"] ? null : headers["content-length"];
  return size ? Number(size) : null;
}

/** Whether an answer is only a part of a file. The pieces of a stream are mostly files of their own. */
export function isPartial(headers) {
  const [, from, to, size] = /^bytes (\d+)-(\d+)\/(\d+)\s*$/.exec(headers["content-range"] ?? "") ?? [];
  return size !== undefined && Number(to) - Number(from) + 1 < Number(size);
}

/** Reads what matters from an HLS playlist, or returns null if it is none. */
export function readPlaylist(text) {
  if (!text.trimStart().startsWith("#EXTM3U")) return null;
  const drm = /METHOD=SAMPLE-AES|com\.widevine|edef8ba9|com\.microsoft\.playready|com\.apple\.streamingkeydelivery/i.test(text);
  const heights = [...text.matchAll(/RESOLUTION=\d+x(\d+)/gi)].map((m) => Number(m[1]));
  if (/#EXT-X-STREAM-INF/.test(text)) return { master: true, drm, height: Math.max(0, ...heights) || null };
  const seconds = [...text.matchAll(/#EXTINF:([\d.]+)/g)].reduce((sum, m) => sum + Number(m[1]), 0);
  return { master: false, drm, seconds, live: !/#EXT-X-ENDLIST/.test(text) };
}

const attributes = (list) =>
  Object.fromEntries([...list.matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,]*)/g)].map(([, name, value]) => [name, value.replaceAll('"', "").trim()]));

/** The playlists in a master playlist that are not whole: `silent` ones have their sound in another one, `sounds` are only that. */
export function playlistTracks(text, base) {
  const audio = [...text.matchAll(/^#EXT-X-MEDIA:(.*)$/gm)].map((m) => attributes(m[1])).filter((a) => a.TYPE === "AUDIO");
  // A sound without an address is in the picture itself.
  const inside = new Set(audio.filter((a) => !a.URI).map((a) => a["GROUP-ID"]));
  const apart = new Set(audio.map((a) => a["GROUP-ID"]).filter((group) => !inside.has(group)));
  const variants = [...text.matchAll(/^#EXT-X-STREAM-INF:(.*)\r?\n(?:#.*\r?\n)*([^#\r\n].*)$/gm)];
  const full = (address) => new URL(address.trim(), base).href;
  return {
    silent: variants.filter((m) => apart.has(attributes(m[1]).AUDIO)).map((m) => full(m[2])),
    sounds: audio.filter((a) => a.URI).map((a) => full(a.URI)),
  };
}

/** The address of the start of a playlist in MP4, or null. It names the tracks. */
export function playlistInit(text, base) {
  const uri = attributes(/^#EXT-X-MAP:(.*)$/m.exec(text)?.[1] ?? "").URI;
  return uri ? new URL(uri, base).href : null;
}

/** Whether nothing says that the sound or the picture is missing. */
const complete = ({ info }) => info?.audio !== false && info?.video !== false;

/** The subtitles that a master playlist offers. */
export function playlistSubtitles(text, base) {
  const found = [];
  for (const [, list] of text.matchAll(/^#EXT-X-MEDIA:(.*)$/gm)) {
    const a = attributes(list);
    // Forced ones only translate signs and foreign words.
    if (a.TYPE !== "SUBTITLES" || !a.URI || a.FORCED === "YES") continue;
    const url = new URL(a.URI, base).href;
    if (!found.some((s) => s.url === url)) found.push({ url, lang: a.LANGUAGE ?? "", label: a.NAME ?? "" });
  }
  return found;
}

/** The playlists of the single qualities in a master playlist. */
export function playlistVariants(text, base) {
  return [...text.matchAll(/^#EXT-X-STREAM-INF:.*\r?\n(?:#.*\r?\n)*([^#\r\n].*)$/gm)].map((m) => new URL(m[1].trim(), base).href);
}

/** The pieces of a playlist that contains only subtitles, or null for others. */
export function subtitlePieces(text, base) {
  if (/#EXT-X-STREAM-INF/.test(text)) return null;
  const lines = text.split("\n").map((l) => l.trim());
  const urls = lines.filter((l) => l && !l.startsWith("#")).map((l) => new URL(l, base).href);
  return urls.length && urls.every((u) => SUBTITLES.includes(extension(u))) ? urls : null;
}

/** Whether this is the start of subtitles. Lists of preview pictures are WebVTT, too. */
export function isSubtitle(text) {
  if (/#xywh=|-->[^\n]*\r?\n[^\n]*\.(jpe?g|png|webp)\b/i.test(text)) return false;
  return text.includes("-->") || /^(\[Script Info\]|Dialogue:)/im.test(text);
}

const LANGUAGES = {
  vi: "vi", vie: "vi", vietnamese: "vi", en: "en", eng: "en", english: "en",
  zh: "zh", chi: "zh", zho: "zh", chs: "zh-Hans", cht: "zh-Hant", chinese: "zh",
  ja: "ja", jpn: "ja", japanese: "ja", ko: "ko", kor: "ko", korean: "ko", th: "th", tha: "th",
  id: "id", ind: "id", fr: "fr", fre: "fr", fra: "fr", de: "de", ger: "de", deu: "de",
  es: "es", spa: "es", pt: "pt", por: "pt", ru: "ru", rus: "ru",
};

/** The language that an address names, as in `film.vi.srt`, `en-US.vtt` or `?lang=vi`. */
export function guessLanguage(url) {
  const { pathname, searchParams } = new URL(url);
  const known = (word) => LANGUAGES[word.toLowerCase()] ?? "";
  const asked = searchParams.get("lang") ?? searchParams.get("language") ?? "";
  const words = pathname.split("/").pop().replace(/\.[^.]*$/, "").split(/[._-]/);
  // The last word, or the one before a region.
  const region = /^[A-Z]{2}$/.test(words.at(-1)) && words.length > 1 ? known(words.at(-2)) : "";
  return known(asked.split(/[-_]/)[0]) || region || known(words.at(-1));
}

/** The link for the app. `site` is that of the page, as some servers only answer requests that name it; `page` is its whole address, which the
 * app only shows. What comes after `#` is never sent to a server, and other players ignore it. `WebLink` in `src/source.rs` reads it. */
export function appLink(url, title, subtitles, audio, site, page) {
  const part = (name, value) => (value ? `&${name}=${encodeURIComponent(value)}` : "");
  const tracks = subtitles.slice(0, MAX_SUBTITLES);
  const notes = part("title", title?.trim()) + part("audio", audio) + part("referer", site) + part("page", page) + tracks.map((s) => part("sub", s.url) + part("lang", s.lang) + part("label", s.label)).join("");
  return notes ? `${url.split("#")[0]}#stream-player${notes}` : url;
}

/** Opens the app with a link; `APP_SCHEME` in `src/source.rs`. */
export const openLink = (link) => `stream-player://open?url=${encodeURIComponent(link)}`;

/** Reads from the start of an MP4 file whether it is encrypted and which tracks
 * it has. Null if it is another format or says too little. */
export function readFileStart(bytes) {
  const text = new TextDecoder("latin1").decode(bytes);
  if (text.slice(4, 8) !== "ftyp" || !text.includes("moov")) return null;
  const has = (...names) => names.some((n) => text.includes(n));
  return { drm: has("encv", "enca", "pssh"), video: has("vide"), audio: has("soun") };
}

/** How long an MP4 file is, from its start, or null. */
export function fileSeconds(bytes) {
  const text = new TextDecoder("latin1").decode(bytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // Newer boxes have some numbers of twice the size.
  const inside = (name) => text.indexOf(name) + name.length;
  const long = (box) => view.getUint8(box) === 1;
  const number = (box, at) => (long(box) ? Number(view.getBigUint64(box + at)) : view.getUint32(box + at));
  try {
    const film = inside("mvhd");
    const scale = view.getUint32(film + (long(film) ? 20 : 12));
    const length = number(film, long(film) ? 24 : 16) || (text.includes("mehd") ? number(inside("mehd"), 4) : 0);
    // All bits set: not known.
    return text.includes("mvhd") && scale && length && length < 0xffffffff ? length / scale : null;
  } catch {
    // It ends too early.
    return null;
  }
}

/** Puts files that have only a picture together with their sound. What has neither, a sound that is
 * left over and what a playlist already plays is taken out. */
export function joinTracks(streams) {
  const isTrack = (s) => s.kind === "file" && TRACKS.includes(extension(s.url));
  const only = (s, one, other) => s.kind === "file" && !s.asset && s.info?.[one] && !s.info[other];
  const sounds = streams.filter((s) => only(s, "audio", "video") && s.seconds && !s.info.drm);
  const lists = streams.filter((s) => s.kind === "hls" && s.info && !s.blocked);
  const same = (a, b, more) => Math.abs(a - b) <= more;
  const covered = ({ seconds }) => lists.some(({ info }) => !info.seconds || !seconds || same(info.seconds, seconds, Math.max(2, seconds * 0.01)));
  const joined = streams.map((s) => {
    if (!only(s, "video", "audio") || !s.seconds) return s;
    const near = sounds.filter((a) => a.frame === s.frame && same(a.seconds, s.seconds, 1));
    // The one that was loaded with it.
    const [sound] = near.sort((a, b) => Math.abs(a.at - s.at) - Math.abs(b.at - s.at));
    return sound ? { ...s, audio: sound.url, info: { ...s.info, audio: true } } : s;
  });
  const used = new Set(joined.map((s) => s.audio));
  const short = (s) => only(s, "audio", "video") && s.size !== null && s.size < MIN_FILE;
  return joined.filter((s) => !used.has(s.url) && !short(s) && !(isTrack(s) && (!s.info?.video || covered(s))));
}

/** The site that a page belongs to, or null for pages of the browser. */
export function siteOf(url) {
  return /^https?:/.test(url ?? "") ? new URL(url).hostname.replace(/^www\./, "") : null;
}

/** How a link was found, to know a similar one again. Numbers and codes change with
 * every video, and neither they nor the whole address are kept. */
export function methodOf({ kind, url, info }) {
  const { hostname, pathname } = new URL(url);
  const [, stem, ending] = /^(.*?)(\.\w{1,5})?$/.exec(pathname.split("/").pop());
  const file = stem.replace(/[a-z0-9]{16,}|[0-9a-f-]{8,}|\d+/gi, "*").slice(0, 60) + (ending ?? "");
  return { kind: kind === "hls" && info?.master ? "hls-all" : kind, host: hostname, file };
}

/** Whether the link is of the kind that was copied on this site the last time: 0 to 3. */
export function likeness(stream, method) {
  if (!method) return 0;
  const own = methodOf(stream);
  if (own.kind !== method.kind) return 0;
  return 1 + (own.host === method.host) + (own.file === method.file);
}

/** The best link first: whole playlists, then long ones, then files by size. What was
 * used on this site before (`method`) comes first if it can be played. */
export function sortStreams(streams, method) {
  const rank = (s) => {
    const own = quality(s);
    const like = likeness(s, method);
    return own >= 2 && like ? own + 2 + like : own;
  };
  const quality = (s) => {
    if (s.kind === "youtube" || s.current) return 5;
    if (s.kind === "dash" || s.info?.drm || s.blocked) return 0;
    if (s.kind === "file") return s.info && !(s.info.video && s.info.audio) ? 1 : 2;
    if (s.info?.master) return 4;
    if (!complete(s)) return 1;
    // Shorter than a minute and not live: mostly an advertisement.
    return s.info && !s.info.live && s.info.seconds < 60 ? 1 : 3;
  };
  const length = (s) => s.info?.seconds ?? s.size ?? 0;
  // Of the videos in a feed, the one that was played last.
  const newest = (a, b) => (a.asset && b.asset ? b.at - a.at : 0);
  return [...streams].sort((a, b) => rank(b) - rank(a) || newest(a, b) || length(b) - length(a) || a.at - b.at);
}

/** The stream that a `<video>` of a page plays, or null if that is not certain enough.
 * `video` has the address and seconds as the browser knows them, the number of the video
 * if the page names it, whether it is the main one of its page, and whether it made a sound.
 * `past` is for pages that go on to the next video without loading anew: `page` is the address now, `given` the links that
 * videos got (`url`, and the `page` and `src` of the video), and `since` when the person came to the video before, or null. */
export function matchVideo(seen, streams, past) {
  const video = { ...seen, src: wholeFile(seen.src) };
  const usable = streams.filter((s) => s.kind !== "dash" && !s.info?.drm && !s.blocked);
  const same = usable.find((s) => s.url === video.src || (video.id && s.id === video.id));
  if (same) return video.sound && same.url !== video.src && !complete(same) ? null : same;
  // The page says which video this is, and it is none of these.
  if (video.id && usable.some((s) => s.id)) return null;
  if (/^https?:/.test(video.src ?? "") && classify({ url: video.src }) === "file") {
    return { kind: "file", url: video.src, at: 0 };
  }
  const whole = usable.filter(complete);
  // A picture without its sound is better than nothing, but not for a video that can be heard.
  return likely(video, whole, past) ?? (whole.length || video.sound ? null : likely(video, usable, past));
}

/** Goes by the length, or takes what is left for the main video. */
function likely(video, usable, past) {
  const live = video.duration === "live";
  const seconds = typeof video.duration === "number" ? video.duration : null;
  const length = (s) => s.info?.seconds || s.seconds || null;
  const known = usable.filter((s) => (live ? s.info?.live : seconds && length(s) && !s.info?.live));
  const off = (s) => (live ? 0 : Math.abs(length(s) - seconds));
  const near = known.filter((s) => off(s) <= Math.max(2, seconds * 0.01)).sort((a, b) => off(a) - off(b));
  if (near.length) {
    const even = near.filter((s) => off(s) - off(near[0]) < 0.1);
    return own(video, even, past) ?? even.find((s) => !past?.given.some((g) => g.url === s.url)) ?? even[0];
  }
  // Nothing else to go by: only the main video, and only links that say nothing against it.
  if (!video.main) return null;
  const left = usable.filter((s) => !known.includes(s) && s.kind !== "youtube" && !(live && length(s)) && !(seconds && s.info?.live));
  return (past && past.since !== null ? unused(video, left, past) : left[0]) ?? null;
}

/** What this video, or one on this page, already got. */
function own(video, streams, past) {
  const mine = past?.given.filter((g) => g.page === past.page || (video.src && g.src === video.src)) ?? [];
  return streams.find((s) => mine.some((g) => g.url === s.url));
}

/** After a swipe, the links of the videos before are still there, and maybe that of the next one. */
function unused(video, left, past) {
  const { since, given } = past;
  const mine = own(video, left, past);
  if (mine) return mine;
  const fresh = left.filter((s) => s.at >= since && !given.some((g) => g.url === s.url));
  // A wrong link is worse than none.
  return fresh.length === 1 ? fresh[0] : null;
}

/** A command for a shell; quotes in the address must not end the text. */
export function scanCommand(url) {
  return `cargo run --release --example platform-scan -- '${url.replaceAll("'", "'\\''")}'`;
}
