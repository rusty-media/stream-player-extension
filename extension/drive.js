// The sign-in with Google, the hidden folder of the app in the Drive of the user, and what is kept for it.

import { SendError } from "./sync.js";

// Public, as in every page with a Google sign-in. There is no secret in this extension.
const CLIENT_ID = "136857483653-obcjrne476v16fsmb8j2q77ijm16qgj8.apps.googleusercontent.com";
/** Only the folder that belongs to the app, not the files of the user. */
const SCOPE = "https://www.googleapis.com/auth/drive.appdata";
const API = "https://www.googleapis.com";
/** Shorter than the 30 s after which the browser may stop the background worker. */
const PATIENCE = 20000;

// ---- what is kept ----

// In IndexedDB, as only that can hold a key that cannot be exported, and as scripts in pages could read
// `storage.local`. Names: "account", "photo", "key", "devices", "last".
const STORE = "kept";

function database() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("send", 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function withStore(mode, work) {
  const db = await database();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE, mode);
      const result = work(transaction.objectStore(STORE));
      transaction.oncomplete = () => resolve(result);
      transaction.onerror = transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

export async function kept() {
  const [names, values] = await withStore("readonly", (store) => [store.getAllKeys(), store.getAll()]);
  return Object.fromEntries(names.result.map((name, i) => [name, values.result[i]]));
}

export const keep = (name, value) => withStore("readwrite", (store) => void store.put(value, name));

/** The access itself stays: Google gives it to the app as a whole, so taking it back would sign out the other devices. */
export async function forget() {
  await withStore("readwrite", (store) => void store.clear());
  await chrome.storage.session.remove(TOKEN);
}

// ---- signing in ----

/** In the memory of the browser only: `{ value, expires }`. */
const TOKEN = "token";

/** One question to Google. Without `interactive` it only works while the browser is signed in there. */
async function ask(interactive, account) {
  const state = crypto.randomUUID();
  const question = { client_id: CLIENT_ID, redirect_uri: chrome.identity.getRedirectURL(), response_type: "token", scope: SCOPE, state };
  if (account) question.login_hint = account;
  if (!interactive) question.prompt = "none";
  else if (!account) question.prompt = "select_account";
  const url = `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams(question)}`;
  // Google may take a moment to go on to its answer.
  const patience = interactive ? {} : { abortOnLoadForNonInteractive: false, timeoutMsForNonInteractive: 10000 };
  let back;
  try {
    back = await chrome.identity.launchWebAuthFlow({ url, interactive, ...patience });
  } catch (e) {
    throw new SendError(/could not be loaded/.test(e?.message) ? "offline" : "closed");
  }
  const answer = new URLSearchParams(new URL(back).hash.slice(1));
  if (answer.get("state") !== state) throw new SendError("answer");
  const value = answer.get("access_token");
  if (!value) throw new SendError(answer.get("error") === "access_denied" ? "denied" : "answer");
  if (!(answer.get("scope") ?? "").split(" ").includes(SCOPE)) throw new SendError("noScope");
  const seconds = Number(answer.get("expires_in")) || 0;
  await chrome.storage.session.set({ [TOKEN]: { value, expires: Date.now() + (seconds - 60) * 1000 } });
  return value;
}

export class Drive {
  /** `interactive`: whether the window of Google may open. */
  constructor(interactive) {
    this.interactive = interactive;
  }

  async token() {
    const token = (await chrome.storage.session.get(TOKEN))[TOKEN];
    if (token && Date.now() < token.expires) return token.value;
    const { account } = await kept();
    // Before the first sign-in, and after signing out, the user has to choose the account.
    if (account !== undefined) {
      try {
        return await ask(false, account);
      } catch {
        // With the window, then.
      }
    }
    if (!this.interactive) throw new SendError("signedOut");
    const value = await ask(true, account);
    const { address, photo } = await profile(value);
    await keep("account", address);
    await keep("photo", photo);
    return value;
  }

  async call(path, options) {
    for (let i = 0; i < 2; i++) {
      const token = await this.token();
      const answer = await request(path, options, token);
      if (answer.status !== 401) return checked(answer);
      await chrome.storage.session.remove(TOKEN);
    }
    throw new SendError("signedOut");
  }

  /** All files with their times, and the time of Drive: the clock of this computer may be wrong. */
  async list() {
    const files = [];
    let now, next;
    do {
      const query = new URLSearchParams({
        spaces: "appDataFolder",
        pageSize: 1000,
        fields: "nextPageToken,files(id,name,createdTime,modifiedTime)",
        ...(next && { pageToken: next }),
      });
      const answer = await this.call(`/drive/v3/files?${query}`);
      now = Date.parse(answer.headers.get("date")) || Date.now();
      const page = await body(answer.json());
      for (const f of page.files ?? []) {
        files.push({ id: f.id, name: f.name, created: Date.parse(f.createdTime), modified: Date.parse(f.modifiedTime) });
      }
      next = page.nextPageToken;
    } while (next);
    return { files, now };
  }

  async read(id) {
    return body((await this.call(`/drive/v3/files/${encodeURIComponent(id)}?alt=media`)).text());
  }

  async create(name, data) {
    const edge = `part-${crypto.randomUUID()}`;
    const about = JSON.stringify({ name, parents: ["appDataFolder"] });
    const parts = [
      `--${edge}`, "Content-Type: application/json; charset=UTF-8", "", about,
      `--${edge}`, "Content-Type: application/octet-stream", "", data,
      `--${edge}--`, "",
    ];
    const headers = { "Content-Type": `multipart/related; boundary=${edge}` };
    await this.call("/upload/drive/v3/files?uploadType=multipart&fields=id", { method: "POST", headers, body: parts.join("\r\n") });
  }
}

/** To show which account it is, and to renew the sign-in for the same one. "" and null if Google does not tell. */
async function profile(token) {
  try {
    const answer = await request("/drive/v3/about?fields=user(emailAddress,photoLink)", {}, token);
    const { emailAddress, photoLink } = (await answer.json()).user;
    return { address: emailAddress ?? "", photo: await picture(photoLink) };
  } catch {
    return { address: "", photo: null };
  }
}

const MAX_PICTURE = 200000;

/** The picture itself, so that the popup need not ask Google for it each time. */
async function picture(link) {
  try {
    const { protocol, hostname } = new URL(link);
    if (protocol !== "https:" || !hostname.endsWith(".googleusercontent.com")) return null;
    const answer = await fetch(link, { credentials: "omit", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(5000) });
    const kind = /^image\/(png|jpeg|webp|gif)\b/.exec(answer.headers.get("content-type") ?? "")?.[0];
    const bytes = new Uint8Array(await answer.arrayBuffer());
    if (!answer.ok || !kind || bytes.length > MAX_PICTURE) return null;
    return `data:${kind};base64,${btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(""))}`;
  } catch {
    return null;
  }
}

async function request(path, options, token) {
  const headers = { ...options?.headers, Authorization: `Bearer ${token}` };
  try {
    return await fetch(API + path, { ...options, headers, credentials: "omit", cache: "no-store", signal: AbortSignal.timeout(PATIENCE) });
  } catch {
    throw new SendError("offline");
  }
}

/** The connection may also break in the middle of an answer. */
const body = (reading) =>
  reading.catch(() => {
    throw new SendError("offline");
  });

async function checked(answer) {
  if (answer.ok) return answer;
  const reason = (await answer.json().catch(() => null))?.error?.errors?.[0]?.reason ?? "";
  if (reason === "storageQuotaExceeded") throw new SendError("full");
  if (answer.status === 429 || /rateLimitExceeded/i.test(reason)) throw new SendError("rate");
  if (answer.status === 404) throw new SendError("gone");
  if (answer.status >= 500) throw new SendError("offline");
  throw new SendError("other");
}
