// node --test test/send.test.mjs
// Signing in and sending, with a pretended browser and a pretended Drive. The encryption is the real one.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test, { after, beforeEach } from "node:test";
import { dataKey, open, readCode, seal } from "../extension/sync.js";

const vectors = JSON.parse(readFileSync(new URL("sync-vectors.json", import.meta.url), "utf8"));
const ID = "gdlloojbnjnlkmdmggbadhnlgfdognpf";
const HOME = `https://${ID}.chromiumapp.org/`;
const SCOPE = "https://www.googleapis.com/auth/drive.appdata";
const POPUP = { id: ID, url: `chrome-extension://${ID}/popup.html` };
const TAB = { id: 7, url: "https://site.example/watch", title: "Film", incognito: false };
const STREAM = { url: "https://cdn.example/v.m3u8", kind: "hls", info: { master: true } };
const LINK = `${STREAM.url}#stream-player&title=Film&page=https%3A%2F%2Fsite.example%2Fwatch`;
const CODE = vectors.code_text;
const SET = "5e7a";
const MINUTE = 60000;
const DAY = 24 * 60 * MINUTE;

// ---- the pretended browser ----

const event = () => ({ addListener() {} });
let onMessage;
/** `most`: how much fits into it. The browser stores nothing of what would be too much. */
function area(most = Infinity) {
  const data = new Map();
  const bytes = () => [...data].reduce((sum, [k, v]) => sum + k.length + JSON.stringify(v).length, 0);
  return {
    data,
    async get(names) {
      const wanted = names === null ? [...data.keys()] : [names].flat();
      return structuredClone(Object.fromEntries(wanted.filter((k) => data.has(k)).map((k) => [k, data.get(k)])));
    },
    async set(values) {
      const old = new Map(data);
      for (const [k, v] of Object.entries(values)) data.set(k, structuredClone(v));
      if (bytes() <= most) return;
      data.clear();
      for (const [k, v] of old) data.set(k, v);
      throw new Error("Session storage quota bytes exceeded. Values were not stored.");
    },
    async remove(names) {
      for (const k of [names].flat()) data.delete(k);
    },
    getBytesInUse: async () => bytes(),
  };
}

/** Each window or silent try of Google, and what it answers. */
let flows, google, popups, openPopups;
/** What the tabs were told, and whether the browser is in front. */
let told = [];
/** The menu of the right mouse button, and the video that was under it. */
let menu, chooseMenu, underMouse;
let received;
/** Who hears about a new address or title of a tab, and how often tab 50 was told to look again. */
const updated = [];
let lookAgain = [];
let openTabs = [{ id: 7 }, { id: 8, discarded: true }];
/** The scripts that were put into tabs, from the start on. */
const injected = [];
/** What a page has loaded, for each of its frames. */
let frames = [];
/** What a frame gets when it asks for a link itself. */
let asPage = () => [];
/** The number on the icon of each tab. */
const badges = new Map();
let inFront = true;
let tokens = 0;
globalThis.chrome = {
  action: { setBadgeText: async ({ tabId, text }) => void badges.set(tabId, text), setBadgeBackgroundColor() {}, openPopup: async () => void popups++ },
  webRequest: { onBeforeRequest: event(), onHeadersReceived: { addListener: (f) => (received = f) } },
  tabs: {
    onUpdated: { addListener: (f) => updated.push(f) },
    onRemoved: event(),
    query: async () => openTabs,
    get: async (id) => openTabs.find((t) => t.id === id) ?? Promise.reject(new Error("No tab")),
    update: async (id, { url }) => void told.push([id, url.split("?")[0]]),
    sendMessage: async (id, { type }) => {
      if (type === "changed" && id === 50) lookAgain.push(id);
      if (type === "pause") told.push([id, type]);
      if (type === "menuVideo") return underMouse;
    },
  },
  contextMenus: {
    removeAll: (done) => ((menu = null), done()),
    create: (entry) => (menu = entry),
    update: async (id, change) => (assert.equal(id, menu.id), Object.assign(menu, change)),
    onClicked: { addListener: (f) => (chooseMenu = f) },
  },
  windows: { getAll: async () => [{ focused: false }, { focused: inFront }] },
  scripting: {
    executeScript: async ({ target, files, world, args }) => {
      if (args) return asPage(target, ...args);
      if (files) injected.push([target.tabId, target.allFrames ? "all" : target.frameIds, files]);
      else if (target.allFrames) {
        // Anything else would cost memory in every frame.
        assert.equal(world, "MAIN");
        return frames;
      }
      return [];
    },
  },
  storage: { session: area(10485760), local: area() },
  i18n: { getMessage: (name) => name, getUILanguage: () => "en" },
  runtime: { id: ID, onInstalled: { addListener: (f) => f() }, getContexts: async () => openPopups, getURL: (path) => `chrome-extension://${ID}/${path}`, onMessage: { addListener: (f) => (onMessage = f) } },
  identity: {
    getRedirectURL: () => HOME,
    async launchWebAuthFlow(details) {
      const ask = new URL(details.url).searchParams;
      flows.push({ interactive: details.interactive, ask });
      return HOME + "#" + new URLSearchParams(await google(ask, details.interactive));
    },
  },
};
const yes = (ask) => ({ state: ask.get("state"), access_token: `token-${++tokens}`, expires_in: 3600, scope: `openid ${SCOPE}` });

/** Only what the extension uses of IndexedDB. */
const kept = new Map();
const later = (request, result) => {
  queueMicrotask(() => {
    request.result = result;
    request.onsuccess?.();
  });
  return request;
};
const store = {
  getAll: () => later({}, [...kept.values()]),
  getAllKeys: () => later({}, [...kept.keys()]),
  get: (k) => later({}, kept.get(k)),
  put: (v, k) => later({}, void kept.set(k, v)),
  clear: () => later({}, void kept.clear()),
};
globalThis.indexedDB = {
  open: () =>
    later({}, {
      close() {},
      transaction() {
        const work = { objectStore: () => store };
        setTimeout(() => work.oncomplete?.(), 0);
        return work;
      },
    }),
};

// ---- the pretended Drive ----

let cdn = {};
let files, requests, refuse, now, photo, photoType;
const reply = (status, body, headers = {}) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers });
globalThis.fetch = async (address, { method = "GET", headers = {}, body } = {}) => {
  const url = new URL(address);
  if (url.hostname === "cdn.example" || url.hostname.endsWith(".fbcdn.net")) return Object.defineProperty(url.pathname in cdn ? reply(200, cdn[url.pathname]) : reply(404, ""), "url", { value: address });
  if (url.hostname === "own.example") return reply(403, "");
  if (url.hostname === "lh3.googleusercontent.com") {
    assert.equal(headers.Authorization, undefined);
    return new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": photoType } });
  }
  requests.push({ method, url, headers, body });
  assert.equal(url.origin, "https://www.googleapis.com");
  const refused = refuse?.({ method, url, token: headers.Authorization });
  if (refused) return refused;
  if (url.pathname === "/drive/v3/about") return reply(200, { user: { emailAddress: "me@example.com", photoLink: photo } });
  if (method === "POST") {
    const [about, data] = body.split(/\r\n--[^\r]*\r\n/).map((part) => part.split("\r\n\r\n")[1]);
    const { name, parents } = JSON.parse(about);
    assert.deepEqual(parents, ["appDataFolder"]);
    files.push({ id: `f${files.length}`, name, text: data.split("\r\n--")[0], created: now, modified: now });
    return reply(200, { id: "new" });
  }
  if (url.pathname === "/drive/v3/files") {
    assert.equal(url.searchParams.get("spaces"), "appDataFolder");
    const iso = (at) => new Date(at).toISOString();
    const list = files.map((f) => ({ id: f.id, name: f.name, createdTime: iso(f.created), modifiedTime: iso(f.modified) }));
    return reply(200, { files: list }, { date: new Date(now).toUTCString() });
  }
  const file = files.find((f) => url.pathname === `/drive/v3/files/${f.id}`);
  return file ? reply(200, file.text) : reply(404, { error: { errors: [{ reason: "notFound" }] } });
};

const key = await dataKey(readCode(CODE));
const add = async (name, content, { by = key, set = SET, age = 0 } = {}) => {
  const text = await seal(by, set, name, new TextEncoder().encode(content));
  files.push({ id: `f${files.length}`, name, text, created: now - age, modified: now - age });
};
const device = (id, name, more) => add(`device-${id}`, JSON.stringify({ device: { id, name, kind: "macos" }, book: {} }), more);
const links = () => files.filter((f) => f.name.startsWith("link-"));
const opened = async (f) => JSON.parse(new TextDecoder().decode(await open(key, SET, f.name, f.text)));

await import("../extension/background.js");
const { findVideos } = await import("../extension/find.js");
const ask = (message, sender = POPUP) =>
  new Promise((resolve) => {
    if (onMessage(message, sender, resolve) !== true) resolve("refused");
  });
const send = (more) => ask({ type: "sendLink", link: LINK, stream: STREAM, tab: TAB, ...more });

const errors = [];
for (const how of ["error", "log", "warn", "info", "debug"]) console[how] = (...a) => errors.push(a);

beforeEach(async () => {
  chrome.storage.session.data.clear();
  chrome.storage.local.data.clear();
  kept.clear();
  [files, requests, flows, refuse, google, now] = [[], [], [], null, yes, Date.now()];
  [popups, openPopups, photo, photoType] = [0, [], "https://lh3.googleusercontent.com/a/me=s64", "image/png"];
  errors.length = 0;
  await add("set", "stream-player", { age: DAY });
  await device("0a1b", "MacBook");
});

/** Signed in, with the code. */
async function ready() {
  await send();
  await ask({ type: "sendCode", code: CODE });
  requests.length = flows.length = 0;
  files = files.filter((f) => !f.name.startsWith("link-"));
  popups = 0;
}

// ---- tests ----

test("asks nobody before the user sends something", async () => {
  const state = await ask({ type: "sendState" });
  assert.equal(state.ready, false);
  assert.deepEqual(state.devices, []);
  assert.equal(requests.length + flows.length, 0);
});

test("the first time: the window of Google, then the code, then the link goes", async () => {
  let state = await send();
  assert.equal(state.ask, "code");
  assert.equal(state.account, "me@example.com");
  assert.equal(links().length, 0);
  assert.deepEqual(flows.map((f) => f.interactive), [true]);
  assert.equal(flows[0].ask.get("scope"), SCOPE);
  assert.equal(flows[0].ask.get("redirect_uri"), HOME);
  assert.equal(flows[0].ask.get("prompt"), "select_account");

  state = await ask({ type: "sendCode", code: CODE.toLowerCase() });
  assert.equal(state.ask, null);
  assert.equal(state.ready, true);
  assert.equal(state.to.name, "MacBook");
  assert.equal(state.result.to, "MacBook");
  assert.equal(links().length, 1);
  assert.deepEqual(await opened(links()[0]), { to: "0a1b", link: LINK });
  assert.equal(chrome.storage.session.data.get("used")[0].to, "MacBook");
});

test("nothing readable goes to Drive, and nothing secret stays or is logged", async () => {
  await send();
  await ask({ type: "sendCode", code: CODE });
  const sent = requests.map((r) => `${r.url} ${r.body ?? ""}`).join("\n");
  for (const secret of ["cdn.example", "Film", CODE, "token-"]) assert.ok(!sent.includes(secret), secret);
  // "Remembered sites" has the name of the server, as for "Open in app".
  const local = [...chrome.storage.local.data].filter(([name]) => !name.startsWith("site:"));
  const disk = JSON.stringify([...local, ...kept]);
  for (const secret of ["token-", CODE, vectors.code_hex, "cdn.example"]) assert.ok(!disk.includes(secret), secret);
  assert.equal(kept.get("key").key.extractable, false);
  const memory = JSON.stringify([...chrome.storage.session.data]);
  assert.ok(memory.includes("token-") && !memory.includes(CODE));
  assert.deepEqual(errors, []);
});

test("sends at once when all is known", async () => {
  await ready();
  const state = await send({ to: "0a1b" });
  assert.equal(state.result.to, "MacBook");
  assert.equal(links().length, 1);
  assert.equal(flows.length, 0);
});

const listed = () => files.filter((f) => f.name.startsWith("later-"));

test("puts a link into the watch list, for all devices", async () => {
  await ready();
  const state = await send({ later: true });
  assert.deepEqual([state.result.later, state.result.to], [true, undefined]);
  assert.deepEqual([listed().length, links().length], [1, 0]);
  assert.deepEqual(await opened(listed()[0]), { link: LINK });
  assert.equal(chrome.storage.session.data.get("used")[0].how, "later");
});

test("the watch list needs the code, but no device to choose", async () => {
  await device("2c3d", "Windows PC");
  assert.equal((await send({ later: true })).ask, "code");
  const state = await ask({ type: "sendCode", code: CODE });
  assert.deepEqual([state.ask, state.result.later, listed().length, links().length], [null, true, 1, 0]);
});

test("the watch list works while no device was used lately", async () => {
  await ready();
  files = files.filter((f) => f.name === "set");
  assert.equal((await send({ later: true })).result.later, true);
  assert.equal((await send()).result.error, "noDevices");
});

test("a wrong code is told, and asked for again", async () => {
  await send();
  let state = await ask({ type: "sendCode", code: CODE.replace("4", "5") });
  assert.deepEqual([state.result.error, state.ask], ["badCode", "code"]);
  state = await ask({ type: "sendCode", code: "0".repeat(28) });
  assert.deepEqual([state.result.error, state.ask], ["wrongCode", "code"]);
  assert.equal(kept.has("key"), false);
  assert.equal(links().length, 0);
});

test("sync is not on in this account: says so and does not ask for a code", async () => {
  files = [];
  const state = await send();
  assert.deepEqual([state.result.error, state.ask, state.account], ["noSet", null, "me@example.com"]);
});

test("the oldest set counts, and a new set asks for its code", async () => {
  await ready();
  await add("set", "stream-player", { by: await dataKey(new Uint8Array(16)), set: "ffff" });
  assert.equal((await send()).result.to, "MacBook");
  files.shift();
  const state = await send();
  assert.equal(state.ask, "code");
  assert.equal(links().length, 1);
});

test("a newer format asks for an update", async () => {
  files[0].text = '{"v":2}';
  assert.equal((await send()).result.error, "newer");
});

test("with several devices the user chooses, and the choice is kept", async () => {
  await device("2c3d", "Windows PC", { age: DAY });
  await device("4e5f", "Old PC", { age: 31 * DAY });
  await send();
  let state = await ask({ type: "sendCode", code: CODE });
  assert.equal(state.ask, "device");
  assert.deepEqual(state.devices.map((d) => d.name), ["MacBook", "Windows PC"]);
  assert.equal(links().length, 0);
  state = await ask({ type: "sendLink", to: "2c3d" });
  assert.deepEqual([state.ask, state.result.to, state.to.id], [null, "Windows PC", "2c3d"]);
  assert.deepEqual(await opened(links()[0]), { to: "2c3d", link: LINK });
  state = await send();
  assert.equal(state.result.to, "Windows PC");
});

test("does not send to a device that is gone", async () => {
  await ready();
  files = files.filter((f) => f.name === "set");
  const state = await send({ to: "0a1b" });
  assert.equal(state.result.error, "noDevices");
  await device("2c3d", "Windows PC");
  assert.equal((await send({ to: "0a1b" })).result.error, "deviceGone");
  assert.equal(links().length, 0);
});

test("a file that was deleted meanwhile does not stop it", async () => {
  await device("2c3d", "Windows PC");
  await ready();
  refuse = ({ url }) => (url.pathname.endsWith("/f2") ? reply(404, "") : null);
  assert.equal((await send({ to: "0a1b" })).result.to, "MacBook");
});

test("the answer of Google must belong to this sign-in, with the right scope", async () => {
  google = (ask) => ({ ...yes(ask), state: "other" });
  assert.equal((await send()).result.error, "answer");
  google = (ask) => ({ ...yes(ask), scope: "openid" });
  assert.equal((await send()).result.error, "noScope");
  google = (ask) => ({ state: ask.get("state"), error: "access_denied" });
  assert.equal((await send()).result.error, "denied");
  google = () => Promise.reject(new Error("The user did not approve access."));
  assert.equal((await send()).result.error, "closed");
  google = () => Promise.reject(new Error("Authorization page could not be loaded."));
  assert.equal((await send()).result.error, "offline");
  assert.equal(requests.length, 0);
  assert.equal(chrome.storage.session.data.has("token"), false);
});

test("an old token is renewed without a window first, for the same account", async () => {
  await ready();
  const { value } = chrome.storage.session.data.get("token");
  chrome.storage.session.data.set("token", { value, expires: Date.now() - 1 });
  assert.equal((await send()).result.to, "MacBook");
  assert.deepEqual(flows.map((f) => [f.interactive, f.ask.get("prompt"), f.ask.get("login_hint")]), [[false, "none", "me@example.com"]]);

  chrome.storage.session.data.delete("token");
  google = (ask, interactive) => (interactive ? yes(ask) : { state: ask.get("state"), error: "interaction_required" });
  assert.equal((await send()).result.to, "MacBook");
  assert.deepEqual(flows.slice(1).map((f) => f.interactive), [false, true]);
});

test("401 signs in once more and then gives up", async () => {
  await ready();
  const old = `Bearer ${chrome.storage.session.data.get("token").value}`;
  refuse = ({ token }) => (token === old ? reply(401, "") : null);
  assert.equal((await send()).result.to, "MacBook");
  assert.equal(flows.length, 1);

  flows.length = requests.length = 0;
  refuse = () => reply(401, "");
  assert.equal((await send()).result.error, "signedOut");
  assert.equal(requests.length, 2);
  assert.equal(chrome.storage.session.data.has("token"), false);
});

test("errors of Drive have their own texts", async () => {
  await ready();
  const no = (status, reason) => () => reply(status, { error: { errors: [{ reason }] } });
  for (const [answer, error] of [
    [no(403, "storageQuotaExceeded"), "full"],
    [no(403, "userRateLimitExceeded"), "rate"],
    [no(429, ""), "rate"],
    [no(503, ""), "offline"],
    [no(400, "x"), "other"],
    [() => reply(403, "<html>"), "other"],
    [() => { throw new TypeError("Failed to fetch"); }, "offline"],
  ]) {
    refuse = (r) => (r.method === "POST" ? answer() : null);
    assert.equal((await send()).result.error, error);
  }
  refuse = null;
  assert.equal((await send({ link: "https://e.example/" + "x".repeat(70000) })).result.error, "tooLarge");
  assert.equal(links().length, 0);
  assert.deepEqual(errors, []);
});

test("does one thing at a time: a second click does not send twice", async () => {
  await ready();
  const states = await Promise.all([send(), send()]);
  assert.equal(links().length, 1);
  assert.deepEqual(states.map((s) => s.busy), [false, true]);
});

test("looking for new devices never opens a window", async () => {
  await ready();
  await device("2c3d", "Windows PC");
  let state = await ask({ type: "sendState", fresh: true });
  assert.equal(state.devices.length, 2);
  chrome.storage.session.data.delete("token");
  google = () => Promise.reject(new Error("no"));
  state = await ask({ type: "sendState", fresh: true });
  assert.deepEqual([state.devices.length, state.result.error], [2, undefined]);
  assert.deepEqual(flows.map((f) => f.interactive), [false]);
});

test("a click while it looks for devices is not lost", async () => {
  await ready();
  const [, sent] = await Promise.all([ask({ type: "sendState", fresh: true }), send({ to: "0a1b" })]);
  assert.equal(sent.result?.to, "MacBook");
  assert.equal(links().length, 1);
  // What became of the last link stays, too.
  assert.equal((await ask({ type: "sendState", fresh: true })).result.to, "MacBook");
});

test("the button to sign in finds the devices without sending", async () => {
  await ready();
  chrome.storage.session.data.delete("token");
  await device("2c3d", "Windows PC");
  const state = await ask({ type: "sendSignIn" });
  assert.deepEqual([state.devices.length, state.result, links().length], [2, null, 0]);
});

test("signing out forgets all, and the next time Google asks for the account", async () => {
  await ready();
  const state = await ask({ type: "sendForget" });
  assert.deepEqual([state.ready, state.account, state.devices, state.to], [false, null, [], null]);
  assert.equal(kept.size, 0);
  for (const name of ["token", "sendWaiting", "sendResult"]) assert.ok(!chrome.storage.session.data.get(name), name);
  assert.equal(requests.length, 0);
  await send();
  assert.deepEqual(flows.map((f) => [f.interactive, f.ask.get("prompt")]), [[true, "select_account"]]);
});

test("a link that waited too long for the code is not sent any more", async () => {
  await send();
  const waiting = chrome.storage.session.data.get("sendWaiting");
  chrome.storage.session.data.set("sendWaiting", { ...waiting, at: Date.now() - 11 * MINUTE });
  assert.equal((await ask({ type: "sendState" })).ask, null);
  await ask({ type: "sendCode", code: CODE });
  assert.equal(links().length, 0);
});

test("only the popup may ask", async () => {
  await ready();
  const url = POPUP.url;
  for (const sender of [
    { id: ID, url, tab: TAB },
    { id: ID, url: TAB.url, tab: TAB },
    { id: ID, url: TAB.url },
    { id: "other", url },
    { id: ID, url: `${url}.evil/` },
    { id: ID },
  ]) {
    for (const type of ["sendState", "sendSignIn", "sendCode", "sendLink", "sendForget"]) {
      assert.equal(await ask({ type, link: LINK, stream: STREAM, tab: TAB, code: CODE }, sender), "refused");
    }
  }
  assert.equal(requests.length + links().length, 0);
  assert.equal((await ask({ type: "sendState" }, { id: ID, url: `${url}#scanned` })).ready, true);
});

// ---- the account in the popup ----

test("the sign-in button works before there is a link, and leads to the code", async () => {
  let state = await ask({ type: "sendSignIn" });
  assert.deepEqual([state.ask, state.account, state.ready], ["code", "me@example.com", false]);
  state = await ask({ type: "sendCode", code: CODE });
  assert.deepEqual([state.ready, state.result, state.ask, links().length], [true, null, null, 0]);
});

test("keeps the picture of the account until signing out", async () => {
  assert.equal((await ask({ type: "sendSignIn" })).photo, "data:image/png;base64,AQID");
  assert.equal((await ask({ type: "sendForget" })).photo, null);
});

test("works without a picture, and takes none from elsewhere or of another kind", async () => {
  for (const [link, type] of [[undefined, "image/png"], ["https://evil.example/a.png", "image/png"], ["http://lh3.googleusercontent.com/a", "image/png"], ["https://lh3.googleusercontent.com/a", "image/svg+xml"]]) {
    [photo, photoType] = [link, type];
    const state = await ask({ type: "sendSignIn" });
    assert.deepEqual([state.account, state.photo], ["me@example.com", null]);
    await ask({ type: "sendForget" });
  }
});

test("the popup comes back when it was closed and something is to be done there", async () => {
  await ask({ type: "sendSignIn" });
  assert.equal(popups, 1);
  openPopups = [{}];
  await ask({ type: "sendCode", code: "x" });
  assert.equal(popups, 1);
  openPopups = [];
  await ask({ type: "sendCode", code: CODE });
  assert.equal(popups, 1);
});

// ---- the menu on a video ----

const PAGE = { id: ID, url: TAB.url, tab: TAB, frameId: 0 };
const fromVideo = (more) => ask({ type: "videoSend", url: STREAM.url, ...more }, PAGE);
const noted = () =>
  chrome.storage.session.set({ "tab-7": { streams: [{ url: STREAM.url, kind: "hls", size: null, at: 1, frame: 0 }], apis: [], subtitles: [] } });

test("the menu gets the names of the devices and nothing else", async () => {
  assert.deepEqual(await ask({ type: "videoDevices" }, PAGE), { devices: [], to: null });
  assert.equal(requests.length + flows.length, 0);
  await ready();
  assert.deepEqual(await ask({ type: "videoDevices" }, PAGE), { devices: [{ id: "0a1b", name: "MacBook" }], to: "0a1b" });
});

test("sends the video of the menu to the chosen device", async () => {
  await device("2c3d", "Windows PC");
  await ready();
  await noted();
  assert.deepEqual(await fromVideo({ to: "2c3d" }), { to: "Windows PC", later: false, popup: false });
  assert.deepEqual(await opened(links()[0]), { to: "2c3d", link: LINK });
  assert.equal(popups, 0);
  assert.deepEqual(await fromVideo({ later: true }), { to: null, later: true, popup: false });
  assert.deepEqual(await opened(listed()[0]), { link: LINK });
});

test("the menu only sends videos, whatever link the message has", async () => {
  await ready();
  await noted();
  for (const url of ["https://site.example/logout", "file:///v.mp4", "javascript:v.mp4", "https://www.youtube.com/watch?v=short", "stream-player://x", undefined]) {
    assert.equal(await fromVideo({ url, link: "https://evil.example/v.mp4", stream: STREAM }), null);
  }
  assert.equal(links().length + requests.length, 0);
  // The address of a video file, as `matchVideo` takes it from the video itself.
  assert.equal((await fromVideo({ url: "https://site.example/v.mp4", link: "https://evil.example/" })).to, "MacBook");
  assert.equal((await opened(links()[0])).link, "https://site.example/v.mp4#stream-player&title=Film&page=https%3A%2F%2Fsite.example%2Fwatch");
  // Previews on YouTube are not among them, but their address is that of a video.
  assert.equal((await fromVideo({ url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" })).to, "MacBook");
});

test("from the menu, the code is asked for in the popup, and the page learns only that", async () => {
  await noted();
  assert.deepEqual(await fromVideo({}), { to: null, later: false, popup: true });
  assert.equal(popups, 1);
  assert.equal((await ask({ type: "sendCode", code: CODE })).result.to, "MacBook");
  files = [];
  assert.deepEqual(await fromVideo({}), { to: null, later: false, popup: true });
  assert.equal(popups, 2);
});

test("only scripts in pages may use the messages of the menu", async () => {
  await ready();
  for (const sender of [POPUP, { ...PAGE, id: "other" }, { ...PAGE, tab: undefined }]) {
    assert.equal(await ask({ type: "videoDevices" }, sender), "refused");
    assert.equal(await ask({ type: "videoSend", url: STREAM.url }, sender), "refused");
  }
});

test("the button on a video that can be heard takes the playlist with the sound", async () => {
  const media = (map = "") => `#EXTM3U\n${map}#EXTINF:600,\na.m4s\n#EXT-X-ENDLIST`;
  cdn = {
    "/s/master.m3u8": '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",URI="en.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=1,AUDIO="a"\n1080.m3u8?token=1',
    "/s/1080.m3u8": media(),
    "/s/en.m3u8": media(),
    "/s/lone.m3u8": media('#EXT-X-MAP:URI="init.mp4"\n'),
    "/s/init.mp4": "0000ftypiso5 moov vide avc1",
  };
  const button = async (names, sound) => {
    const streams = names.map((name, i) => ({ url: `https://cdn.example/s/${name}.m3u8`, kind: "hls", size: null, at: i, frame: 0 }));
    await chrome.storage.session.set({ "tab-7": { streams, apis: [], subtitles: [] } });
    const video = { src: "blob:x", duration: 600, main: true, sound };
    return (await ask({ type: "match", videos: [video] }, PAGE))[0]?.url ?? null;
  };
  const url = (name) => `https://cdn.example/s/${name}.m3u8`;
  // The address of the picture has got another token than in the master playlist, so its length says nothing about that one.
  assert.equal(await button(["lone", "en", "master"], true), url("master"));
  assert.equal(await button(["lone"], true), null);
  assert.equal(await button(["lone"], false), url("lone"));
  cdn = {};
});

// The extension waits up to 30 seconds for the app. Let it see the app, so the tests end at once.
after(() => {
  [inFront, openPopups] = [false, []];
});

const rest = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("the video on the page stops once the app is in front, and not before", async () => {
  [told, inFront] = [[], true];
  await ask({ type: "open", stream: STREAM, link: LINK }, PAGE);
  await rest(1200);
  // The browser still asks whether it may open the app.
  assert.deepEqual(told, [[7, "stream-player://open"]]);
  inFront = false;
  await rest(1200);
  assert.deepEqual(told.slice(1), [[7, "pause"]]);
});

test("the popup is no app: the video stops only when that is closed, too", async () => {
  [told, inFront, openPopups] = [[], false, [{}]];
  await ask({ type: "opened", tab: 7 });
  await rest(1200);
  assert.deepEqual(told, []);
  openPopups = [];
  await rest(1200);
  assert.deepEqual(told, [[7, "pause"]]);
  // A page can only stop its own videos.
  told = [];
  await ask({ type: "opened", tab: 8 }, PAGE);
  await rest(1200);
  assert.deepEqual(told, [[7, "pause"]]);
  inFront = true;
});

test("the manifest has the ID that Google knows, and no secret is in the extension", async () => {
  const folder = new URL("../extension/", import.meta.url);
  const manifest = JSON.parse(readFileSync(new URL("manifest.json", folder), "utf8"));
  const hash = await crypto.subtle.digest("SHA-256", Buffer.from(manifest.key, "base64"));
  const id = Buffer.from(hash).toString("hex").slice(0, 32).replace(/./g, (c) => String.fromCharCode(97 + parseInt(c, 16)));
  assert.equal(id, ID);
  assert.ok(manifest.permissions.includes("identity"));
  for (const name of readdirSync(folder).filter((n) => /\.(js|json|html)$/.test(n))) {
    assert.doesNotMatch(readFileSync(new URL(name, folder), "utf8"), /GOCSPX|client_secret/, name);
  }
});

test("both languages have every text that the extension uses", () => {
  const folder = new URL("../extension/", import.meta.url);
  const texts = (lang) => JSON.parse(readFileSync(new URL(`_locales/${lang}/messages.json`, folder), "utf8"));
  const [en, vi] = [texts("en"), texts("vi")];
  assert.deepEqual(Object.keys(vi).sort(), Object.keys(en).sort());
  for (const name of Object.keys(en)) assert.deepEqual(vi[name].message.match(/\$\d/g)?.sort(), en[name].message.match(/\$\d/g)?.sort(), name);
  const code = readdirSync(folder).filter((n) => n.endsWith(".js")).map((n) => readFileSync(new URL(n, folder), "utf8")).join("\n");
  for (const [, name] of code.matchAll(/\bt\("(\w+)"/g)) assert.ok(en[name], name);
  for (const [, error] of code.matchAll(/new SendError\("(\w+)"\)/g)) {
    if (!["needCode", "gone"].includes(error)) assert.ok(en[`error_${error}`], error);
  }
  assert.ok(en.error_other);
});

test("the menu of the right mouse button is grey until there is something to open", async () => {
  const from = { id: ID, tab: TAB, frameId: 0 };
  const say = (on) => new Promise((resolve) => onMessage({ type: "menuState", on }, from, resolve));
  assert.equal(menu.enabled, false);
  // The browser keeps videos apart from the page around them.
  for (const some of ["link", "page", "frame", "image", "selection", "video"]) assert.ok(menu.contexts.includes(some), some);
  await say(true);
  assert.equal(menu.enabled, true);
  await say(false);
  assert.equal(menu.enabled, false);
});

test("the menu opens the video that was under the mouse", async () => {
  told = [];
  underMouse = { stream: { url: STREAM.url, kind: "hls" }, link: LINK };
  chooseMenu({ frameId: 0 }, TAB);
  for (let i = 0; i < 100 && !told.length; i++) await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(told[0], [7, "stream-player://open"]);
});

test("a piece of a Facebook file is taken as the whole file, and one with only sound is no video", async () => {
  const at = (name) => `https://video.x.fbcdn.net/v/${name}.mp4?_nc_cat=1`;
  // Only what the server is asked for without the piece is long enough.
  cdn = { "/v/film.mp4": `0000ftypisom moov vide soun${" ".repeat(400000)}`, "/v/sound.mp4": `0000ftypisom moov soun mp4a${" ".repeat(400000)}` };
  const load = (name) =>
    received({
      tabId: 7,
      frameId: 0,
      url: `${at(name)}&bytestart=0&byteend=300`,
      method: "GET",
      type: "xmlhttprequest",
      statusCode: 200,
      timeStamp: Date.now(),
      responseHeaders: [{ name: "content-type", value: "video/mp4" }, { name: "content-length", value: "301" }],
    });
  const found = async () => (await findVideos(TAB)).streams.map((s) => s.url);
  load("sound");
  await rest(20);
  assert.deepEqual(await found(), []);
  load("film");
  await rest(20);
  assert.deepEqual(await found(), [at("film")]);
  cdn = {};
});

test("pages that are open already get the scripts when the extension is installed or updated", () => {
  assert.deepEqual(injected.slice(0, 1), [[7, [0], SCRIPTS]]);
  assert.ok(!injected.some(([id]) => id === 8));
});

test("a page that loads picture and sound as two long files gets one link with both", async () => {
  const at = (name) => `https://cdn.example/${name}.m4s?sig=1`;
  const start = (track) => `0000ftypisom moov mvhd${"\0".repeat(14)}\x03\x68\0\0\x03\x68 ${track}${" ".repeat(400000)}`;
  cdn = { "/v.m4s": start("vide hev1"), "/a.m4s": start("soun mp4a"), "/seg.m4s": "0000styp moof" };
  const load = (name, range) =>
    received({
      tabId: 7,
      frameId: 0,
      url: at(name),
      method: "GET",
      type: "xmlhttprequest",
      statusCode: 206,
      timeStamp: Date.now(),
      responseHeaders: [{ name: "content-type", value: "video/mp4" }, { name: "content-range", value: range }],
    });
  load("v", "bytes 0-1492/105223389");
  load("a", "bytes 0-1492/61172556");
  load("seg", "bytes 0-4999/5000");
  await rest(20);
  const { streams } = await findVideos(TAB);
  assert.deepEqual(streams.map((s) => [s.url, s.audio]), [[at("v"), at("a")]]);
  assert.ok(streams[0].link.includes(`&audio=${encodeURIComponent(at("a"))}`));
  cdn = {};
});

test("what a server gives only to its own page is read by that page, and the link names its site and page", async () => {
  const tab = { ...TAB, id: 31 };
  const at = (name) => `https://own.example/${name}`;
  const start = (track) => `0000ftypisom moov mvhd${"\0".repeat(14)}\x03\x68\0\0\x03\x68 ${track}`;
  const has = { [at("v.m4s")]: start("vide avc1"), [at("a.m4s")]: start("soun mp4a"), [at("live.m3u8")]: "#EXTM3U\n#EXTINF:900,\n1.ts\n" };
  const asked = [];
  asPage = ({ tabId, frameIds }, url, most) => {
    asked.push([tabId, frameIds[0], Boolean(most)]);
    return [{ result: has[url] ? { url, text: has[url] } : null }];
  };
  const load = (name, initiator) => {
    const headers = name.endsWith("m4s") ? { "content-type": "video/mp4", "content-range": "bytes 0-99/60000000" } : {};
    const responseHeaders = Object.entries(headers).map(([name, value]) => ({ name, value }));
    received({ tabId: tab.id, frameId: 2, url: at(name), method: "GET", type: "xmlhttprequest", statusCode: 206, timeStamp: Date.now(), initiator, responseHeaders });
  };
  load("v.m4s", "https://site.example");
  load("a.m4s", "https://site.example");
  await rest(20);
  const [film, ...none] = (await findVideos(tab)).streams;
  assert.deepEqual(none, []);
  assert.equal(film.blocked, undefined);
  assert.equal(film.link, `${at("v.m4s")}#stream-player&title=Film&audio=${encodeURIComponent(at("a.m4s"))}&referer=https%3A%2F%2Fsite.example%2F&page=https%3A%2F%2Fsite.example%2Fwatch`);
  assert.deepEqual(asked, [[31, 2, true], [31, 2, true]]);
  load("live.m3u8", "https://site.example");
  load("other.m3u8", "null");
  await rest(20);
  const lists = (await findVideos(tab)).streams.filter((s) => s.kind === "hls");
  assert.deepEqual(lists.map((s) => [s.url, Boolean(s.blocked)]), [[at("live.m3u8"), false], [at("other.m3u8"), true]]);
  assert.deepEqual(asked.at(-1), [31, 2, false]);
  asPage = () => [];
  // The scripts come into the frame a little later, not in the next test.
  await rest(550);
});

const SCRIPTS = ["overlay.js", "menu.js"];

test("only the main page has the scripts from the start, and players of YouTube in other pages", () => {
  const { content_scripts: all } = JSON.parse(readFileSync(new URL("../extension/manifest.json", import.meta.url)));
  assert.deepEqual(all.map((c) => c.js), [SCRIPTS, SCRIPTS]);
  assert.equal(all[0].all_frames, false);
  assert.equal(all[1].all_frames, true);
  assert.ok(all[1].matches.every((m) => /^https:\/\/\*\.youtube(-nocookie)?\.com\/embed\/\*$/.test(m)));
});

test("a frame gets the scripts when it loads a video, and only then", async () => {
  injected.length = 0;
  const load = (tabId, frameId, url, type = "application/vnd.apple.mpegurl") =>
    received({ tabId, frameId, url, method: "GET", type: "xmlhttprequest", statusCode: 200, timeStamp: Date.now(), responseHeaders: [{ name: "content-type", value: type }] });
  load(9, 0, "https://a.example/main.m3u8");
  load(9, 3, "https://a.example/ads.json", "application/json");
  load(9, 3, "https://a.example/en.vtt", "text/vtt");
  load(9, 4, "https://a.example/film.m3u8");
  load(9, 4, "https://a.example/other.m3u8");
  await rest(700);
  assert.deepEqual(injected, [[9, [4], SCRIPTS]]);
});

test("scanning again puts the scripts into the main page and frames with a video", async () => {
  injected.length = 0;
  const frame = (frameId, videos, links = []) => ({ frameId, result: { page: "https://a.example/", videos, links } });
  frames = [frame(0, 0), frame(1, 0), frame(2, 1), frame(3, 0, [["https://a.example/x.m3u8", null]]), frame(4, 0, [["https://a.example/x.js", null]]), { frameId: 5, result: null }];
  await ask({ type: "rescan", tab: 9 });
  await rest(20);
  assert.deepEqual(injected, [0, 2, 3].map((id) => [9, [id], SCRIPTS]));
  frames = [];
});

test("a video of Facebook is still sent from its menu after many others went by", async () => {
  await ready();
  const part = (video, tag) => {
    const efg = encodeURIComponent(btoa(JSON.stringify({ vencode_tag: tag, xpv_asset_id: video, video_id: video, duration_s: 74 })));
    return `https://video.x.fbcdn.net/v/${video}${tag}.mp4?_nc_cat=1&efg=${efg}`;
  };
  const tab = { ...TAB, id: 21, url: "https://www.facebook.com/" };
  const load = (video) => {
    for (const tag of ["dash_heaac_audio", "dash_h264_1080p", "dash_h264_720p", "dash_h264_360p"]) {
      received({ tabId: 21, frameId: 0, url: part(video, tag), method: "GET", type: "xmlhttprequest", statusCode: 200, timeStamp: Date.now(), responseHeaders: [{ name: "content-type", value: "video/mp4" }] });
    }
  };
  const sender = { id: ID, url: tab.url, frameId: 0, tab };
  load(1);
  await rest(20);
  const [button] = await ask({ type: "match", videos: [{ src: "blob:x", duration: 74, id: "1", main: true, sound: true }] }, sender);
  assert.equal(button.url, part(1, "dash_h264_1080p"));
  // Its sound is the first that is pushed out.
  for (let video = 2; video < 11; video++) load(video);
  received({ tabId: 21, frameId: 0, url: part(11, "dash_heaac_audio"), method: "GET", type: "xmlhttprequest", statusCode: 200, timeStamp: Date.now(), responseHeaders: [] });
  await rest(20);
  assert.equal((await ask({ type: "videoSend", url: button.url, later: true }, sender))?.later, true);
  assert.equal((await opened(listed()[0])).link, button.link);
  for (let video = 11; video < 16; video++) load(video);
  await rest(20);
  // Only what this tab was given, and never the link of the message.
  assert.equal(await ask({ type: "videoSend", url: part(99, "dash_h264_720p"), to: "0a1b" }, sender), null);
  assert.equal(await ask({ type: "videoSend", url: button.url, to: "0a1b" }, { ...sender, tab: { ...tab, id: 22 } }), null);
  assert.equal((await ask({ type: "videoSend", url: button.url, to: "0a1b", link: "https://evil.example/" }, sender))?.to, "MacBook");
  const [sent] = links();
  assert.equal((await opened(sent)).link, button.link);
  assert.match(button.link, /&audio=/);
});

test("the icon of a Facebook reel counts only that reel, also after a swipe", async () => {
  const file = (video, tag) => {
    const efg = encodeURIComponent(btoa(JSON.stringify({ vencode_tag: tag, xpv_asset_id: video * 10, video_id: video, duration_s: 9 })));
    return `https://video.x.fbcdn.net/v/${video}${tag}.mp4?efg=${efg}`;
  };
  const load = (video) => {
    for (const tag of ["dash_audio", "dash_h264_720p"])
      received({ tabId: 23, frameId: 0, url: file(video, tag), method: "GET", type: "xmlhttprequest", statusCode: 200, timeStamp: Date.now(), responseHeaders: [] });
  };
  const go = (url) => {
    openTabs = [{ id: 23, url }];
    for (const f of updated) f(23, { url });
  };
  go("https://www.facebook.com/reel/501");
  for (const video of [501, 502, 503]) load(video);
  await rest(20);
  assert.equal(badges.get(23), "1");
  // Nothing new is loaded then.
  go("https://www.facebook.com/");
  await rest(20);
  assert.equal(badges.get(23), "3");
  go("https://www.facebook.com/reel/502");
  await rest(20);
  assert.equal(badges.get(23), "1");
  openTabs = [{ id: 7 }];
});

test("a new video is found also when many other tabs have filled the memory", async () => {
  const session = chrome.storage.session;
  const before = new Map(session.data);
  const long = "x".repeat(90000);
  const stream = (at) => ({ url: `https://cdn.example/${at}.m3u8?${long}`, kind: "hls", size: null, at, frame: 0 });
  // 100 to 159 are open, the higher the newer. The others are gone, and nobody told the extension.
  openTabs = [{ id: 40 }];
  for (let id = 100; id < 160; id++) {
    openTabs.push({ id });
    session.data.set(`tab-${id}`, { streams: [stream(id)], apis: [], subtitles: [] });
  }
  for (let id = 200; id < 220; id++) session.data.set(`shown-${id}`, [stream(id)]);
  session.data.set("used", [{ url: "https://cdn.example/used", how: "open", at: 1 }]);
  session.data.set("tab-300", { streams: [], apis: [], subtitles: [], fill: "x".repeat(10485700 - (await session.getBytesInUse())) });

  received({ tabId: 40, frameId: 0, url: "https://cdn.example/new.m3u8", method: "GET", type: "xmlhttprequest", statusCode: 200, timeStamp: Date.now(), responseHeaders: [] });
  await rest(50);
  const { streams } = await findVideos({ id: 40, url: "https://new.example/", title: "New" });
  assert.deepEqual(streams.map((s) => s.url), ["https://cdn.example/new.m3u8"]);
  // Those of closed tabs go first, then the oldest. What does not belong to a tab stays.
  const names = [...session.data.keys()];
  assert.ok(!names.some((n) => /^(tab|shown)-[23]\d\d$/.test(n)));
  assert.ok(names.includes("tab-159") && !names.includes("tab-100") && names.includes("used"));
  assert.ok((await session.getBytesInUse()) < 5300000);
  session.data.clear();
  for (const [k, v] of before) session.data.set(k, v);
  openTabs = [{ id: 7 }];
});

test("a swipe changes only the address: the page looks again and gets the link of the new video", async () => {
  const tab = (n) => ({ id: 50, url: `https://reels.example/${n}`, title: `Reel ${n}`, incognito: false });
  const load = (n) => received({ tabId: 50, frameId: 0, url: `https://cdn.example/reel${n}.m3u8`, method: "GET", type: "xmlhttprequest", statusCode: 200, timeStamp: Date.now(), responseHeaders: [] });
  const match = async (n) => (await ask({ type: "match", videos: [{ src: `blob:${n}`, duration: 9, main: true }] }, { id: ID, tab: tab(n), frameId: 0 }))[0]?.url ?? null;
  const swipe = async (n) => {
    lookAgain = [];
    updated.forEach((f) => f(50, { url: tab(n).url }, tab(n)));
    await rest(600);
    assert.deepEqual(lookAgain, [50]);
  };
  cdn = Object.fromEntries([1, 2, 3].map((n) => [`/reel${n}.m3u8`, "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\na.m3u8\n"]));
  load(1);
  await rest(20);
  assert.equal(await match(1), "https://cdn.example/reel1.m3u8");
  await swipe(2);
  assert.equal(await match(2), null);
  load(2);
  await rest(20);
  assert.equal(await match(2), "https://cdn.example/reel2.m3u8");
  // The next one is loaded early: this one keeps its link.
  load(3);
  await rest(20);
  assert.equal(await match(2), "https://cdn.example/reel2.m3u8");
  await swipe(3);
  assert.equal(await match(3), "https://cdn.example/reel3.m3u8");
  await swipe(1);
  assert.equal(await match(1), "https://cdn.example/reel1.m3u8");
  // Pages change the title a little later; the link has it.
  lookAgain = [];
  updated.forEach((f) => f(50, { title: "Reel one" }, { ...tab(1), title: "Reel one" }));
  await rest(600);
  assert.deepEqual(lookAgain, [50]);
  cdn = {};
});
