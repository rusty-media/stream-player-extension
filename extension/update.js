// Whether there is a newer version. The extension cannot install it: whoever installed it from a zip file replaces the files.

const RELEASES = "https://github.com/rusty-media/stream-player-extension/releases";
const LATEST = "update";
const DAY = 24 * 60 * 60 * 1000;

const read = (version) => /^(\d+)\.(\d+)\.(\d+)$/.exec(version ?? "")?.slice(1).map(Number);

/**
 * The latest release, or null. The page leads on to that release; drafts do not count. Not the interface of GitHub: it takes
 * only 60 questions an hour from one address, which many people may share.
 */
async function ask() {
  try {
    const { ok, url } = await fetch(`${RELEASES}/latest`, {
      method: "HEAD",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      signal: AbortSignal.timeout(5000),
    });
    const start = `${RELEASES}/tag/v`;
    const version = ok && url.startsWith(start) ? url.slice(start.length) : null;
    return read(version) ? version : null;
  } catch {
    return null;
  }
}

/** A newer version and the page to get it from, or null. Asks GitHub at most once a day. */
export async function newVersion() {
  const { version, version_name: name, update_url: store } = chrome.runtime.getManifest();
  // A copy of the repository has no version, and the browser updates what came from the store.
  if (name || store) return null;
  let last = (await chrome.storage.local.get(LATEST))[LATEST];
  if (!last || Math.abs(Date.now() - last.at) >= DAY) {
    last = { at: Date.now(), version: await ask() };
    await chrome.storage.local.set({ [LATEST]: last });
  }
  const [mine, latest] = [read(version), read(last.version)];
  if (!mine || !latest) return null;
  const newer = latest[0] - mine[0] || latest[1] - mine[1] || latest[2] - mine[2];
  return newer > 0 ? { version: last.version, link: `${RELEASES}/tag/v${last.version}` } : null;
}
