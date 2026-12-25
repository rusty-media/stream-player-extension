// Sends a link to a device of the user. It runs in the background, as the popup closes when the window of
// Google opens: the popup asks, and reads the result, maybe only when it is opened again.

import { Drive, forget, keep, kept } from "./drive.js";
import { markUsed } from "./find.js";
import { dataKey, devices, isDevice, laterFile, linkFile, open, readCode, SendError, SET, setOf } from "./sync.js";

// Both in `storage.session`: the link that waits for the code or for a device, and how the last try ended.
const WAITING = "sendWaiting";
const RESULT = "sendResult";
/** After this time nobody expects the link to be sent any more. */
const PATIENCE = 10 * 60 * 1000;
/** How long the popup tells what became of it. */
const NEWS = 2 * 60 * 1000;

const session = chrome.storage.session;

async function read(name) {
  const entry = (await session.get(name))[name];
  return entry && Date.now() - entry.at < (name === RESULT ? NEWS : PATIENCE) ? entry : null;
}

/** The device chosen last, or the only one. `found` begins with the last one. */
const chosen = (found, last) => found.find((d) => d.id === last) ?? (found.length === 1 ? found[0] : null);

let busy = false;
/** The search for new devices, which runs beside the rest and shows no errors. */
let looking = Promise.resolve();

/** Everything that the popup shows. Asks nobody. */
async function state() {
  const { account, photo, key, devices: found = [], last } = await kept();
  return {
    ready: Boolean(key),
    account: account ?? null,
    photo: photo ?? null,
    devices: found,
    to: chosen(found, last),
    ask: (await read(WAITING))?.for ?? null,
    result: await read(RESULT),
    busy,
  };
}

/** One thing at a time, so that a second click does not send twice. `work` may return what became of it. */
async function run(work) {
  if (busy) return state();
  busy = true;
  let result;
  try {
    await looking;
    await session.remove(RESULT);
    result = await work();
  } catch (e) {
    result = { error: e instanceof SendError ? e.code : "other" };
  } finally {
    busy = false;
  }
  await session.set({ [RESULT]: result ? { ...result, at: Date.now() } : null });
  return state();
}

/** The file `set` that counts: the oldest one, as in the app. */
function setFile(files) {
  const [first] = files.filter((f) => f.name === SET).sort((a, b) => a.created - b.created || (a.id < b.id ? -1 : 1));
  if (!first) throw new SendError("noSet");
  return first;
}

/** Checks the key and looks for the devices. */
async function refresh(drive) {
  const { files, now } = await drive.list();
  const file = setFile(files);
  const { key: old, last } = await kept();
  if (old?.file !== file.id) {
    const text = await drive.read(file.id);
    const set = setOf(text);
    // Somebody may have started again with a new code.
    if (!old || !(await open(old.key, set, SET, text))) throw new SendError("needCode");
    await keep("key", { key: old.key, set, file: file.id });
  }
  const { key, set } = (await kept()).key;
  const plain = async (f) => {
    try {
      return { ...f, plain: await open(key, set, f.name, await drive.read(f.id)) };
    } catch (e) {
      if (e.code === "gone") return { ...f, plain: null };
      throw e;
    }
  };
  const read = await Promise.all(files.filter((f) => isDevice(f, now)).map(plain));
  const found = devices(read, now, last);
  await keep("devices", found);
  return { key, set, last, found };
}

function needDevices({ found }) {
  if (!found.length) throw new SendError("noDevices");
}

/** Keeps what was to be sent until the user has answered in the popup. */
async function wait(job, what) {
  await session.set({ [WAITING]: { ...job, for: what, at: Date.now() } });
}

async function orAskForCode(job, work) {
  try {
    return await work();
  } catch (e) {
    if (e.code !== "needCode") throw e;
    await wait(job, "code");
  }
}

async function send(drive, job) {
  const ready = await refresh(drive);
  const { key, set, last, found } = ready;
  if (job.later) {
    const { name, body } = await laterFile(key, set, job.link);
    await drive.create(name, body);
    await session.remove(WAITING);
    await markUsed(job.tab, job.stream, "later");
    return { later: true };
  }
  needDevices(ready);
  const to = job.to ? found.find((d) => d.id === job.to) : chosen(found, last);
  if (job.to && !to) throw new SendError("deviceGone");
  if (!to) return wait(job, "device");
  const { name, body } = await linkFile(key, set, to.id, job.link);
  await drive.create(name, body);
  await session.remove(WAITING);
  await keep("last", to.id);
  await markUsed(job.tab, job.stream, "send", to.name);
  return { to: to.name };
}

async function enterCode(text) {
  const code = readCode(text);
  if (!code) throw new SendError("badCode");
  const job = await read(WAITING);
  const drive = new Drive(true);
  const file = setFile((await drive.list()).files);
  const content = await drive.read(file.id);
  const [key, set] = [await dataKey(code), setOf(content)];
  if (!(await open(key, set, SET, content))) throw new SendError("wrongCode");
  await keep("key", { key, set, file: file.id });
  await session.remove(WAITING);
  if (job?.link) return send(drive, job);
  needDevices(await refresh(drive));
}

/** Whether something is to be done or read in the popup. */
export const needsPopup = ({ ask, busy, result }) => Boolean(ask || busy || result?.error);

/** The window of Google closes the popup. It comes back if it is needed. */
async function popupIfNeeded(state) {
  try {
    if (needsPopup(state) && !(await chrome.runtime.getContexts({ contextTypes: ["POPUP"] })).length) await chrome.action.openPopup();
  } catch {
    // Not in every version of the browser, and only while its window is in front. The user can open it.
  }
  return state;
}

export const answers = {
  /** With `fresh` it also looks for new devices, if that is possible without a window. */
  async sendState({ fresh }) {
    if (fresh && !busy) {
      looking = looking.then(async () => (await kept()).key && refresh(new Drive(false))).catch(() => {});
      await looking;
    }
    return state();
  },
  sendSignIn: () => run(() => orAskForCode({}, () => refresh(new Drive(true)).then(needDevices))).then(popupIfNeeded),
  sendCode: ({ code }) => run(() => enterCode(code)).then(popupIfNeeded),
  /** To the device `to`, or with `later` into the watch list. Without `link` it is the one that waits, now that the user has chosen a device. */
  sendLink: ({ link, stream, tab, to, later }) =>
    run(async () => {
      const job = link ? { link, stream, tab, to, later } : { ...(await read(WAITING)), to };
      if (!job.link) throw new SendError("other");
      return orAskForCode(job, () => send(new Drive(true), job));
    }).then(popupIfNeeded),
  sendForget: () =>
    run(async () => {
      await forget();
      await session.remove(WAITING);
    }),
};

/** Scripts in pages also have the ID of the extension, but neither the address of the popup nor no tab. */
export function fromPopup({ id, url, tab }) {
  return id === chrome.runtime.id && !tab && url?.split(/[?#]/)[0] === chrome.runtime.getURL("popup.html");
}
