// The format of the files that the app and this extension share, and their encryption. The app has the
// same in Rust (`src/sync`); `test/sync-vectors.json` proves that both agree. Nothing here needs `chrome`.

/** `code` says what went wrong: the popup has a text for each. Never put a link, a token or the sync code into it. */
export class SendError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

export const SET = "set";
const DEVICE = "device-";
const VERSION = 1;
const NONCE = 12;
const DAY = 24 * 3600 * 1000;
/** Devices that did not write for longer are not offered. */
const UNUSED = 30 * DAY;
export const MAX_LINK_FILE = 65536;

const encode = (text) => new TextEncoder().encode(text);
const decode = (bytes) => new TextDecoder().decode(bytes);

// ---- the sync code ----

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
/** 26 characters for 128 bits, then two to find typing errors. */
const LENGTH = 28;
const LOOK_ALIKE = { O: "0", I: "1", L: "1" };

function crc10(bytes) {
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte << 2;
    for (let i = 0; i < 8; i++) crc = crc & 0x200 ? (crc << 1) ^ 0x633 : crc << 1;
  }
  return crc & 0x3ff;
}

/** The 16 bytes of a code, or null if it was typed wrong. */
export function readCode(text) {
  const digits = [...String(text ?? "").replace(/[\s-]/g, "").toUpperCase()].map((c) => ALPHABET.indexOf(LOOK_ALIKE[c] ?? c));
  if (digits.length !== LENGTH || digits.includes(-1) || digits[25] & 3) return null;
  let value = digits.slice(0, 25).reduce((v, d) => (v << 5n) | BigInt(d), 0n);
  value = (value << 3n) | BigInt(digits[25] >> 2);
  const code = new Uint8Array(16);
  for (let i = 15; i >= 0; i--, value >>= 8n) code[i] = Number(value & 255n);
  return crc10(code) === ((digits[26] << 5) | digits[27]) ? code : null;
}

/** The key for the files. It cannot be exported, not even by this extension. */
export async function dataKey(code) {
  const source = await crypto.subtle.importKey("raw", code, "HKDF", false, ["deriveKey"]);
  const how = { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info: encode("stream-player/sync/1/data") };
  return crypto.subtle.deriveKey(how, source, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

// ---- files ----

/** Set and name are bound to the content, so that a file cannot take the place of another one. */
const cipher = (iv, set, name) => ({ name: "AES-GCM", iv, additionalData: encode(`stream-player/sync/1/${set}/${name}`) });

export async function seal(key, set, name, bytes) {
  const nonce = crypto.getRandomValues(new Uint8Array(NONCE));
  const sealed = new Uint8Array(await crypto.subtle.encrypt(cipher(nonce, set, name), key, bytes));
  const data = btoa(Array.from([...nonce, ...sealed], (b) => String.fromCharCode(b)).join(""));
  return JSON.stringify({ v: VERSION, set, data });
}

function read(text) {
  let file, data;
  try {
    file = JSON.parse(text);
    if (Number.isInteger(file.v) && file.v > VERSION) throw new SendError("newer");
    data = Uint8Array.from(atob(file.data), (c) => c.charCodeAt(0));
  } catch (e) {
    throw e instanceof SendError ? e : new SendError("damaged");
  }
  if (file.v !== VERSION || typeof file.set !== "string" || data.length < NONCE) throw new SendError("damaged");
  return { set: file.set, data };
}

/** The set of a file, which can be read without the key. Throws "newer" or "damaged". */
export const setOf = (text) => read(text).set;

/** Null if the file is not of this set, has another name, or was changed. */
export async function open(key, set, name, text) {
  try {
    const file = read(text);
    if (file.set !== set) return null;
    const how = cipher(file.data.subarray(0, NONCE), set, name);
    return new Uint8Array(await crypto.subtle.decrypt(how, key, file.data.subarray(NONCE)));
  } catch {
    return null;
  }
}

// ---- devices and links ----

function deviceOf({ name, plain }) {
  try {
    const { id, name: title, kind } = JSON.parse(decode(plain)).device;
    return name === DEVICE + id && typeof title === "string" ? { id, name: title, kind } : null;
  } catch {
    return null;
  }
}

export const isDevice = ({ name, modified }, now) => name.startsWith(DEVICE) && now - modified <= UNUSED;

/** `files` have `name`, `modified` and the opened `plain`; `last` is the device chosen last, which comes first.
 *  Signing out of the app leaves its file, and signing in again makes a new id: of files with the same name and
 *  kind only the newest counts, as a link to the old id would never arrive. */
export function devices(files, now, last) {
  const [found, seen] = [new Map(), new Set()];
  for (const file of files.filter((f) => isDevice(f, now)).sort((a, b) => b.modified - a.modified)) {
    const device = deviceOf(file);
    if (!device) continue;
    const computer = JSON.stringify([device.name, device.kind]);
    if (!found.has(device.id) && !seen.has(computer)) found.set(device.id, device);
    seen.add(computer);
  }
  return [...found.values()].sort((a, b) => (b.id === last) - (a.id === last));
}

async function newFile(key, set, kind, content) {
  const name = `${kind}-${Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("")}`;
  const body = await seal(key, set, name, encode(JSON.stringify(content)));
  if (body.length > MAX_LINK_FILE) throw new SendError("tooLarge");
  return { name, body };
}

/** A new file that brings `link` to the device `to`, which opens and deletes it. */
export const linkFile = (key, set, to, link) => newFile(key, set, "link", { to, link });

/** A new file for the watch list. It is for all devices and stays until one of them removes it. */
export const laterFile = (key, set, link) => newFile(key, set, "later", { link });
