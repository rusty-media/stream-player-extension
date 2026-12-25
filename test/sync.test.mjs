// node --test test/sync.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { dataKey, devices, laterFile, linkFile, MAX_LINK_FILE, open, readCode, seal, setOf } from "../extension/sync.js";

// A copy of the vectors of the app: both sides must agree on every byte.
const vectors = JSON.parse(readFileSync(new URL("sync-vectors.json", import.meta.url), "utf8"));
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const DAY = 24 * 3600 * 1000;

const hex = (bytes) => bytes && Buffer.from(bytes).toString("hex");
const bytes = (text) => new TextEncoder().encode(text);
const text = (data) => data && new TextDecoder().decode(data);
const key = await dataKey(readCode(vectors.code_text));

test("reads the code of the app, also with small letters, spaces and look-alikes", () => {
  assert.equal(hex(readCode(vectors.code_text)), vectors.code_hex);
  assert.equal(hex(readCode(` ${vectors.code_text.toLowerCase().replaceAll("-", " ")}\n`)), vectors.code_hex);
  assert.equal(hex(readCode(vectors.code_text.replaceAll("0", "O"))), vectors.code_hex);
  assert.equal(hex(readCode("0".repeat(28))), "0".repeat(32));
});

test("finds every single wrong character of a code", () => {
  const code = vectors.code_text.replaceAll("-", "");
  for (let i = 0; i < code.length; i++) {
    for (const c of ALPHABET) {
      if (c !== code[i]) assert.equal(readCode(code.slice(0, i) + c + code.slice(i + 1)), null, `${c} at ${i}`);
    }
    assert.equal(readCode(code.slice(0, i) + code.slice(i + 1)), null);
  }
  for (const wrong of ["", "đây không phải là mã đồng bộ", `${code}0`, code.replace("8", "U"), undefined]) {
    assert.equal(readCode(wrong), null);
  }
});

test("opens the file of the app", async () => {
  assert.equal(setOf(vectors.file), vectors.set);
  assert.equal(text(await open(key, vectors.set, vectors.name, vectors.file)), vectors.plain);
});

test("opens what it sealed, and never uses a nonce twice", async () => {
  const [a, b] = [await seal(key, "5e7a", "set", bytes("Đà Nẵng")), await seal(key, "5e7a", "set", bytes("Đà Nẵng"))];
  assert.equal(text(await open(key, "5e7a", "set", a)), "Đà Nẵng");
  assert.deepEqual(Object.keys(JSON.parse(a)), ["v", "set", "data"]);
  assert.notEqual(JSON.parse(a).data.slice(0, 16), JSON.parse(b).data.slice(0, 16));
});

test("does not open a file with another name, set or code, or a changed one", async () => {
  const { set, name, file } = vectors;
  const other = await dataKey(new Uint8Array(16));
  assert.equal(await open(key, set, "device-ffff", file), null);
  assert.equal(await open(key, "ffff", name, file), null);
  assert.equal(await open(key, "ffff", name, file.replace(`"${set}"`, '"ffff"')), null);
  assert.equal(await open(other, set, name, file), null);
  assert.equal(await open(key, set, name, file.replace("AQID", "AQIE")), null);
});

test("tells a newer format from a damaged file", async () => {
  const code = (file) => {
    try {
      return setOf(file);
    } catch (e) {
      return e.code;
    }
  };
  assert.equal(code('{"v":2,"anything":1}'), "newer");
  for (const bad of ["", "null", "[]", "{}", '{"v":1,"set":"a"}', '{"v":1,"set":5,"data":"AQIDBAUGBwgJCgsM"}', '{"v":1,"set":"a","data":"?"}', '{"v":1,"set":"a","data":"AQID"}', '{"v":0.5,"set":"a","data":"AQIDBAUGBwgJCgsM"}']) {
    assert.equal(code(bad), "damaged", bad);
    assert.equal(await open(key, "a", "set", bad), null);
  }
});

test("the key cannot be exported", async () => {
  assert.equal(key.extractable, false);
  await assert.rejects(crypto.subtle.exportKey("raw", key));
});

const file = (id, age, device = { id, name: `PC ${id}`, kind: "windows" }) => ({
  name: `device-${id}`,
  modified: 100 * DAY - age,
  plain: bytes(JSON.stringify({ device, book: {} })),
});

test("lists the devices of the last 30 days, the last chosen one first, then the newest", () => {
  const files = [file("a", 3 * DAY), file("b", DAY), file("c", 30 * DAY), file("d", 30 * DAY + 1)];
  assert.deepEqual(devices(files, 100 * DAY).map((d) => d.id), ["b", "a", "c"]);
  assert.deepEqual(devices(files, 100 * DAY, "c").map((d) => d.id), ["c", "b", "a"]);
  assert.deepEqual(devices(files, 100 * DAY, "d").map((d) => d.id), ["b", "a", "c"]);
  assert.deepEqual(devices(files, 100 * DAY)[0], { id: "b", name: "PC b", kind: "windows" });
});

test("leaves out files that are not of a device, or not readable", () => {
  const bad = [
    { ...file("a", 0), plain: null },
    { ...file("b", 0), plain: bytes("no json") },
    { ...file("c", 0), plain: bytes("null") },
    { ...file("d", 0), name: "link-d" },
    file("e", 0, { id: "f", name: "Not e", kind: "macos" }),
    file("g", 0, { id: "g", name: 5, kind: "macos" }),
  ];
  assert.deepEqual(devices(bad, 100 * DAY), []);
  // Drive may have the file of a device twice for a moment.
  assert.equal(devices([file("a", 5), file("a", 1)], 100 * DAY).length, 1);
});

test("of files with the same name and kind only the newest is offered, also if the older one was chosen last", () => {
  const mac = (id, kind = "macos") => ({ id, name: "MacBook", kind });
  const files = [file("old", 2 * DAY, mac("old")), file("new", DAY, mac("new")), file("win", 3 * DAY, mac("win", "windows"))];
  assert.deepEqual(devices(files, 100 * DAY).map((d) => d.id), ["new", "win"]);
  assert.deepEqual(devices(files, 100 * DAY, "old").map((d) => d.id), ["new", "win"]);
});

test("makes a file for a link", async () => {
  const link = "https://example.com/v.m3u8#stream-player&title=Đà Nẵng";
  const { name, body } = await linkFile(key, "5e7a", "0a1b", link);
  assert.match(name, /^link-[0-9a-f]{32}$/);
  assert.equal(setOf(body), "5e7a");
  assert.equal(text(await open(key, "5e7a", name, body)), JSON.stringify({ to: "0a1b", link }));
  assert.ok(!body.includes("example"));
  assert.notEqual((await linkFile(key, "5e7a", "0a1b", link)).name, name);
});

test("refuses a link whose file is over 64 KB", async () => {
  assert.equal(MAX_LINK_FILE, 65536);
  const { body } = await linkFile(key, "5e7a", "0a1b", "x".repeat(48000));
  assert.ok(body.length <= MAX_LINK_FILE);
  await assert.rejects(linkFile(key, "5e7a", "0a1b", "x".repeat(49200)), { code: "tooLarge" });
});

test("makes a file for the watch list, which is for no single device", async () => {
  const link = "https://example.com/v.mp4";
  const { name, body } = await laterFile(key, "5e7a", link);
  assert.match(name, /^later-[0-9a-f]{32}$/);
  assert.equal(text(await open(key, "5e7a", name, body)), JSON.stringify({ link }));
  await assert.rejects(laterFile(key, "5e7a", "x".repeat(49200)), { code: "tooLarge" });
});

for (const what of ["link_file", "later_file"]) {
  test(`opens the ${what} among the vectors`, async () => {
    const { set, name, plain, file } = vectors[what];
    assert.equal(text(await open(key, set, name, file)), plain);
  });
}
