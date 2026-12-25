// node --test test/release.test.mjs
// The package for the store, and sending it there with a pretended store.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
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

test("the package for the store has no key, and the usual one keeps it", () => {
  const read = (...args) => {
    const zip = execFileSync(`${ROOT}scripts/package.sh`, args, { encoding: "utf8" }).trim();
    const list = execFileSync("unzip", ["-Z1", zip], { encoding: "utf8" }).trim().split("\n").sort();
    return { zip, list, manifest: JSON.parse(execFileSync("unzip", ["-p", zip, "manifest.json"], { encoding: "utf8" })) };
  };
  const [usual, forStore] = [read(), read("--store")];
  assert.deepEqual(usual.manifest, manifest);
  const { key, ...rest } = manifest;
  assert.ok(key);
  assert.deepEqual(forStore.manifest, rest);
  assert.notEqual(usual.zip, forStore.zip);
  assert.deepEqual(usual.list, forStore.list);
  assert.deepEqual(JSON.parse(readFileSync(`${ROOT}extension/manifest.json`, "utf8")), manifest);
});
