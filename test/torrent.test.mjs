// node --test test/torrent.test.mjs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test, { beforeEach } from "node:test";

/** Writes the format of torrent files. */
const code = (v) => {
  if (Buffer.isBuffer(v)) return Buffer.concat([Buffer.from(`${v.length}:`), v]);
  if (typeof v === "string") return code(Buffer.from(v));
  if (typeof v === "number") return Buffer.from(`i${v}e`);
  if (Array.isArray(v)) return Buffer.concat([Buffer.from("l"), ...v.map(code), Buffer.from("e")]);
  return Buffer.concat([Buffer.from("d"), ...Object.keys(v).sort().flatMap((k) => [code(k), code(v[k])]), Buffer.from("e")]);
};
const INFO = { name: "Phim Đà Nẵng", "piece length": 16384, length: 5, pieces: Buffer.alloc(20, 200) };
const torrent = (more = {}, info = {}) => code({ announce: "udp://t.example:80/announce", info: { ...INFO, ...info }, ...more });
const HASH = createHash("sha1").update(code(INFO)).digest("hex");

let store, opened, cancelled, erased, answers, asked;
globalThis.chrome = {
  runtime: { id: "me" },
  storage: { local: { get: async (name) => (name in store ? { [name]: store[name] } : {}) } },
  tabs: {
    query: async () => [{ id: 7 }],
    update: async (id, { url }) => void opened.push([id, url]),
  },
  downloads: { cancel: async (id) => void cancelled.push(id), erase: async ({ id }) => void erased.push(id) },
};
globalThis.fetch = async (url, { credentials }) => {
  asked.push([url, credentials]);
  const answer = answers(url, credentials);
  if (!answer) throw new TypeError("Failed to fetch");
  const { body, status = 200, final = url } = answer;
  return Object.defineProperty(new Response(body, { status }), "url", { value: final });
};
const { isTorrent, magnetOf, takeDownload, takeMagnet } = await import("../extension/torrent.js");

beforeEach(() => {
  [store, opened, cancelled, erased, asked] = [{}, [], [], [], []];
  answers = () => ({ body: torrent() });
});

const FILE = "https://site.example/get/film.torrent?k=1";
const PHP = "https://site.example/download.php?id=5";
const inApp = (link) => `stream-player://open?url=${encodeURIComponent(link)}`;
const item = (more) => ({ id: 3, url: FILE, finalUrl: FILE, mime: "application/x-bittorrent", filename: "film.torrent", ...more });

/** What the browser sees: whether it had to wait, and whether the download goes on. */
async function download(more) {
  let goesOn = 0;
  const waits = takeDownload(item(more), () => goesOn++);
  for (let i = 0; waits && !goesOn && i < 200; i++) await new Promise((r) => setTimeout(r, 5));
  return { waits: waits === true, goesOn, cancelled: cancelled.length };
}

test("knows a torrent by its type or name", () => {
  assert.ok(isTorrent(item({ filename: "", finalUrl: PHP, url: PHP })));
  for (const more of [{ filename: "C:\\x\\Film.TORRENT" }, { finalUrl: FILE }]) {
    assert.ok(isTorrent(item({ mime: "application/octet-stream", filename: "", finalUrl: PHP, url: PHP, ...more })));
  }
  assert.ok(!isTorrent(item({ mime: "application/zip", filename: "film.torrent.zip", finalUrl: PHP, url: PHP })));
});

test("reads the hash, the name and the trackers of a torrent", async () => {
  const link = await magnetOf(torrent({ "announce-list": [["udp://t.example:80/announce", "https://u.example/a"], ["file:///etc/hosts"]], zzz: [1, { a: "b" }] }));
  const about = new URL(link).searchParams;
  assert.ok(link.startsWith(`magnet:?xt=urn:btih:${HASH}&`));
  assert.equal(about.get("dn"), "Phim Đà Nẵng");
  assert.deepEqual(about.getAll("tr"), ["udp://t.example:80/announce", "https://u.example/a"]);
});

test("makes no magnet link of what is damaged, private, or only of version 2", async () => {
  const good = torrent();
  for (const bad of [good.subarray(0, -9), Buffer.from("<html>"), Buffer.alloc(0), code({ a: 1 }), Buffer.from("d4:info999999999:x"), Buffer.from("l".repeat(100000))]) {
    assert.equal(await magnetOf(bad), null);
  }
  // Their trackers do not allow other ways to find peers, which a magnet link would need.
  assert.equal(await magnetOf(torrent({}, { private: 1 })), null);
  const { pieces, ...second } = INFO;
  assert.equal(await magnetOf(code({ info: { ...second, "meta version": 2 } })), null);
});

test("a download of a torrent goes to the app instead", async () => {
  assert.deepEqual(await download(), { waits: true, goesOn: 1, cancelled: 1 });
  assert.deepEqual(opened, [[7, inApp(FILE)]]);
  assert.deepEqual([cancelled, erased], [[3], [3]]);
  // The app gets it without the cookies, so this has to work without them.
  assert.deepEqual(asked, [[FILE, "omit"]]);
});

test("takes the address after redirects, as the app knows a torrent by its name", async () => {
  answers = () => ({ body: torrent(), final: FILE });
  await download({ url: PHP, finalUrl: PHP });
  assert.deepEqual(opened, [[7, inApp(FILE)]]);
});

test("leaves other downloads, its own ones and those from memory alone", async () => {
  for (const more of [{ mime: "application/zip", filename: "a.zip", url: "https://a.b/a.zip", finalUrl: "https://a.b/a.zip" }, { byExtensionId: "me" }, { url: "blob:https://a.b/1", finalUrl: "blob:https://a.b/1" }]) {
    assert.deepEqual(await download(more), { waits: false, goesOn: 0, cancelled: 0 });
  }
  assert.equal(asked.length, 0);
});

test("switched off, the browser downloads as always", async () => {
  store = { torrents: { files: false, magnets: true } };
  assert.deepEqual(await download(), { waits: true, goesOn: 1, cancelled: 0 });
  assert.equal(asked.length, 0);
});

test("what the app could not load goes on as a normal download", async () => {
  for (const answer of [null, { body: "<html>Please sign in" }, { body: "", status: 403 }]) {
    answers = () => answer;
    assert.deepEqual(await download(), { waits: true, goesOn: 1, cancelled: 0 });
  }
  store = { torrents: { files: true, magnets: false } };
  answers = () => ({ body: torrent() });
  assert.deepEqual(await download({ url: PHP, finalUrl: PHP }), { waits: true, goesOn: 1, cancelled: 0 });
  assert.equal(opened.length, 0);
});

test("with magnet links, also torrents behind a sign-in or with another name", async () => {
  answers = (url, credentials) => ({ body: credentials === "include" ? torrent() : "<html>Please sign in" });
  assert.equal((await download({ url: PHP, finalUrl: PHP })).cancelled, 1);
  assert.ok(opened[0][1].startsWith(inApp(`magnet:?xt=urn:btih:${HASH}`)));
  // This worker only has the cookies of the normal windows.
  asked = [];
  assert.deepEqual(await download({ incognito: true }), { waits: true, goesOn: 1, cancelled: 1 });
  assert.deepEqual(asked.map(([, credentials]) => credentials), ["omit"]);
});

test("opens a magnet link in the tab where it was clicked, if that is on", async () => {
  const link = "magnet:?xt=urn:btih:abc&dn=x";
  store = { torrents: { files: true, magnets: false } };
  assert.equal(await takeMagnet(link, 9), false);
  store = {};
  assert.equal(await takeMagnet(link, 9), true);
  assert.equal(await takeMagnet("https://a.b/", 9), false);
  assert.deepEqual(opened, [[9, inApp(link)]]);
});
