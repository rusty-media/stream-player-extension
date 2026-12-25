import { likeness, openLink, scanCommand, siteOf } from "./links.js";
import { describe, findVideos, markUsed, SITE, sites, tabKey, usedLinks } from "./find.js";

const t = (name, ...values) => chrome.i18n.getMessage(name, values.map(String));
const $ = (id) => document.getElementById(id);

function node(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text) n.textContent = text;
  return n;
}

function copyButton(label, text, main, copied) {
  const button = node("button", main ? "main" : "", label);
  button.addEventListener("click", async () => {
    await navigator.clipboard.writeText(text);
    button.textContent = t("copied");
    button.classList.add("done");
    setTimeout(() => {
      button.textContent = label;
      button.classList.remove("done");
    }, 2500);
    await copied?.();
  });
  return button;
}

/** The system asks once whether the browser may open the app. */
function openButton(link, opened) {
  const button = node("button", "main", t("open"));
  button.addEventListener("click", async () => {
    await opened();
    $("status").textContent = t("opening");
    await chrome.tabs.update(tab.id, { url: openLink(link) });
  });
  return button;
}

const time = (at) => new Date(at).toLocaleTimeString(chrome.i18n.getUILanguage(), { hour: "2-digit", minute: "2-digit" });

async function use(stream, how, line) {
  showUsed(line, await markUsed(tab, stream, how));
  await showSites();
}

function showUsed(line, { how, at }) {
  line.querySelector(".used")?.remove();
  line.append(node("div", "used", t(how === "open" ? "openedAt" : "copiedAt", time(at))));
}

async function showSites() {
  const list = await sites();
  const box = $("sites");
  box.hidden = !list.length;
  box.querySelector("summary").textContent = t("sites", list.length);
  const kinds = { "hls-all": t("allQualities"), hls: "HLS", file: t("file"), youtube: t("youtube") };
  const rows = list.map(({ site, method, times, at }) => {
    const forget = node("button", "", t("forget"));
    forget.addEventListener("click", async () => {
      await chrome.storage.local.remove(SITE + site);
      await showSites();
    });
    const day = new Date(at).toLocaleDateString(chrome.i18n.getUILanguage());
    return row(site, `${kinds[method.kind] ?? method.kind} · ${t("times", times)} · ${day}`, forget);
  });
  const all = node("button", "all", t("forgetAll"));
  all.addEventListener("click", async () => {
    await chrome.storage.local.remove((await sites()).map((s) => SITE + s.site));
    await showSites();
  });
  box.querySelector("div").replaceChildren(...rows, all);
}

function warning({ kind, info, blocked }) {
  if (kind === "dash") return t("noDash");
  if (info?.drm) return t("drm");
  if (blocked) return t("blocked");
  if (kind === "file" && info && !info.audio) return t("noSound");
  if (kind === "file" && info && !info.video) return t("onlySound");
  if (kind === "hls" && info && !info.master && !info.live && info.seconds < 60) return t("short");
  return "";
}

/** One line of text that ends in "…"; the pointer shows all of it. */
function short(className, text) {
  const line = node("div", `short ${className}`, text);
  line.title = text;
  return line;
}

/** Name and buttons side by side, everything else below them in the whole width. */
function row(what, url, ...buttons) {
  const line = node("div", "row");
  const head = node("div", "head");
  head.append(short("what", what), ...buttons);
  line.append(head, short("url", url));
  return line;
}

/** The videos on which the button was switched off, by site; see `overlay.js`. */
const SKIPPED = "skip:";

async function showSkipped() {
  const all = Object.entries(await chrome.storage.local.get(null)).filter(([k]) => k.startsWith(SKIPPED));
  const box = $("skipped");
  box.hidden = !all.length;
  box.querySelector("summary").textContent = t("skipped", all.reduce((sum, [, keys]) => sum + keys.length, 0));
  const rows = all.map(([name, keys]) => {
    const show = node("button", "", t("showAgain"));
    show.addEventListener("click", async () => {
      await chrome.storage.local.remove(name);
      await showSkipped();
    });
    return row(name.slice(SKIPPED.length), t("videos", keys.length), show);
  });
  box.querySelector("div").replaceChildren(...rows);
}

const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
$("title").textContent = t("title");
$("rescan").textContent = t("rescan");

/** Look at the page again, without loading it again. */
async function rescan() {
  $("rescan").disabled = true;
  $("status").textContent = t("checking");
  await chrome.runtime.sendMessage({ type: "rescan", tab: tab.id });
  location.hash = "scanned";
  location.reload();
}
$("rescan").addEventListener("click", rescan);

$("status").textContent = t("checking");
const { streams: found, subtitles, apis, known } = await findVideos(tab);
const used = await usedLinks();
$("status").textContent = "";
// What a page with one video only has ready for later would be in the way.
const streams = found.some((s) => s.current) ? found.filter((s) => s.current || !s.asset || s.at) : found;

let first = true;
for (const s of streams) {
  const line = row(describe(s), s.url);
  if (s.link && likeness(s, known) > 1) line.append(node("div", "known", t("known")));
  if (s.link && s.subtitles.length) {
    line.append(short("subs", t("withSubtitles", s.subtitles.length, s.subtitles.map((x) => x.label).join(", "))));
  }
  const note = warning(s);
  if (note) line.append(node("div", "warn", note));
  if (s.link) {
    const open = openButton(s.link, () => use(s, "open", line));
    open.classList.toggle("main", first);
    const actions = node("div", "actions");
    actions.append(open, copyButton(t("copy"), s.link, false, () => use(s, "copy", line)));
    line.append(actions);
    const before = used.find((u) => u.url === s.url);
    if (before) showUsed(line, before);
    first = false;
  } else line.classList.add("off");
  $("streams").append(line);
}

if (subtitles.length) {
  $("subtitles").hidden = false;
  $("subtitles").querySelector("summary").textContent = t("subtitles", subtitles.length);
  for (const s of subtitles) {
    const line = row(s.label, s.url, copyButton(t("copy"), s.url));
    if (s.blocked) line.append(node("div", "warn", t("blockedSubtitle")));
    $("subtitles").querySelector("div").append(line);
  }
}

$("hint").hidden = false;
$("hint").textContent = t(streams.length ? "paste" : "none");
if (!streams.length) {
  // The video may start while this is open.
  chrome.storage.session.onChanged.addListener((changes) => {
    if (changes[tabKey(tab.id)]?.newValue?.streams.length) location.reload();
  });
  // The page may be older than the extension.
  if (location.hash !== "#scanned" && siteOf(tab.url)) rescan();
}

if (apis.length) {
  $("apis").hidden = false;
  $("apis").querySelector("summary").textContent = t("apis", apis.length);
  for (const { url } of [...apis].reverse()) {
    const { host, pathname } = new URL(url);
    $("apis")
      .querySelector("div")
      .append(row(pathname, host + new URL(url).search, copyButton(t("copy"), url), copyButton(t("scan"), scanCommand(url))));
  }
}

await showSites();
await showSkipped();
