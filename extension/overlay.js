// The button on each video of a page. It only appears where the extension knows which link
// the video plays, and never again where the person switched it off.

(() => {
  if (globalThis.streamPlayerOverlay) return globalThis.streamPlayerOverlay();

  const t = (name, ...values) => chrome.i18n.getMessage(name, values);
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
    .bar, .menu { overflow: hidden; border-radius: 8px; background: #111827eb; box-shadow: 0 1px 6px #0008; }
    .bar { display: flex; }
    .menu { position: absolute; top: 34px; right: 0; overflow-y: auto; min-width: 100%; max-height: 200px; }
    :host([up]) .menu { top: auto; bottom: 34px; }
    .menu > * { display: block; box-sizing: border-box; width: 100%; max-width: 280px; overflow: hidden; text-align: left; text-overflow: ellipsis; }
    .menu button + button { border-left: 0; border-top: 1px solid #ffffff2e; }
    .menu span { white-space: normal; line-height: 18px; padding-block: 6px; }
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
    // Not in the store: begin
    const here = /(^|\.)youtube(-nocookie)?\.com$/.test(location.hostname);
    const id = (url) => /(?:[?&]v=|\/(?:shorts|live|embed)\/)([\w-]{11})/.exec(url)?.[1] ?? null;
    if (here && video.localName === "a") return id(video.href);
    if (here && video.closest("#movie_player, #shorts-player")) return id(location.href);
    if (here) return id(video.closest("ytd-video-preview, ytd-rich-item-renderer")?.querySelector('a[href*="/watch?v="], a[href*="/shorts/"]')?.href ?? "");
    // Not in the store: end
    return null;
  }

  /** The picture of a video under the mouse, in the lists of YouTube: a link to it. It gets a button like a video. */
  let picture = null;
  const PREVIEW = "ytd-video-preview";

  function findPicture(e) {
    // Not in the store: begin
    if (!/(^|\.)youtube\.com$/.test(location.hostname)) return;
    // The button itself, and its menu, which may be longer than the picture.
    if (e.target.localName === TAG || boxes.get(picture)?.close) return;
    const link = e.composedPath().find((n) => n.localName === "a" && /\/watch\?|\/shorts\//.test(n.href) && big(n) && !n.closest(PREVIEW));
    if (link ? link === picture : !picture) return;
    if (!link && picture.isConnected) {
      // The moving preview comes in front of it.
      const { left, right, top, bottom } = size(picture);
      if (e.clientX >= left && e.clientX <= right && e.clientY >= top && e.clientY <= bottom) return;
    }
    picture = link ?? null;
    soon();
    // Not in the store: end
  }

  /** Everything that may get a button. */
  function candidates() {
    const videos = [...document.querySelectorAll("video")].filter(big);
    if (!picture?.isConnected || !big(picture)) return videos;
    // Not a second one for its preview.
    return [...videos.filter((v) => !v.closest(PREVIEW) || youtubeId(v) !== youtubeId(picture)), picture];
  }

  /** The number that Facebook writes on an element around the video. */
  const facebookId = (video) => video.closest("[data-video-id]")?.dataset.videoId ?? null;

  function about(video, main) {
    const { duration } = video;
    return {
      src: video.currentSrc ?? "",
      duration: duration === Infinity ? "live" : duration > 0 ? duration : null,
      youtube: youtubeId(video),
      id: facebookId(video),
      main,
      // Whether it has a sound, also while it is muted.
      sound: video.webkitAudioDecodedByteCount > 0,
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
    bar.className = "bar";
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
    const box = { host, link: answer.link, stream: { url: answer.url, kind: answer.kind }, close: null };
    function openMenu(opener) {
      if (box.close) return box.close();
      const menu = document.createElement("div");
      menu.className = "menu";
      const say = (text) => {
        const line = document.createElement("span");
        line.setAttribute("role", "status");
        line.textContent = text;
        menu.replaceChildren(line);
      };
      // The extension knows itself which link it is.
      const send = async (more) => {
        say(t("sendBusy"));
        const sent = await ask({ type: "videoSend", url: answer.url, ...more });
        if (!sent) say(t("error_other"));
        else if (sent.popup) say(t("goOnInPopup"));
        else say(sent.later ? t("listed") : t("sent", sent.to));
        setTimeout(() => menu.isConnected && box.close?.(), 5000);
      };
      const item = (text, more) => button(text, text, () => send(more));
      opener.setAttribute("aria-expanded", "true");
      host.toggleAttribute("up", host.getBoundingClientRect().top > innerHeight / 2);
      box.close = () => {
        menu.remove();
        opener.setAttribute("aria-expanded", "false");
        box.close = null;
        arrange();
      };
      say("…");
      root.append(menu);
      ask({ type: "videoDevices" }).then((known) => {
        const { devices, to } = known ?? { devices: [], to: null };
        const list = [...devices].sort((a, b) => (b.id === to) - (a.id === to));
        const items = list.length ? list.map((d) => item(t("sendTo", d.name), { to: d.id })) : [item(t("send"), {})];
        menu.replaceChildren(...items, item(t("later"), { later: true }));
      });
    }
    const { link, stream } = box;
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
      button("⋮", t("sendMenu"), (b) => openMenu(b)),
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
    boxes.set(video, box);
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
    const own = (found) => found.localName === TAG || (video === picture && found.closest(PREVIEW));
    let e = document.elementsFromPoint(x, y).find((found) => !own(found));
    for (; e && !e.contains(video); e = e.parentElement) {
      if (e.matches("dialog, [role=dialog], [popover]") || /fixed|sticky/.test(getComputedStyle(e).position)) return true;
    }
    return false;
  }

  /** Puts each button where its video is now. */
  function arrange() {
    for (const [video, { host, close }] of boxes) {
      if (!video.isConnected) {
        remove(video);
        continue;
      }
      const { top, left, right, bottom } = size(video);
      const seen = big(video) && bottom > 50 && right > 100 && top < innerHeight - 30 && left < innerWidth - 100;
      const x = Math.max(left, 0) + 8;
      const y = Math.max(top, 0) + below();
      host.toggleAttribute("away", !seen || Boolean(document.fullscreenElement) || covered(video, x + 40, y + 15));
      host.toggleAttribute("rest", !close && video.paused === false && Date.now() - moved > REST);
      host.style.transform = `translate(${x}px, ${y}px)`;
    }
  }

  /** The video with a button at that place, also under what the player puts on top of it. For `menu.js`. */
  function videoAt(x, y) {
    for (const [video, { host, link, stream }] of boxes) {
      const { top, left, right, bottom } = size(video);
      if (!host.hasAttribute("away") && x >= left && x <= right && y >= top && y <= bottom) return { stream, link };
    }
    return null;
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
    const videos = candidates();
    const area = (v) => size(v).width * size(v).height;
    const largest = Math.max(...videos.map(area));
    const main = videos.filter((v) => area(v) === largest && v !== picture);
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
  /** A click elsewhere closes the menus. */
  const elsewhere = (e) => {
    for (const { host, close } of boxes.values()) if (e.target !== host) close?.();
  };
  const escape = (e) => {
    if (e.key === "Escape") boxes.forEach(({ close }) => close?.());
  };
  const changed = (message) => {
    if (message.type === "changed") soon();
    if (message.type === "pause") pause();
  };

  /** Pages play on when they come to the front again, and do that at once. */
  const RETURN = 3000;
  let held = null;

  /** The app plays the video now. Small ones are pictures that move, not what the person watches. */
  function pause() {
    [...document.querySelectorAll("video")].filter((v) => !v.paused && big(v)).forEach((v) => v.pause());
    // What is outside of a frame may be what starts its video, and nobody would see that here.
    if (window !== top) return;
    // Facebook stops a video while its page is covered and plays it afterwards, even if it was stopped here. So videos stay
    // stopped until the person does something on the page, or is back for a moment.
    held?.abort();
    const mine = (held = new AbortController());
    const options = { capture: true, passive: true, signal: mine.signal };
    document.addEventListener("play", ({ target }) => target.localName === "video" && big(target) && target.pause(), options);
    for (const type of ["pointerdown", "keydown", "wheel"]) addEventListener(type, (e) => e.isTrusted && mine.abort(), options);
    addEventListener("focus", () => setTimeout(() => mine.abort(), RETURN), { signal: mine.signal });
  }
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

  /** A page in the background must not keep what it has thrown away. */
  const rest = () => {
    if (!document.hidden || !picture) return;
    remove(picture);
    picture = null;
  };

  const life = new AbortController();
  const { signal } = life;
  function stop() {
    clearInterval(clock);
    clearTimeout(timer);
    life.abort();
    held?.abort();
    // Of an extension that is gone, only a part is left.
    chrome.runtime?.onMessage?.removeListener(changed);
    chrome.storage?.onChanged?.removeListener(stored);
    [...boxes.keys()].forEach(remove);
    delete globalThis.streamPlayerOverlay;
    delete globalThis.streamPlayerVideoAt;
  }

  MEDIA.forEach((type) => document.addEventListener(type, soon, { capture: true, signal }));
  addEventListener("scroll", arrange, { capture: true, passive: true, signal });
  addEventListener("resize", arrange, { signal });
  addEventListener("pointermove", pointer, { capture: true, passive: true, signal });
  addEventListener("pointerover", findPicture, { capture: true, passive: true, signal });
  addEventListener("pointerdown", elsewhere, { capture: true, signal });
  addEventListener("keydown", escape, { capture: true, signal });
  document.addEventListener("fullscreenchange", arrange, { signal });
  document.addEventListener("visibilitychange", rest, { signal });
  chrome.runtime.onMessage.addListener(changed);
  chrome.storage.onChanged.addListener(stored);
  globalThis.streamPlayerOverlay = soon;
  globalThis.streamPlayerVideoAt = videoAt;
  chrome.storage.local.get(SKIPPED).then((all) => {
    skipped = new Set(all[SKIPPED] ?? []);
    soon();
  });
})();
