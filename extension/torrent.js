// "Open in Stream Player" in the menu of the right mouse button, for torrents. A normal click stays as it is.

import { openLink } from "./links.js";

const MAX_FILE = 10 << 20;
const MAX_TRACKERS = 20;
const PATIENCE = 10000;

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

/** The torrent file at `url`, and its address after redirects, or null. */
async function load(url, credentials) {
  try {
    const answer = await fetch(url, { credentials, signal: AbortSignal.timeout(PATIENCE) });
    if (!answer.ok || Number(answer.headers.get("content-length")) > MAX_FILE) return null;
    const bytes = new Uint8Array(await answer.arrayBuffer());
    return bytes.length <= MAX_FILE && isTorrentFile(bytes) ? { bytes, url: answer.url } : null;
  } catch {
    return null;
  }
}

const isMagnet = (link) => /^magnet:\?/i.test(link);

/** The link with which the app can open the torrent at `link`, or null if there is none. */
async function linkFor(link, incognito) {
  if (isMagnet(link)) return link;
  if (!/^https?:/.test(link)) return null;
  // The app asks without the cookies of the browser.
  const open = await load(link, "omit");
  const named = open && [open.url, link].find(hasName);
  if (named) return named;
  // The background has the cookies of the normal windows only.
  const file = open ?? (incognito ? null : await load(link, "include"));
  return file && magnetOf(file.bytes);
}

/** Runs as a part of the page, as only that can see its `window.open`. For the one click that `torrent-menu.js` makes. */
function catchOpen() {
  const open = window.open;
  const mine = function (...args) {
    const link = new URL(args[0] || "about:blank", document.baseURI).href;
    const goesOn = window.dispatchEvent(new CustomEvent("stream-player-open", { detail: link, cancelable: true }));
    return goesOn ? open.apply(this, args) : null;
  };
  window.open = mine;
  setTimeout(() => window.open === mine && (window.open = open), 5000);
}

/** The menu was chosen in `tab`. */
export async function openClicked({ linkUrl, frameId = 0 }, tab) {
  const tell = (type) => chrome.tabs.sendMessage(tab.id, { type }, { frameId }).catch(() => null);
  const tried = new Set();
  /** Whether one of the links went to the app. */
  const open = async (links) => {
    // Magnet links need no look at the server.
    for (const some of links.filter(Boolean).sort((a, b) => isMagnet(b) - isMagnet(a))) {
      if (tried.has(some)) continue;
      tried.add(some);
      const link = await linkFor(some, tab.incognito);
      if (!link) continue;
      await chrome.tabs.update(tab.id, { url: openLink(link) });
      return true;
    }
    return false;
  };
  if (await open([linkUrl])) return;
  if (await open((await tell("torrentLinks")) ?? [])) return;
  // Many buttons only tell where they go when they are clicked.
  await chrome.scripting.executeScript({ target: { tabId: tab.id, frameIds: [frameId] }, func: catchOpen, world: "MAIN" }).catch(() => {});
  if (await open([await tell("torrentClick")])) return;
  await tell("torrentNone");
}
