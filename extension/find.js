// The videos of a tab, ready to be opened: for the popup and for the buttons on the page.

import {
  appLink,
  facebookFile,
  facebookVideo,
  fileSeconds,
  guessLanguage,
  isFacebook,
  isSubtitle,
  joinParts,
  joinTracks,
  methodOf,
  MIN_FILE,
  onFacebookServer,
  playlistInit,
  playlistSubtitles,
  playlistTracks,
  playlistVariants,
  readAsPage,
  readFacebookPage,
  readFileStart,
  readPlaylist,
  siteOf,
  sortStreams,
  subtitlePieces,
  wholeSize,
  youtubePage,
} from "./links.js";

const t = (name, ...values) => chrome.i18n.getMessage(name, values.map(String));

export const tabKey = (id) => `tab-${id}`;

// ---- what was used before ----

// One entry for each site, on this computer only.
export const SITE = "site:";
const MAX_SITES = 300;

export async function sites() {
  const all = Object.entries(await chrome.storage.local.get(null)).filter(([k]) => k.startsWith(SITE));
  return all.map(([k, v]) => ({ site: k.slice(SITE.length), ...v })).sort((a, b) => b.at - a.at);
}

async function remember(tab, stream) {
  const site = siteOf(tab.url);
  // Private windows leave nothing behind.
  if (!site || tab.incognito) return;
  const old = (await chrome.storage.local.get(SITE + site))[SITE + site];
  const entry = { method: methodOf(stream), times: (old?.times ?? 0) + 1, at: Date.now() };
  await chrome.storage.local.set({ [SITE + site]: entry });
  const extra = (await sites()).slice(MAX_SITES);
  if (extra.length) await chrome.storage.local.remove(extra.map((s) => SITE + s.site));
}

// What was copied or opened, until the browser closes.
const USED = "used";
const MAX_USED = 200;

export const usedLinks = async () => (await chrome.storage.session.get(USED))[USED] ?? [];

/** `how` is "open", "copy", "later" or "send"; `to` is the name of the device then. */
export async function markUsed(tab, stream, how, to) {
  const entry = { url: stream.url, how, at: Date.now(), ...(to && { to }) };
  const list = (await usedLinks()).filter((u) => u.url !== stream.url);
  await chrome.storage.session.set({ [USED]: [...list, entry].slice(-MAX_USED) });
  await remember(tab, stream);
  return entry;
}

// ---- looking at links ----

const START = 65536;

async function start(answer) {
  const reader = answer.body.getReader();
  const bytes = new Uint8Array(START);
  let length = 0;
  while (length < START) {
    const { done, value } = await reader.read();
    if (done) break;
    const part = value.subarray(0, START - length);
    bytes.set(part, length);
    length += part.length;
  }
  // The server may send the whole file.
  await reader.cancel();
  return bytes.subarray(0, length);
}

/** What a server sends for a stream: its address after redirects, with `bytes` (the start) and `size` of a file or the `text` of a playlist.
 * Null if it sends nothing. It is asked without cookies and without the page. If it refuses that, the page asks: the app names the site
 * of the page, too, which an extension cannot. */
async function load(stream, tab) {
  const file = stream.kind === "file";
  const signal = AbortSignal.timeout(6000);
  const headers = file ? { Range: `bytes=0-${START - 1}` } : {};
  const answer = await fetch(stream.url, { credentials: "omit", referrerPolicy: "no-referrer", headers, signal });
  if (answer.ok) {
    if (!file) return { url: answer.url, text: await answer.text() };
    return { url: answer.url, size: wholeSize(Object.fromEntries(answer.headers)), bytes: await start(answer) };
  }
  if (!stream.from || ![401, 403].includes(answer.status)) return null;
  const script = { target: { tabId: tab, frameIds: [stream.frame ?? 0] }, func: readAsPage, args: [stream.url, file ? START : null] };
  const read = (await chrome.scripting.executeScript(script).catch(() => []))[0]?.result;
  // The page is not told the size.
  return read && file ? { url: read.url, size: null, bytes: Uint8Array.from(read.text, (c) => c.charCodeAt(0)) } : read;
}

// Of a video only the start is read.
async function inspectNow(stream, tab) {
  if (stream.kind === "dash" || stream.kind === "youtube") return stream;
  // Facebook already said everything in the address.
  if (stream.asset) return { ...stream, info: { drm: false, video: true, audio: stream.part === "whole" || Boolean(stream.audio) } };
  try {
    const answer = await load(stream, tab);
    if (!answer) return { ...stream, blocked: true };
    if (stream.kind === "file") {
      const { bytes } = answer;
      const size = answer.size ?? stream.size;
      const info = readFileStart(bytes);
      const seconds = info && fileSeconds(bytes);
      // Facebook loads the sound of a video apart.
      if (onFacebookServer(stream.url) && info?.audio && !info.video) return null;
      // The first piece of a stream, or a sound of the page. The sound of a video may be short.
      const sound = info?.audio && !info.video && seconds;
      return size !== null && size < MIN_FILE && !sound ? null : { ...stream, size, info, seconds };
    }
    const { text } = answer;
    const info = readPlaylist(text);
    if (!info) return { ...stream, blocked: true };
    // The address after redirects: the links in the playlist belong to it.
    const pieces = subtitlePieces(text, answer.url);
    const variants = playlistVariants(text, answer.url);
    const tracks = playlistTracks(text, answer.url);
    const begin = !info.master && !pieces && playlistInit(text, answer.url);
    if (begin) Object.assign(info, await tracksOf({ ...stream, kind: "file", url: begin }, tab));
    return { ...stream, info, pieces, variants, tracks, subtitles: playlistSubtitles(text, answer.url) };
  } catch {
    return { ...stream, blocked: true };
  }
}

/** Whether a playlist in MP4 has a picture and a sound, if its start says so. */
async function tracksOf(begin, tab) {
  try {
    const answer = await load(begin, tab);
    const info = answer && readFileStart(answer.bytes);
    return info?.video || info?.audio ? { video: info.video, audio: info.audio } : {};
  } catch {
    return {};
  }
}

/** Null for lists of preview pictures and the like. */
async function inspectSubtitleNow(subtitle) {
  try {
    const signal = AbortSignal.timeout(6000);
    const answer = await fetch(subtitle.url, { credentials: "omit", referrerPolicy: "no-referrer", signal });
    if (!answer.ok) return { ...subtitle, blocked: true };
    const bytes = await start(answer);
    const wide = { 0xfffe: "utf-16le", 0xfeff: "utf-16be" }[(bytes[0] << 8) | bytes[1]];
    return isSubtitle(new TextDecoder(wide ?? "utf-8").decode(bytes)) ? subtitle : null;
  } catch {
    return { ...subtitle, blocked: true };
  }
}

function named(subtitle) {
  const lang = subtitle.lang || guessLanguage(subtitle.url);
  let label = subtitle.label;
  if (!label && lang) label = new Intl.DisplayNames([chrome.i18n.getUILanguage()], { type: "language" }).of(lang);
  return { ...subtitle, lang, label: label || decodeURI(new URL(subtitle.url).pathname.split("/").pop()) };
}

// The same links are asked about again and again while a page is open.
const KEEP = 10 * 60 * 1000;
const inspected = new Map();

function once(work) {
  return (stream, tab) => {
    // Without its sound, a video of Facebook is another one.
    const name = `${stream.url} ${stream.audio ?? ""}`;
    const old = inspected.get(name);
    if (old && Date.now() - old.at < KEEP) return old.result.then((r) => r && { ...r, ...stream, size: r.size ?? stream.size });
    const result = work(stream, tab);
    inspected.set(name, { at: Date.now(), result });
    if (inspected.size > 300) inspected.delete(inspected.keys().next().value);
    return result;
  };
}

const inspect = once(inspectNow);
const inspectSubtitle = once(inspectSubtitleNow);

/** Look at everything anew the next time. */
export function forgetInspected() {
  inspected.clear();
  facebookPages.clear();
}

function clock(seconds) {
  const s = Math.round(seconds);
  const parts = [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60];
  if (!parts[0]) parts.shift();
  return parts.map((p, i) => (i ? String(p).padStart(2, "0") : p)).join(":");
}

export function describe({ kind, info, size, height, seconds, asset }) {
  if (kind === "dash") return "DASH";
  if (kind === "youtube") return t("youtube");
  if (asset) return ["Facebook", height && `${height}p`, seconds && clock(seconds)].filter(Boolean).join(" · ");
  if (kind === "file") return [t("file"), size && `${Math.round(size / 1048576)} MB`].filter(Boolean).join(" · ");
  if (info?.master) return [t("allQualities"), info.height && t("upTo", info.height)].filter(Boolean).join(" · ");
  if (info) return `HLS · ${info.live ? t("live") : clock(info.seconds)}`;
  return "HLS";
}

// ---- the videos of a tab ----

// Reading the data of a Facebook page takes a moment, and it only changes with the page.
const facebookPages = new Map();

/** The tab is gone. */
export const forgetPage = (tab) => facebookPages.delete(tab);

async function facebookPage(tab) {
  const old = facebookPages.get(tab.id);
  if (old?.url === tab.url && Date.now() - old.at < 30000) return old.videos;
  const read = { target: { tabId: tab.id }, func: readFacebookPage };
  const videos = (await chrome.scripting.executeScript(read).catch(() => []))[0]?.result ?? [];
  facebookPages.set(tab.id, { url: tab.url, at: Date.now(), videos });
  return videos;
}

async function streamsOf(tab, noted) {
  const page = youtubePage(tab.url);
  if (page) return [{ kind: "youtube", url: page, at: 0, frame: 0 }];
  const parts = noted.filter((s) => s.kind === "part");
  const others = noted.filter((s) => s.kind !== "part");
  if (!isFacebook(tab.url)) return [...others, ...joinParts(parts)];
  const id = facebookVideo(tab.url);
  for (const v of await facebookPage(tab)) {
    const file = facebookFile(v.url);
    // `at` is 0 for what the page only has ready.
    if (file) parts.unshift({ ...file, id: v.id, kind: "part", at: v.id === id ? Date.now() : 0 });
  }
  const videos = joinParts(parts).sort((a, b) => b.at - a.at);
  return [...videos.map((v) => ({ ...v, current: Boolean(id) && v.id === id })), ...others].slice(0, 40);
}

/** Everything that was found in a tab, the best first. A stream that the app can open has a `link`. */
export async function findVideos(tab) {
  const name = tabKey(tab.id);
  const noted = (await chrome.storage.session.get(name))[name] ?? { streams: [], apis: [], subtitles: [] };
  const site = siteOf(tab.url);
  const known = site && (await chrome.storage.local.get(SITE + site))[SITE + site]?.method;
  const youtube = Boolean(youtubePage(tab.url));
  const all = (await Promise.all((await streamsOf(tab, noted.streams)).map((s) => inspect(s, tab.id)))).filter(Boolean);
  for (const s of all.filter((s) => s.info?.master)) {
    // Only the playlists of the single qualities know how long the video is.
    const media = all.find((m) => m.info && !m.info.master && s.variants?.includes(m.url));
    if (media) s.info = { ...s.info, seconds: media.info.seconds, live: media.info.live };
    for (const m of all.filter((m) => m.info && !m.info.master)) {
      if (s.tracks?.silent.includes(m.url)) m.info = { ...m.info, video: true, audio: false };
      if (s.tracks?.sounds.includes(m.url)) m.info = { ...m.info, video: false, audio: true };
    }
  }
  const streams = sortStreams(joinTracks(all.filter((s) => !s.pieces)), known);
  // Subtitles of a master playlist belong to it, all others to the page.
  const pieces = new Set(all.flatMap((s) => s.pieces ?? []));
  const own = streams.flatMap((s) => s.subtitles ?? []);
  const files = youtube ? [] : noted.subtitles.filter((s) => !pieces.has(s.url));
  const loose = [...all.filter((s) => s.pieces), ...(await Promise.all(files.map((s) => inspectSubtitle(s))))]
    .filter((s) => s && !own.some((o) => o.url === s.url))
    .map(named);
  const usable = loose.filter((s) => !s.blocked);
  for (const s of streams) {
    // The app gets those of YouTube itself.
    s.subtitles = s.kind === "youtube" ? [] : [...(s.subtitles ?? []).map(named), ...usable];
    if (s.kind !== "dash" && !s.info?.drm) s.link = linkOf(s, tab);
  }
  const subtitles = [...new Map([...own.map(named), ...loose].map((s) => [s.url, s])).values()];
  return { streams, subtitles, apis: noted.apis, known };
}

export function linkOf(stream, { url, title }) {
  if (stream.kind === "youtube") return stream.url;
  // The servers of Facebook answer everybody.
  const site = stream.asset ? null : stream.from;
  // A tab may also show the video file itself.
  const page = /^https?:/.test(url ?? "") && url !== stream.url ? url : null;
  return appLink(stream.url, title, stream.subtitles ?? [], stream.audio, site, page);
}
