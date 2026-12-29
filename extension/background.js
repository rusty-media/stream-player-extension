// Notes the videos and interfaces that a tab asks for. Everything stays in the
// memory of the browser and goes away with the tab.

import { classify, facebookFile, facebookVideo, isFacebook, isPartial, matchVideo, openLink, pageVideos, wholeFile, wholeSize, youtubePage } from "./links.js";
import { describe, findVideos, forgetInspected, forgetPage, linkOf, markUsed, tabKey as key } from "./find.js";
import { openClicked } from "./torrent.js";
import { answers as sending, fromPopup, needsPopup } from "./send.js";

const MAX_STREAMS = 40;
const MAX_APIS = 40;
const MAX_SUBTITLES = 40;

/** What the buttons of a tab were given. On Facebook, the videos of a tab push each other out of its notes while the person scrolls. */
const shownKey = (tab) => `shown-${tab}`;
const MAX_SHOWN = 60;

/** The browser gives the extension 10 MB for the notes of all tabs. Once they are full it stores nothing new, and no page would get a button. */
const FULL = 8 << 20;

/** Notes something about a tab. */
async function keep(name, value) {
  if ((await chrome.storage.session.getBytesInUse(null)) > FULL) await makeRoom(name);
  await chrome.storage.session.set({ [name]: value });
}

/** Forgets the tabs that are gone, then those that found nothing new for the longest time. A page that is loaded or scanned again is noted again. */
async function makeRoom(name) {
  const session = chrome.storage.session;
  const own = Number(name.split("-")[1]);
  const open = new Set((await chrome.tabs.query({})).map((t) => t.id));
  const newest = new Map();
  for (const [k, v] of Object.entries(await session.get(null))) {
    const [, id] = k.match(/^(?:tab|shown)-(\d+)$/) ?? [];
    if (!id || Number(id) === own) continue;
    const at = Math.max(0, ...(v.streams ?? []).map((s) => s.at));
    newest.set(Number(id), Math.max(newest.get(Number(id)) ?? 0, at));
  }
  const names = (tab) => [key(tab), shownKey(tab)];
  await session.remove([...newest.keys()].filter((tab) => !open.has(tab)).flatMap(names));
  const rest = [...newest.keys()].filter((tab) => open.has(tab)).sort((a, b) => newest.get(a) - newest.get(b));
  for (const tab of rest) {
    if ((await session.getBytesInUse(null)) < FULL / 2) return;
    await session.remove(names(tab));
  }
}

// One change after the other, or two requests at once would lose one.
let queue = Promise.resolve();
const enqueue = (work) => (queue = queue.then(work).catch(console.error));

async function badge(tab, count) {
  // The tab may be gone by now.
  await chrome.action.setBadgeText({ tabId: tab, text: count ? String(count) : "" }).catch(() => {});
}

/** How many videos the page has, of those that were noted. */
const count = (tab, streams, url) => badge(tab, new Set(pageVideos(streams, facebookVideo(url)).map((s) => s.asset ?? s.url)).size);

chrome.action.setBadgeBackgroundColor({ color: "#EA580C" });

chrome.webRequest.onBeforeRequest.addListener(
  ({ tabId }) => {
    if (tabId < 0) return;
    enqueue(async () => {
      await chrome.storage.session.remove([key(tabId), shownKey(tabId)]);
      await badge(tabId, 0);
    });
  },
  { urls: ["http://*/*", "https://*/*"], types: ["main_frame"] },
);

// The buttons on the page look again soon after something new was found.
const waiting = new Map();
function tell(tab) {
  clearTimeout(waiting.get(tab));
  const send = () => {
    waiting.delete(tab);
    chrome.tabs.sendMessage(tab, { type: "changed" }).catch(() => {});
  };
  waiting.set(tab, setTimeout(send, 500));
}

/** Every script costs memory in every frame, so only the main page always has them. The others get them with their first video. */
const addScripts = (tab, frame = 0) =>
  chrome.scripting.executeScript({ target: { tabId: tab, frameIds: [frame] }, files: ["overlay.js", "menu.js"] }).catch(() => {});

const entered = new Set();
function enter(tab, frame) {
  const name = `${tab} ${frame}`;
  // The scripts do nothing where they are already, but a frame can get a new page.
  if (!frame || entered.has(name)) return;
  entered.add(name);
  setTimeout(() => addScripts(tab, frame), 500);
  setTimeout(() => entered.delete(name), 5000);
}

function note(tab, { url: address, kind, size: loaded, at, frame, from: page }) {
  const url = wholeFile(address);
  // Of a piece, the size says nothing.
  const size = url === address ? loaded : null;
  // Only the site: a frame without one of its own says "null".
  const from = /^https?:/.test(page ?? "") ? new URL(page).origin + "/" : null;
  return enqueue(async () => {
    const name = key(tab);
    const seen = (await chrome.storage.session.get(name))[name] ?? { streams: [], apis: [], subtitles: [] };
    const [list, max] = {
      api: [seen.apis, MAX_APIS],
      subtitle: [seen.subtitles, MAX_SUBTITLES],
    }[kind] ?? [seen.streams, MAX_STREAMS];
    const entry = { url, kind, size, at, frame, ...(from && { from }), ...(kind === "part" ? facebookFile(url) : {}) };
    const old = list.findIndex((s) => s.url === entry.url);
    if (old >= 0) {
      // Every piece of a video that plays comes by here: note only from time to time.
      if (kind !== "part" || at - list[old].at < 2000) return;
      list.splice(old, 1);
    }
    list.push(entry);
    if (list.length > max) list.shift();
    await keep(name, seen);
    // The tab may be gone by now.
    await count(tab, seen.streams, (await chrome.tabs.get(tab).catch(() => null))?.url);
    if (old < 0 && kind !== "api") tell(tab);
  });
}

chrome.webRequest.onHeadersReceived.addListener(
  ({ tabId, frameId, url: address, method, type, statusCode, responseHeaders, timeStamp, initiator }) => {
    if (tabId < 0 || statusCode < 200 || statusCode >= 300) return;
    const headers = Object.fromEntries((responseHeaders ?? []).map((h) => [h.name.toLowerCase(), h.value ?? ""]));
    const size = wholeSize(headers);
    // A video from YouTube inside another page. The popup knows the page itself.
    const embedded = type === "sub_frame" ? youtubePage(address) : null;
    const url = embedded ?? address;
    const kind = embedded ? "youtube" : classify({ url, method, type, contentType: headers["content-type"], size, partial: isPartial(headers) });
    if (!kind) return;
    // Players of YouTube have them by the manifest.
    if (!["api", "subtitle", "youtube"].includes(kind)) enter(tabId, frameId);
    note(tabId, { url, kind, size, at: timeStamp, frame: frameId, from: initiator });
  },
  { urls: ["http://*/*", "https://*/*"], types: ["xmlhttprequest", "media", "object", "other", "main_frame", "sub_frame"] },
  ["responseHeaders"],
);
/** The address without the place in the page. */
const pageOf = (url) => url?.split("#")[0] ?? "";
/** Pages write the new title a little after the new address. */
const TITLE = 10000;
const swiped = new Map();

/** Many pages go on to the next video without loading anew: only the address changes. Then the buttons look again. */
chrome.tabs.onUpdated.addListener((tab, { url, title }) => {
  if (title && Date.now() - swiped.get(tab) < TITLE) tell(tab);
  if (!/^https?:/.test(url ?? "")) return;
  swiped.set(tab, Date.now());
  tell(tab);
  enqueue(async () => {
    const [name, given] = [key(tab), shownKey(tab)];
    const all = await chrome.storage.session.get([name, given]);
    const [seen, last] = [all[name], all[given]?.at(-1)];
    if (seen && isFacebook(url)) await count(tab, seen.streams, url);
    // Before the first button, the page may only be putting its address in order.
    if (!seen || !last || last.page === pageOf(url)) return;
    // Twice the same address is no swipe.
    if (seen.page === pageOf(url)) return;
    await keep(name, { ...seen, page: pageOf(url), moves: [seen.moves?.at(-1) ?? 0, Date.now()] });
  });
});
// Not in the store: begin
// YouTube changes the video without loading a new page.
chrome.tabs.onUpdated.addListener((tab, { url }) => {
  if (url && new URL(url).hostname.endsWith("youtube.com")) enqueue(() => badge(tab, youtubePage(url) ? 1 : 0));
});
// Not in the store: end

chrome.tabs.onRemoved.addListener((tab) => {
  forgetPage(tab);
  swiped.delete(tab);
  enqueue(() => chrome.storage.session.remove([key(tab), shownKey(tab)]));
});

/** "Open in Stream Player" in the menu of the right mouse button. Grey until `menu.js` finds something under the mouse. */
const MENU = "open";
chrome.runtime.onInstalled.addListener(() =>
  chrome.contextMenus.removeAll(() =>
    chrome.contextMenus.create({
      id: MENU,
      title: chrome.i18n.getMessage("openHere"),
      contexts: ["link", "page", "frame", "image", "selection", "video"],
      documentUrlPatterns: ["http://*/*", "https://*/*"],
      enabled: false,
    }),
  ),
);

async function openHere(info, tab) {
  const video = await chrome.tabs.sendMessage(tab.id, { type: "menuVideo" }, { frameId: info.frameId ?? 0 }).catch(() => null);
  if (video) await answers.open(video, { tab });
  else await openClicked(info, tab);
}
// Not into the log: the error may tell something about the link.
chrome.contextMenus.onClicked.addListener((info, tab) => void openHere(info, tab).catch(() => {}));

/** Runs in every frame of a page: what it has loaded so far. As a part of the page, as a space of its own would stay there. */
function loadedLinks() {
  const videos = [...document.querySelectorAll("video")].map((v) => [v.currentSrc, null]);
  // Other servers do not tell the size: it is 0 then.
  const loaded = performance.getEntriesByType("resource").map((e) => [e.name, e.encodedBodySize || null]);
  return { page: location.href, videos: videos.length, links: [...videos, ...loaded] };
}

// Pages that are open already have no scripts, or those of the version before, which stop.
chrome.runtime.onInstalled.addListener(async () => {
  const tabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*"] });
  for (const { id, discarded } of tabs) if (!discarded) addScripts(id);
});

/** Finds the links again, also those from before the extension was there. */
async function rescan(tab) {
  forgetInspected();
  const target = { tabId: tab, allFrames: true };
  const frames = await chrome.scripting.executeScript({ target, func: loadedLinks, world: "MAIN" }).catch(() => []);
  const wanted = new Set([0]);
  for (const { frameId: frame, result } of frames) {
    if (!result) continue;
    if (result.videos) wanted.add(frame);
    const at = Date.now();
    const embedded = frame ? youtubePage(result.page) : null;
    if (embedded) await note(tab, { url: embedded, kind: "youtube", size: null, at, frame });
    // What was asked for again and again is loaded in parts.
    const times = Map.groupBy(result.links, ([url]) => url);
    for (const [url, size] of new Map(result.links)) {
      const kind = /^https?:/.test(url) ? classify({ url, size, partial: times.get(url).length > 1 }) : null;
      if (!kind) continue;
      if (!["api", "subtitle"].includes(kind)) wanted.add(frame);
      await note(tab, { url, kind, size: null, at, frame, from: result.page });
    }
  }
  await Promise.all([...wanted].map((frame) => addScripts(tab, frame)));
  tell(tab);
}

/** For each video of a frame the link that it plays, or null. */
async function match(videos, { tab, frameId }) {
  const { streams } = await findVideos(tab);
  const [name, page] = [key(tab.id), pageOf(tab.url)];
  const noted = await chrome.storage.session.get([name, shownKey(tab.id)]);
  const past = { page, since: noted[name]?.moves?.[0] ?? null, given: noted[shownKey(tab.id)] ?? [] };
  // A player in a frame of its own loads its videos itself.
  const own = streams.filter((s) => s.frame === frameId);
  const found = videos.map((video) => {
    const youtube = video.youtube && { kind: "youtube", url: youtubePage(`https://youtu.be/${video.youtube}`) };
    const stream = youtube || matchVideo(video, own, past) || matchVideo(video, streams, past);
    if (!stream?.url) return null;
    const { url, kind, asset } = stream;
    return { url, kind, id: video.youtube || stream.id || asset, link: stream.link ?? linkOf(stream, tab), label: describe(stream) };
  });
  await enqueue(() => keepShown(tab.id, found.flatMap((v, i) => (v && v.kind !== "youtube" ? [{ ...v, page, src: videos[i].src ?? "" }] : []))));
  return found;
}

async function keepShown(tab, videos) {
  if (!videos.length) return;
  const name = shownKey(tab);
  const old = (await chrome.storage.session.get(name))[name] ?? [];
  const now = videos.map(({ url, kind, link, page, src }) => ({ url, kind, link, page, src }));
  const all = [...old.filter((v) => !now.some((n) => n.url === v.url)), ...now].slice(-MAX_SHOWN);
  if (JSON.stringify(all) !== JSON.stringify(old)) await keep(name, all);
}

/** How long the person may take to allow that the browser opens the app. */
const OPENING = 30000;
const GLANCE = 400;

/** Stops the videos of a tab once the app is in front. Nothing tells whether it opened, but then the browser is not in front any more. */
async function pauseWhenOpened(tab) {
  const end = Date.now() + OPENING;
  // Twice in a row, as the focus may be nowhere for a moment.
  for (let away = 0; away < 2; ) {
    if (Date.now() > end) return;
    await new Promise((resolve) => setTimeout(resolve, GLANCE));
    const popup = (await chrome.runtime.getContexts({ contextTypes: ["POPUP"] })).length;
    away = popup || (await chrome.windows.getAll()).some((w) => w.focused) ? 0 : away + 1;
  }
  await chrome.tabs.sendMessage(tab, { type: "pause" });
}

const answers = {
  match: ({ videos }, sender) => match(videos, sender),
  rescan: ({ tab }) => rescan(tab),
  /** The popup has opened a link of `tab` itself. */
  async opened({ tab }, sender) {
    pauseWhenOpened(sender.tab?.id ?? tab).catch(() => {});
  },
  menuState: ({ on }) => chrome.contextMenus.update(MENU, { enabled: on === true }),
  copied: ({ stream }, { tab }) => markUsed(tab, stream, "copy"),
  async open({ stream, link }, { tab }) {
    await chrome.tabs.update(tab.id, { url: openLink(link) });
    pauseWhenOpened(tab.id).catch(() => {});
    await markUsed(tab, stream, "open");
  },
};

/** What `match` also takes for a video, though it was not seen on its way: a page of YouTube or a video file. */
function videoAt(url) {
  if (!/^https?:/.test(url ?? "")) return null;
  if (youtubePage(url)) return { url: youtubePage(url), kind: "youtube" };
  return classify({ url }) === "file" ? { url: wholeFile(url), kind: "file" } : null;
}

async function shown(tab, url) {
  const name = shownKey(tab);
  return (await chrome.storage.session.get(name))[name]?.find((v) => v.url === url);
}

/** For the menu on a video. A page never gets more than the names of the devices, and only an address of a video is sent. */
const videoMenu = {
  async videoDevices() {
    const { devices, to } = await sending.sendState({});
    // For the next time.
    sending.sendState({ fresh: true }).catch(() => {});
    return { devices: devices.map(({ id, name }) => ({ id, name })), to: to?.id ?? null };
  },
  async videoSend({ url, to, later }, { tab }) {
    const { streams } = await findVideos(tab);
    const given = await shown(tab.id, url);
    const stream = streams.find((s) => s.url === url) ?? given ?? videoAt(url);
    if (!stream) return null;
    const { id, url: page, title, incognito } = tab;
    // The same as the button opens: of a video of Facebook the sound may not be noted any more.
    const link = given?.link ?? stream.link ?? linkOf(stream, tab);
    const state = await sending.sendLink({ link, stream, tab: { id, url: page, title, incognito }, to, later });
    const popup = needsPopup(state);
    return { to: (!popup && state.result?.to) || null, later: Boolean(!popup && state.result?.later), popup };
  },
};

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  for (const [some, allowed] of [
    [sending, fromPopup(sender)],
    [videoMenu, sender.id === chrome.runtime.id && Boolean(sender.tab)],
  ]) {
    if (!Object.hasOwn(some, message.type)) continue;
    if (!allowed) return false;
    // Not into the log: the error may tell something about the link.
    some[message.type](message, sender).then(reply, () => reply(null));
    return true;
  }
  const work = answers[message.type];
  if (!work) return false;
  work(message, sender).then(reply, (e) => {
    console.error(e);
    reply(null);
  });
  return true;
});
