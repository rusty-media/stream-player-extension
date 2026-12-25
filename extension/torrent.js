// Torrents open in the app instead of being downloaded.

import { openLink } from "./links.js";

/** The settings, also read by `magnet.js`. Version 0.3.0 of the app does not take magnet links from here yet. */
export const TORRENTS = "torrents";
const USUAL = { files: true, magnets: true };
export const torrentSettings = async () => ({ ...USUAL, ...(await chrome.storage.local.get(TORRENTS))[TORRENTS] });

const MAX_FILE = 10 << 20;
const MAX_TRACKERS = 20;
/** The browser waits so long with the download. */
const PATIENCE = 8000;

// ---- torrent files ----

/** Reads the format of torrent files. Of a dictionary it also notes where each value is. Throws if it is damaged. */
function decode(bytes) {
  let at = 0;
  const until = (end) => {
    const stop = bytes.indexOf(end.charCodeAt(0), at);
    if (stop < 0 || stop - at > 20) throw new Error("damaged");
    const text = String.fromCharCode(...bytes.subarray(at, stop));
    at = stop + 1;
    if (!/^-?\d+$/.test(text)) throw new Error("damaged");
    return Number(text);
  };
  const string = () => {
    const length = until(":");
    if (length < 0 || at + length > bytes.length) throw new Error("damaged");
    return bytes.subarray(at, (at += length));
  };
  const value = (depth) => {
    if (depth > 50) throw new Error("damaged");
    const kind = String.fromCharCode(bytes[at]);
    if (/\d/.test(kind)) return string();
    at++;
    if (kind === "i") return until("e");
    if (kind !== "l" && kind !== "d") throw new Error("damaged");
    const [list, names] = [[], new Map()];
    while (bytes[at] !== 0x65) {
      if (at >= bytes.length) throw new Error("damaged");
      if (kind === "l") {
        list.push(value(depth + 1));
        continue;
      }
      const name = text(string());
      const from = at;
      names.set(name, { value: value(depth + 1), raw: bytes.subarray(from, at) });
    }
    at++;
    return kind === "l" ? list : names;
  };
  return value(0);
}

const text = (bytes) => new TextDecoder().decode(bytes);

/** The magnet link for a torrent file, or null if it is none, or not one for a magnet link. */
export async function magnetOf(bytes) {
  try {
    const all = decode(bytes);
    const info = all.get("info");
    // Private trackers do not allow other ways to find peers, and version 2 has another hash.
    if (!info.value.has("pieces") || info.value.get("private")?.value === 1) return null;
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-1", info.raw));
    const trackers = [all.get("announce")?.value, ...(all.get("announce-list")?.value ?? []).flat()]
      .filter((t) => t instanceof Uint8Array)
      .map(text)
      .filter((t) => /^(https?|udp):\/\//.test(t));
    const name = info.value.get("name")?.value;
    return [
      `magnet:?xt=urn:btih:${Array.from(hash, (b) => b.toString(16).padStart(2, "0")).join("")}`,
      ...(name ? [`dn=${encodeURIComponent(text(name))}`] : []),
      ...[...new Set(trackers)].slice(0, MAX_TRACKERS).map((t) => `tr=${encodeURIComponent(t)}`),
    ].join("&");
  } catch {
    return null;
  }
}

function isTorrentFile(bytes) {
  try {
    return decode(bytes).get("info").value instanceof Map;
  } catch {
    return false;
  }
}

/** The app knows a web link to a torrent by its name. */
const hasName = (url) => /^https?:/.test(url) && /\.torrent$/i.test(new URL(url).pathname);

export const isTorrent = ({ url, finalUrl, mime, filename }) =>
  /^application\/x-bittorrent\b/i.test(mime ?? "") || /\.torrent$/i.test(filename ?? "") || [url, finalUrl].some((u) => u && hasName(u));

/** The torrent file at `url`, and its address after redirects, or null. */
async function load(url, credentials) {
  try {
    const answer = await fetch(url, { credentials, signal: AbortSignal.timeout(PATIENCE / 2) });
    if (!answer.ok || Number(answer.headers.get("content-length")) > MAX_FILE) return null;
    const bytes = new Uint8Array(await answer.arrayBuffer());
    return bytes.length <= MAX_FILE && isTorrentFile(bytes) ? { bytes, url: answer.url } : null;
  } catch {
    return null;
  }
}

/** The link with which the app can open what the browser is about to download, or null. */
async function linkFor({ url, finalUrl, incognito }, { magnets }) {
  const address = finalUrl || url;
  // The app asks without the cookies of the browser.
  const open = await load(address, "omit");
  const named = open && [open.url, address].find(hasName);
  if (named) return named;
  if (!magnets) return null;
  // The background has the cookies of the normal windows only.
  const file = open ?? (incognito ? null : await load(address, "include"));
  return file && magnetOf(file.bytes);
}

// ---- opening ----

async function openIn(tab, link) {
  const url = openLink(link);
  if (tab === undefined) await chrome.tabs.create({ url });
  else await chrome.tabs.update(tab, { url });
}

/** For `downloads.onDeterminingFilename`: the browser waits until `goOn` is called, before it asks where to save. */
export function takeDownload(item, goOn) {
  if (item.byExtensionId === chrome.runtime.id || !/^https?:/.test(item.finalUrl || item.url) || !isTorrent(item)) return false;
  (async () => {
    const settings = await torrentSettings();
    const link = settings.files && (await linkFor(item, settings));
    if (!link) return;
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    await openIn(tab?.id, link);
    await chrome.downloads.cancel(item.id);
    await chrome.downloads.erase({ id: item.id });
  })()
    // Without a word about the link: the download goes on as always.
    .catch(() => {})
    .finally(() => goOn());
  return true;
}

/** Whether a magnet link that was clicked in `tab` went to the app. */
export async function takeMagnet(link, tab) {
  if (!/^magnet:\?/i.test(link ?? "") || !(await torrentSettings()).magnets) return false;
  await openIn(tab, link);
  return true;
}
