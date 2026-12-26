// node --test test/release.test.mjs
// The package for the store, and sending it there with a pretended store.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { beforeEach } from "node:test";
import { publish } from "../scripts/publish-store.mjs";

const ROOT = new URL("..", import.meta.url).pathname;
const API = "https://chromewebstore.googleapis.com";
const ITEM = "publishers/pub/items/abc";
const manifest = JSON.parse(readFileSync(`${ROOT}extension/manifest.json`, "utf8"));

let calls, store;
const fetch = async (url, { method, headers, body }) => {
  assert.equal(headers.authorization, "Bearer T");
  const [, call] = url.match(/:(\w+)$/);
  calls.push([call, method, url, body]);
  const answer = store[call].length > 1 ? store[call].shift() : store[call][0];
  return new Response(typeof answer === "string" ? answer : JSON.stringify(answer), { status: answer.error?.code ?? 200 });
};
const run = () => publish({ item: "abc", publisher: "pub", token: "T", zip: Buffer.from("zip"), version: "1.2.3", fetch, wait: async () => {} });
const names = () => calls.map(([call]) => call);

beforeEach(() => {
  calls = [];
  store = { fetchStatus: [{}], upload: [{ uploadState: "SUCCEEDED", crxVersion: "1.2.3" }], publish: [{ state: "PENDING_REVIEW" }] };
});

test("uploads the package and sends it to the review", async () => {
  assert.equal(await run(), "PENDING_REVIEW");
  assert.deepEqual(calls.map(([, method, url]) => [method, url]), [
    ["GET", `${API}/v2/${ITEM}:fetchStatus`],
    ["POST", `${API}/upload/v2/${ITEM}:upload`],
    ["POST", `${API}/v2/${ITEM}:publish`],
  ]);
  assert.equal(String(calls[1][3]), "zip");
});

test("waits until the store has looked at the package", async () => {
  store.upload = [{ uploadState: "IN_PROGRESS" }];
  store.fetchStatus = [{}, { lastAsyncUploadState: "IN_PROGRESS" }, { lastAsyncUploadState: "SUCCEEDED" }];
  await run();
  assert.deepEqual(names(), ["fetchStatus", "upload", "fetchStatus", "fetchStatus", "publish"]);
});

test("does not publish what the store could not read", async () => {
  store.upload = [{ uploadState: "FAILED" }];
  await assert.rejects(run(), /FAILED/);
  store.upload = [{ uploadState: "IN_PROGRESS" }];
  store.fetchStatus = [{}, { lastAsyncUploadState: "IN_PROGRESS" }];
  await assert.rejects(run(), /too long/);
  assert.ok(!names().includes("publish"));
});

test("does nothing if the store already has this version", async () => {
  for (const [name, state] of [["submittedItemRevisionStatus", "PENDING_REVIEW"], ["publishedItemRevisionStatus", "PUBLISHED"]]) {
    calls = [];
    store.fetchStatus = [{ [name]: { state, distributionChannels: [{ crxVersion: "1.2.3" }] } }];
    assert.equal(await run(), state);
    assert.deepEqual(names(), ["fetchStatus"]);
  }
});

test("a rejected version can be sent again", async () => {
  store.fetchStatus = [{ submittedItemRevisionStatus: { state: "REJECTED", distributionChannels: [{ crxVersion: "1.2.3" }] } }];
  assert.equal(await run(), "PENDING_REVIEW");
});

test("tells what the store says, but not the token", async () => {
  store.upload = [{ error: { code: 400, message: "Version must be higher" } }];
  await assert.rejects(run(), (e) => /upload.*400.*Version must be higher/.test(e.message) && !e.message.includes("Bearer"));
  store.upload = ["<html>"];
  await assert.rejects(run(), /upload/);
  store.upload = [{ uploadState: "SUCCEEDED" }];
  store.publish = [{ state: "REJECTED" }];
  await assert.rejects(run(), /REJECTED/);
});

/** The package that the script makes, as a list of its files and its manifest. */
function pack(version, ...args) {
  const env = { ...process.env, VERSION: version };
  const zip = execFileSync(`${ROOT}scripts/package.sh`, args, { encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"] }).trim();
  const list = execFileSync("unzip", ["-Z1", zip], { encoding: "utf8" }).trim().split("\n").sort();
  return { zip, list, manifest: JSON.parse(execFileSync("unzip", ["-p", zip, "manifest.json"], { encoding: "utf8" })) };
}

test("the packages get the version of the release, and the one for the store has no key", () => {
  const before = readFileSync(`${ROOT}extension/manifest.json`, "utf8");
  const [usual, forStore] = [pack("12.3.45"), pack("12.3.45", "--store")];
  const { key, version_name, ...rest } = manifest;
  assert.ok(key);
  assert.equal(version_name, "dev");
  assert.deepEqual(usual.manifest, { ...rest, key, version: "12.3.45" });
  assert.deepEqual(forStore.manifest, { ...rest, version: "12.3.45", content_scripts: rest.content_scripts.slice(0, 1) });
  assert.match(usual.zip, /\/dist\/stream-player-extension-12\.3\.45\.zip$/);
  assert.match(forStore.zip, /-12\.3\.45-store\.zip$/);
  assert.deepEqual(usual.list, forStore.list);
  assert.equal(readFileSync(`${ROOT}extension/manifest.json`, "utf8"), before);
  for (const { zip } of [usual, forStore]) rmSync(zip);
});

test("the package for the store has nothing for YouTube, and the usual one is complete", async () => {
  const dir = mkdtempSync(join(tmpdir(), "store-"));
  const packages = [pack("12.3.46"), pack("12.3.46", "--store")];
  try {
    const [usual, store] = packages.map(({ zip }, i) => {
      execFileSync("unzip", ["-q", zip, "-d", join(dir, String(i))]);
      return join(dir, String(i));
    });
    const scripts = readdirSync(store).filter((f) => f.endsWith(".js"));
    const read = (from, file) => readFileSync(join(from, file), "utf8");
    for (const file of scripts) {
      execFileSync(process.execPath, ["--check", "--input-type=module"], { input: read(store, file) });
      assert.ok(!read(store, file).includes("Not in the store"), file);
      assert.equal(read(usual, file), read(`${ROOT}extension`, file), file);
    }
    for (const file of ["menu.js", "overlay.js", "manifest.json"]) assert.doesNotMatch(read(store, file), /youtube(\S{0,20})?\\?\.com|youtu\\?\.be/, file);
    const { youtubePage, classify } = await import(join(store, "links.js"));
    const page = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
    assert.equal(youtubePage(page), null);
    assert.equal((await import(join(usual, "links.js"))).youtubePage(page), page);
    // Nor does it take a link of its files instead.
    for (const url of ["https://r1.googlevideo.com/videoplayback?x=1", "https://manifest.googlevideo.com/api/manifest/hls/x.m3u8", "https://www.youtube.com/api/timedtext.vtt"])
      assert.equal(classify({ url, contentType: "video/mp4" }), null, url);
    assert.equal(classify({ url: "https://a.example/film.m3u8" }), "hls");
  } finally {
    for (const { zip } of packages) rmSync(zip);
    rmSync(dir, { recursive: true });
  }
});

test("a package without a version stays a dev one, and a wrong version makes none", () => {
  const { zip, manifest: packed } = pack("");
  assert.match(zip, /-dev\.zip$/);
  assert.deepEqual(packed, manifest);
  for (const wrong of ["1.2", "v1.2.3", '1.2.3", "x": "']) assert.throws(() => pack(wrong), wrong);
});
