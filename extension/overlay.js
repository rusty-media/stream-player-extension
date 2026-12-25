// The button on each video of a page. It only appears where the extension knows which link
// the video plays, and never again where the person switched it off.

(() => {
  if (globalThis.streamPlayerOverlay) return globalThis.streamPlayerOverlay();

  const t = (name) => chrome.i18n.getMessage(name);
  const TAG = "stream-player-button";
  // Of an earlier version of the extension that is gone.
  document.querySelectorAll(TAG).forEach((old) => old.remove());

  const MIN_WIDTH = 200;
  const MIN_HEIGHT = 110;
  /** While a video plays and the pointer rests, the button is out of the way. */
  const REST = 3000;
  const SKIPPED = `skip:${location.hostname}`;
  const MAX_SKIPPED = 300;

  const style = new CSSStyleSheet();
  style.replaceSync(`
    :host { all: initial; position: fixed; z-index: 2147483647; top: 0; left: 0; transition: opacity 0.2s; }
    :host([rest]) { opacity: 0; pointer-events: none; }
    :host([away]) { display: none; }
    div { display: flex; overflow: hidden; border-radius: 8px; background: #111827eb; box-shadow: 0 1px 6px #0008; }
    button, span { padding: 0 10px; border: 0; background: none; color: #fff; font: 600 12px/30px system-ui, sans-serif; white-space: nowrap; }
    button { cursor: pointer; }
    button + button { border-left: 1px solid #ffffff2e; }
    button:hover { background: #ffffff24; }
    button:focus-visible { outline: 2px solid #fff; outline-offset: -2px; }
    button.main { background: #c2410c; }
    button.main:hover { background: #a8380a; }
  `);

  /** The button of each video, and what was known about the video when it was made. */
  const boxes = new Map();
  let skipped = new Set();
  let moved = Date.now();
  let timer = null;

  const size = (video) => video.getBoundingClientRect();
  const big = (video) => size(video).width >= MIN_WIDTH && size(video).height >= MIN_HEIGHT;

  /** The number of a YouTube video: of the page for its player, of the link for previews. */
  function youtubeId(video) {
    if (!/(^|\.)youtube(-nocookie)?\.com$/.test(location.hostname)) return null;
    const id = (url) => /(?:[?&]v=|\/(?:shorts|live|embed)\/)([\w-]{11})/.exec(url)?.[1] ?? null;
    if (video.closest("#movie_player, #shorts-player")) return id(location.href);
    return id(video.closest("ytd-video-preview, ytd-rich-item-renderer")?.querySelector('a[href*="/watch?v="], a[href*="/shorts/"]')?.href ?? "");
  }

  /** The number that Facebook writes on an element around the video. */
  const facebookId = (video) => video.closest("[data-video-id]")?.dataset.videoId ?? null;

  function about(video, main) {
    const { duration } = video;
    return {
      src: video.currentSrc,
      duration: duration === Infinity ? "live" : duration > 0 ? duration : null,
      youtube: youtubeId(video),
      id: facebookId(video),
      main,
    };
  }

  /** Where in the page a video is, for videos without a number. */
  function place(video) {
    const path = [];
    for (let e = video; e?.parentElement && path.length < 8; e = e.parentElement) {
      if (e.id) {
        path.push(`#${e.id}`);
        break;
      }
      path.push(`${e.localName}${[...e.parentElement.children].indexOf(e)}`);
    }
    return `at:${location.pathname} ${path.join("<")}`;
  }

  async function skip(key, on) {
    if (on) skipped.add(key);
    else skipped.delete(key);
    // Private windows leave nothing behind.
    if (chrome.extension.inIncognitoContext) return;
    const old = (await chrome.storage.local.get(SKIPPED))[SKIPPED] ?? [];
    const keys = [...old.filter((k) => k !== key), ...(on ? [key] : [])].slice(-MAX_SKIPPED);
    await (keys.length ? chrome.storage.local.set({ [SKIPPED]: keys }) : chrome.storage.local.remove(SKIPPED));
  }

  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Pages without encryption and most frames may not do that.
      const field = document.createElement("textarea");
      field.value = text;
      field.style.cssText = "position:fixed;opacity:0";
      document.documentElement.append(field);
      field.select();
      document.execCommand("copy");
      field.remove();
    }
  }

  function button(text, title, work, className = "") {
    const b = document.createElement("button");
    b.textContent = text;
    b.title = title;
    b.className = className;
    b.addEventListener("click", (e) => {
      // The page must not press it.
      if (e.isTrusted) work(b);
    });
    return b;
  }

  function show(video, answer, key) {
    const host = document.createElement(TAG);
    const root = host.attachShadow({ mode: "closed" });
    root.adoptedStyleSheets = [style];
    const bar = document.createElement("div");
    root.append(bar);
    // Or the video would stop and go with every click.
    for (const type of ["click", "dblclick", "pointerdown", "pointerup", "mousedown", "mouseup", "keydown", "keyup"]) {
      host.addEventListener(type, (e) => e.stopPropagation());
    }
    const done = (b, text) => {
      const old = b.textContent;
      b.textContent = text;
      setTimeout(() => (b.textContent = old), 2500);
    };
    const { link } = answer;
    const stream = { url: answer.url, kind: answer.kind };
    bar.append(
      button(`▶ ${t("open")}`, answer.label, async (b) => {
        await ask({ type: "open", stream, link });
        done(b, t("openedShort"));
      }, "main"),
      button(t("copyShort"), answer.label, async (b) => {
        await copy(link);
        done(b, t("copied"));
        await ask({ type: "copied", stream });
      }),
      button("✕", t("skip"), async () => {
        await skip(key, true);
        const text = document.createElement("span");
        text.textContent = t("skippedNow");
        bar.replaceChildren(text, button(t("undo"), "", async () => {
          await skip(key, false);
          remove(video);
          look();
        }));
        setTimeout(() => skipped.has(key) && boxes.get(video)?.host === host && remove(video), 8000);
      }),
    );
    document.documentElement.append(host);
    boxes.set(video, { host, link });
    arrange();
  }

  function remove(video) {
    boxes.get(video)?.host.remove();
    boxes.delete(video);
  }

  /** Reels have the name of the author at the top. */
  const below = () => (/(^|\.)facebook\.com$/.test(location.hostname) && location.pathname.startsWith("/reel") ? 64 : 8);

  /** Whether a dialog or a bar that stays in place is in front of the video there. */
  function covered(video, x, y) {
    let e = document.elementsFromPoint(x, y).find((found) => found.localName !== TAG);
    for (; e && !e.contains(video); e = e.parentElement) {
      if (e.matches("dialog, [role=dialog], [popover]") || /fixed|sticky/.test(getComputedStyle(e).position)) return true;
    }
    return false;
  }

  /** Puts each button where its video is now. */
  function arrange() {
    for (const [video, { host }] of boxes) {
      if (!video.isConnected) {
        remove(video);
        continue;
      }
      const { top, left, right, bottom } = size(video);
      const seen = big(video) && bottom > 50 && right > 100 && top < innerHeight - 30 && left < innerWidth - 100;
      const x = Math.max(left, 0) + 8;
      const y = Math.max(top, 0) + below();
      host.toggleAttribute("away", !seen || Boolean(document.fullscreenElement) || covered(video, x + 40, y + 15));
      host.toggleAttribute("rest", !video.paused && Date.now() - moved > REST);
      host.style.transform = `translate(${x}px, ${y}px)`;
    }
  }

  async function ask(message) {
    try {
      return await chrome.runtime.sendMessage(message);
    } catch {
      // The extension was updated or removed: this script belongs to the old one.
      if (!chrome.runtime?.id) stop();
      return null;
    }
  }

  /** Which videos were asked about, to see when that changes. */
  let last = "";
  const state = () => JSON.stringify([...document.querySelectorAll("video")].filter(big).map((v) => about(v)));

  let looking = false;
  let again = false;
  async function look() {
    if (looking) {
      again = true;
      return;
    }
    looking = true;
    last = state();
    const videos = [...document.querySelectorAll("video")].filter(big);
    const area = (v) => size(v).width * size(v).height;
    const largest = Math.max(...videos.map(area));
    const main = videos.filter((v) => area(v) === largest);
    const found = videos.length ? await ask({ type: "match", videos: videos.map((v) => about(v, main.length === 1 && main[0] === v)) }) : [];
    for (const video of [...boxes.keys()]) if (!videos.includes(video)) remove(video);
    videos.forEach((video, i) => {
      const answer = found?.[i];
      const key = answer && (answer.id ? `id:${answer.id}` : place(video));
      if (!answer || skipped.has(key)) {
        // Leaves "Undo" on the screen for its few seconds.
        if (!answer || !boxes.has(video)) remove(video);
        return;
      }
      if (boxes.get(video)?.link === answer.link) return;
      remove(video);
      show(video, answer, key);
    });
    looking = false;
    if (again) {
      again = false;
      soon();
    }
  }

  function soon() {
    clearTimeout(timer);
    timer = setTimeout(look, 300);
  }

  const pointer = () => {
    const rested = Date.now() - moved > REST;
    moved = Date.now();
    if (rested) arrange();
  };
  const changed = (message) => {
    if (message.type === "changed") soon();
  };
  const stored = (changes, area) => {
    if (area !== "local" || !changes[SKIPPED]) return;
    skipped = new Set(changes[SKIPPED].newValue ?? []);
    soon();
  };
  // These do not bubble, but can be seen on the way down.
  const MEDIA = ["loadedmetadata", "durationchange", "emptied", "play"];

  // Pages move, replace and resize videos without saying so.
  const clock = setInterval(() => {
    if (!chrome.runtime?.id) return stop();
    if (document.hidden) return;
    arrange();
    if (state() !== last) soon();
  }, 700);

  function stop() {
    clearInterval(clock);
    clearTimeout(timer);
    MEDIA.forEach((type) => document.removeEventListener(type, soon, true));
    removeEventListener("scroll", arrange, true);
    removeEventListener("resize", arrange);
    removeEventListener("pointermove", pointer, true);
    [...boxes.keys()].forEach(remove);
    delete globalThis.streamPlayerOverlay;
  }

  MEDIA.forEach((type) => document.addEventListener(type, soon, true));
  addEventListener("scroll", arrange, { capture: true, passive: true });
  addEventListener("resize", arrange);
  addEventListener("pointermove", pointer, { capture: true, passive: true });
  document.addEventListener("fullscreenchange", arrange);
  chrome.runtime.onMessage.addListener(changed);
  chrome.storage.onChanged.addListener(stored);
  globalThis.streamPlayerOverlay = soon;
  chrome.storage.local.get(SKIPPED).then((all) => {
    skipped = new Set(all[SKIPPED] ?? []);
    soon();
  });
})();
