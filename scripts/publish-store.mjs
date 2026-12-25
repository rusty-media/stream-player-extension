// Uploads a package to the Chrome Web Store and sends it to the review.
// node scripts/publish-store.mjs <store package.zip>, with CWS_TOKEN, CWS_PUBLISHER_ID and CWS_ITEM_ID.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const API = "https://chromewebstore.googleapis.com";
const PAUSE = 5000;
const MAX_LOOKS = 60;
/** The store has a version with one of these, or will have it without us. */
const THERE = ["PENDING_REVIEW", "STAGED", "PUBLISHED", "PUBLISHED_TO_TESTERS"];

/** Gives the state of the version in the store. */
export async function publish({ item, publisher, token, zip, version, fetch = globalThis.fetch, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const name = `publishers/${publisher}/items/${item}`;
  const call = async (what, { method = "POST", path = "v2", body } = {}) => {
    const answer = await fetch(`${API}/${path}/${name}:${what}`, { method, headers: { authorization: `Bearer ${token}` }, body });
    const text = await answer.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(`${what}: ${answer.status}, not an answer of the store`);
    }
    if (!answer.ok) throw new Error(`${what}: ${answer.status} ${json.error?.message ?? ""}`);
    return json;
  };
  const status = () => call("fetchStatus", { method: "GET" });

  // So that a job that failed later can run again.
  const { submittedItemRevisionStatus: submitted, publishedItemRevisionStatus: published } = await status();
  for (const some of [submitted, published]) {
    if (THERE.includes(some?.state) && some.distributionChannels?.some((c) => c.crxVersion === version)) return some.state;
  }

  let { uploadState: state } = await call("upload", { path: "upload/v2", body: zip });
  for (let looks = 0; state === "IN_PROGRESS"; looks++) {
    if (looks === MAX_LOOKS) throw new Error("upload: the store takes too long");
    await wait(PAUSE);
    state = (await status()).lastAsyncUploadState;
  }
  if (state !== "SUCCEEDED") throw new Error(`upload: ${state}. The developer dashboard tells more.`);

  const { state: sent } = await call("publish");
  if (!THERE.includes(sent)) throw new Error(`publish: ${sent}. The developer dashboard tells more.`);
  return sent;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { CWS_TOKEN: token, CWS_PUBLISHER_ID: publisher, CWS_ITEM_ID: item } = process.env;
  const [, , file] = process.argv;
  if (!token || !publisher || !item || !file) {
    console.error("Needs a package, CWS_TOKEN, CWS_PUBLISHER_ID and CWS_ITEM_ID");
    process.exit(2);
  }
  const { version } = JSON.parse(readFileSync(new URL("../extension/manifest.json", import.meta.url), "utf8"));
  try {
    console.log(`${version}: ${await publish({ item, publisher, token, zip: readFileSync(file), version })}`);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
