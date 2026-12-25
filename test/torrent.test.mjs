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

let opened, asked, told, patched, answers, page;
globalThis.chrome = {
  scripting: { executeScript: async ({ target }) => void patched.push(target) },
  tabs: {
    update: async (id, { url }) => void opened.push([id, url]),
    sendMessage: async (id, { type }, { frameId }) => {
      told.push([type, frameId]);
      return page[type];
    },
  },
};
globalThis.fetch = async (url, { credentials }) => {
  asked.push([url, credentials]);
  const answer = answers(url, credentials);
  if (!answer) throw new TypeError("Failed to fetch");
  const { body, status = 200, final = url } = answer;
  return Object.defineProperty(new Response(body, { status }), "url", { value: final });
};
const { magnetOf, openClicked } = await import("../extension/torrent.js");

beforeEach(() => {
  [opened, asked, told, patched, page] = [[], [], [], [], {}];
  answers = () => ({ body: torrent() });
});

const FILE = "https://site.example/get/film.torrent?k=1";
const PHP = "https://site.example/download.php?id=5";
const MAGNET = "magnet:?xt=urn:btih:abc&dn=x";
const inApp = (link) => `stream-player://open?url=${encodeURIComponent(link)}`;
const choose = (info, tab) => openClicked({ frameId: 2, ...info }, { id: 7, incognito: false, ...tab });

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

test("opens a magnet link that was clicked at once", async () => {
  await choose({ linkUrl: MAGNET });
  assert.deepEqual(opened, [[7, inApp(MAGNET)]]);
  assert.deepEqual([asked, told], [[], []]);
});

test("opens a torrent file, if the app can load it without cookies", async () => {
  await choose({ linkUrl: FILE });
  assert.deepEqual(opened, [[7, inApp(FILE)]]);
  assert.deepEqual(asked, [[FILE, "omit"]]);
});

test("takes the address after redirects, as the app knows a torrent by its name", async () => {
  answers = () => ({ body: torrent(), final: FILE });
  await choose({ linkUrl: PHP });
  assert.deepEqual(opened, [[7, inApp(FILE)]]);
});

test("makes a magnet link for a torrent behind a sign-in, but not in a private window", async () => {
  answers = (url, credentials) => ({ body: credentials === "include" ? torrent() : "<html>Please sign in" });
  await choose({ linkUrl: PHP });
  assert.ok(opened[0][1].startsWith(inApp(`magnet:?xt=urn:btih:${HASH}`)));
  // This worker only has the cookies of the normal windows.
  [opened, asked] = [[], []];
  await choose({ linkUrl: PHP }, { incognito: true });
  assert.deepEqual([opened, asked], [[], [[PHP, "omit"]]]);
});

test("finds the link in the page around a button", async () => {
  page.torrentLinks = ["https://site.example/about", MAGNET];
  answers = () => ({ body: "<html>" });
  await choose({});
  assert.deepEqual(opened, [[7, inApp(MAGNET)]]);
  assert.deepEqual(told, [["torrentLinks", 2]]);
  assert.equal(patched.length, 0);
});

test("clicks a button that does not tell its link", async () => {
  page = { torrentLinks: [], torrentClick: FILE };
  await choose({});
  assert.deepEqual(opened, [[7, inApp(FILE)]]);
  assert.deepEqual(patched, [{ tabId: 7, frameIds: [2] }]);
});

test("says so if there is no torrent", async () => {
  page = { torrentLinks: [], torrentClick: null };
  await choose({ linkUrl: "javascript:void(0)" });
  answers = () => null;
  await choose({ linkUrl: PHP });
  assert.equal(opened.length, 0);
  assert.deepEqual(told.filter(([type]) => type === "torrentNone").length, 2);
});
