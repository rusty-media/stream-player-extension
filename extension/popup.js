import { likeness, openLink, scanCommand, siteOf } from "./links.js";
import { describe, findVideos, markUsed, SITE, sites, tabKey, usedLinks } from "./find.js";
import { newVersion } from "./update.js";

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
    await chrome.runtime.sendMessage({ type: "opened", tab: tab.id });
  });
  return button;
}

const time = (at) => new Date(at).toLocaleTimeString(chrome.i18n.getUILanguage(), { hour: "2-digit", minute: "2-digit" });

async function use(stream, how, line) {
  showUsed(line, await markUsed(tab, stream, how));
  await showSites();
}

function showUsed(line, { how, at, to }) {
  line.querySelector(".used")?.remove();
  const texts = { open: "openedAt", copy: "copiedAt", later: "listedAt" };
  const text = how === "send" ? t("sentAt", to, time(at)) : t(texts[how], time(at));
  line.append(node("div", "used", text));
}

// ---- sending to a device ----

// The background does all of it, as this popup closes when the window of Google opens. Here is only what it says.
let sending = null;
/** For each link that can be sent: its line, its buttons and the devices to choose from. */
const senders = [];

async function ask(type, more) {
  showSending({ ...sending, busy: true });
  showSending(await chrome.runtime.sendMessage({ type, ...more }).catch(() => null));
}

/** What the dialog with the devices is open for: a text about the video, and what to do with the chosen one. */
let choosing = null;
/** Whether the person was already asked for the device of a link that waits. */
let asked = false;

function choose(what, pick) {
  choosing = { what, pick };
  showSending(sending);
}

/** The dialog lies over the popup, which is only as high as what is in it. */
function showDevices() {
  if (!canChoose()) choosing = null;
  const box = $("choose");
  if (choosing) {
    const { what, pick } = choosing;
    const rows = sending.devices.map((device) => {
      const button = node("button", "", device.name);
      button.title = device.name;
      button.addEventListener("click", () => {
        choosing = null;
        pick(device.id);
      });
      return button;
    });
    const again = node("button", "again", `↻ ${t("lookAgain")}`);
    again.addEventListener("click", async () => {
      await ask("sendSignIn");
      // What went wrong is written in the popup.
      if (sending.result?.error) box.close();
    });
    for (const button of [...rows, again]) button.disabled = sending.busy;
    $("chooseWhat").textContent = what;
    $("chooseList").replaceChildren(...rows, again);
    if (!box.open) box.showModal();
    document.body.style.minHeight = `${Math.min(box.scrollHeight + 40, 560)}px`;
  } else if (box.open) box.close();
}

/** Whether there are devices to choose from. */
const canChoose = () => Boolean(sending?.ready && sending.devices.length);

function sendButtons(stream, line) {
  const [main, later] = [node("button"), node("button", "", t("later"))];
  const { id, url, title, incognito } = tab;
  const send = (to, later) =>
    ask("sendLink", { link: stream.link, stream, tab: { id, url, title, incognito }, to, later });
  later.addEventListener("click", () => send(undefined, true));
  main.addEventListener("click", async () => {
    // It goes on with the sign-in, the code or the search for devices.
    if (!canChoose()) return send();
    // A page may have several videos.
    choose(`${title} · ${describe(stream)}`, send);
    showSending((await chrome.runtime.sendMessage({ type: "sendState", fresh: true })) ?? sending);
  });
  senders.push({ stream, line, main, later });
  return { main, later };
}

const PERSON = "M12 12a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9Zm0 2c-4.4 0-8 2.2-8 5v2h16v-2c0-2.8-3.6-5-8-5Z";

/** The picture of the account, else its first letter, else a person. */
function face({ photo, account }) {
  if (photo) {
    const image = node("img");
    image.src = photo;
    image.alt = "";
    return image;
  }
  if (account) return document.createTextNode(account[0].toUpperCase());
  const [svg, path] = ["svg", "path"].map((name) => document.createElementNS("http://www.w3.org/2000/svg", name));
  svg.setAttribute("viewBox", "0 0 24 24");
  path.setAttribute("d", PERSON);
  svg.append(path);
  return svg;
}

/** Whether the menu of the account is open. */
let accountOpen = false;
function openAccount(open) {
  accountOpen = open;
  showSending(sending);
}

/** Shows what the background said last; null if it did not answer. */
async function showSending(state) {
  sending = state ?? { ready: false, account: null, devices: [], to: null, ask: null, busy: false, result: { error: "other" } };
  const { ready, account, busy, result } = sending;
  for (const { main, later } of senders) {
    // The dots tell that something is asked first.
    main.textContent = canChoose() ? `${t("sendToWhich")}…` : t("send");
    main.disabled = later.disabled = busy;
  }

  const done = result?.to || result?.later;
  const waiting = busy ? null : sending.ask;
  const text = $("sendText");
  text.className = !busy && done ? "good" : "";
  if (busy) text.textContent = t("sendBusy");
  else if (result?.error) text.textContent = t(`error_${result.error}`);
  else if (result?.later) text.textContent = t("listed");
  else text.textContent = result?.to ? t("sent", result.to) : "";
  $("codeForm").hidden = waiting !== "code";
  $("send").hidden = !text.textContent && waiting !== "code";
  if (waiting === "device" && !asked) choosing = { what: tab.title, pick: (id) => ask("sendLink", { to: id }) };
  if (!busy) asked = waiting === "device";
  showDevices();

  const known = account !== null || ready;
  accountOpen &&= known;
  $("avatar").replaceChildren(face(sending));
  $("avatar").title = known ? t("account", account || "Google") : t("signIn");
  $("avatar").setAttribute("aria-label", $("avatar").title);
  if (known) $("avatar").setAttribute("aria-expanded", String(accountOpen));
  else $("avatar").removeAttribute("aria-expanded");
  // The menu can always be opened, but not a second window of Google.
  $("avatar").disabled = busy && !known;
  $("account").hidden = !accountOpen;
  $("who").textContent = t("account", account || "Google");
  // Signed in, but the code is still missing.
  $("goOn").hidden = ready;
  $("goOn").disabled = $("signOut").disabled = busy;

  if (!done) return;
  const used = await usedLinks();
  for (const { stream, line } of senders) {
    const entry = used.find((u) => u.url === stream.url);
    if (entry) showUsed(line, entry);
  }
  await showSites();
}

async function prepareSending() {
  $("codeForm").querySelector("label").textContent = t("enterCode");
  $("codeForm").querySelector("button").textContent = t("codeDone");
  $("codeForm").addEventListener("submit", (event) => {
    event.preventDefault();
    if ($("code").value.trim()) ask("sendCode", { code: $("code").value });
  });
  $("chooseTitle").textContent = t("chooseDevice");
  $("chooseClose").title = t("close");
  $("chooseClose").setAttribute("aria-label", t("close"));
  $("chooseClose").addEventListener("click", () => $("choose").close());
  $("choose").addEventListener("close", () => {
    choosing = null;
    document.body.style.minHeight = "";
  });
  // Beside the dialog.
  $("choose").addEventListener("click", ({ target }) => target === $("choose") && $("choose").close());
  $("avatar").addEventListener("click", () => {
    if (sending.account === null && !sending.ready) ask("sendSignIn");
    else openAccount(!accountOpen);
  });
  addEventListener("click", (event) => {
    // Not by what was clicked: the picture in the button is a new one by now.
    const path = event.composedPath();
    if (accountOpen && !path.includes($("account")) && !path.includes($("avatar"))) openAccount(false);
  });
  $("goOn").textContent = t("codeDone");
  $("goOn").addEventListener("click", () => {
    accountOpen = false;
    ask("sendSignIn");
  });
  $("signOut").textContent = t("signOut");
  $("signOut").addEventListener("click", () => ask("sendForget"));
  // This may be a popup that was opened again while the link was on its way.
  chrome.storage.session.onChanged.addListener(async (changes) => {
    if (changes.sendResult) showSending(await chrome.runtime.sendMessage({ type: "sendState" }));
  });
  await showSending(await chrome.runtime.sendMessage({ type: "sendState" }).catch(() => null));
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
  if (info?.audio === false) return t("noSound");
  if (info?.video === false) return t("onlySound");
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

async function showUpdate() {
  const news = await newVersion();
  if (!news) return;
  const line = $("update");
  line.querySelector("span").textContent = t("newVersion", news.version);
  line.querySelector("a").textContent = t("getVersion");
  line.querySelector("a").href = news.link;
  line.hidden = false;
}
// Nothing waits for GitHub.
showUpdate().catch(() => {});

/** Look at the page again, without loading it again. */
async function rescan() {
  $("rescan").disabled = true;
  $("status").textContent = t("checking");
  await chrome.runtime.sendMessage({ type: "rescan", tab: tab.id });
  location.hash = "scanned";
  location.reload();
}
$("rescan").addEventListener("click", rescan);

// First of all, as looking at the links takes a moment.
await prepareSending();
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
    const { main, later } = sendButtons(s, line);
    actions.append(open, copyButton(t("copy"), s.link, false, () => use(s, "copy", line)), later, main);
    line.append(actions);
    const before = used.find((u) => u.url === s.url);
    if (before) showUsed(line, before);
    first = false;
  } else line.classList.add("off");
  $("streams").append(line);
}

await showSending(sending);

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
    // Not while the code is being typed.
    if (changes[tabKey(tab.id)]?.newValue?.streams.length && !$("code").value) location.reload();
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
