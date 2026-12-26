// node --test test/update.test.mjs
// The number of the next release, and the check for a new version with a pretended GitHub.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { beforeEach } from "node:test";
import { nextVersion } from "../scripts/next-version.mjs";
import { newVersion } from "../extension/update.js";

// ---- the number ----

const out = (tagName) => ({ tagName, isDraft: false });
const draft = (tagName) => ({ tagName, isDraft: true });

test("the next version is the last published one, raised in the chosen part", () => {
  // The highest, not the first of the list.
  const releases = [out("v0.9.2"), out("v0.10.1"), out("v0.2.0")];
  assert.equal(nextVersion({ releases, part: "patch" }), "0.10.2");
  assert.equal(nextVersion({ releases, part: "minor" }), "0.11.0");
  assert.equal(nextVersion({ releases, part: "major" }), "1.0.0");
  assert.equal(nextVersion({ releases: [], part: "minor" }), "0.1.0");
});

test("a draft keeps its number until it is published", () => {
  assert.equal(nextVersion({ releases: [draft("v0.5.0"), out("v0.4.0")], part: "major" }), "0.5.0");
  assert.equal(nextVersion({ releases: [out("v0.5.0"), out("v0.4.0")], part: "patch" }), "0.5.1");
  // One that was forgotten is not taken again.
  assert.equal(nextVersion({ releases: [draft("v0.3.0"), out("v0.4.0")], part: "patch" }), "0.4.1");
});

test("a commit that is released already keeps its version", () => {
  assert.equal(nextVersion({ releases: [draft("v0.6.0"), out("v0.5.0")], tags: ["other", "v0.5.0"], part: "patch" }), "0.5.0");
});

test("other names of releases do not count, and a wrong part is an error", () => {
  assert.equal(nextVersion({ releases: [out("nightly"), out("v2.0.0-beta"), out("v0.4.0")], part: "patch" }), "0.4.1");
  assert.throws(() => nextVersion({ releases: [], part: "big" }), /big/);
});

// ---- the check ----

const HOUR = 3600000;
const PAGE = "https://github.com/rusty-media/stream-player-extension/releases";
/** What GitHub answers after it has led on to that address. */
const at = (url, status = 200) => Object.defineProperty(new Response(null, { status }), "url", { value: url });
let manifest, kept, calls, github;
globalThis.chrome = {
  runtime: { getManifest: () => manifest },
  storage: { local: { get: async (k) => (k in kept ? { [k]: structuredClone(kept[k]) } : {}), set: async (v) => void Object.assign(kept, structuredClone(v)) } },
};
globalThis.fetch = async (url, options) => {
  calls.push([url, options]);
  return github();
};
beforeEach(() => {
  [manifest, kept, calls] = [{ version: "0.9.0" }, {}, []];
  github = () => at(`${PAGE}/tag/v0.10.0`);
});

test("tells about a newer release, with a link to it", async () => {
  assert.deepEqual(await newVersion(), { version: "0.10.0", link: "https://github.com/rusty-media/stream-player-extension/releases/tag/v0.10.0" });
  const [[url, options]] = calls;
  assert.equal(url, `${PAGE}/latest`);
  assert.equal(options.credentials, "omit");
  assert.equal(options.referrerPolicy, "no-referrer");
  // Only the address counts, not the page.
  assert.equal(options.method, "HEAD");
});

test("says nothing if this is the latest one, or a newer one", async () => {
  for (const version of ["0.10.0", "0.11.0", "1.0.0"]) {
    [manifest, kept] = [{ version }, {}];
    assert.equal(await newVersion(), null, version);
  }
});

test("asks at most once a day, and forgets the news once it is installed", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1e12 });
  await newVersion();
  t.mock.timers.tick(23 * HOUR);
  assert.equal((await newVersion()).version, "0.10.0");
  assert.equal(calls.length, 1);
  manifest = { version: "0.10.0" };
  assert.equal(await newVersion(), null);
  t.mock.timers.tick(2 * HOUR);
  await newVersion();
  assert.equal(calls.length, 2);
});

test("is quiet if GitHub does not answer, or answers something else", async () => {
  const answers = [
    () => Promise.reject(new TypeError("offline")),
    () => at(`${PAGE}/tag/v0.10.0`, 429),
    // No release yet.
    () => at(PAGE),
    () => at(`${PAGE}/tag/nightly`),
    () => at("https://wifi.example/login?to=/releases/tag/v1.0.0"),
  ];
  for (const answer of answers) {
    [kept, github] = [{}, answer];
    assert.equal(await newVersion(), null);
  }
  // Not again each time the popup opens.
  await newVersion();
  assert.equal(calls.length, answers.length);
});

test("does not ask in a copy of the repository or if the store updates it", async () => {
  for (const more of [{ version_name: "dev" }, { update_url: "https://clients2.google.com/service/update2/crx" }]) {
    manifest = { version: "0.0.1", ...more };
    assert.equal(await newVersion(), null);
  }
  assert.equal(calls.length, 0);
  assert.equal(JSON.parse(readFileSync(new URL("../extension/manifest.json", import.meta.url), "utf8")).version_name, "dev");
});
