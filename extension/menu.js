// The page's side of "Open in Stream Player" in the menu of the right mouse button: it knows what was under
// the mouse, a video or a torrent, and where a button goes that is no link. See `torrent.js`.

(() => {
  if (globalThis.streamPlayerMenu) return;
  globalThis.streamPlayerMenu = true;

  // Only with a whole hash: a script may put the link together from pieces.
  const LINK = /magnet:\?[^\s"'<>\\]*xt=urn:bt[im]h:[a-z0-9]{32}[^\s"'<>\\]*|https?:\/\/[^\s"'<>\\]+\.torrent\b[^\s"'<>\\)]*/gi;
  const BUTTON = "a, button, input, [role=button], [onclick]";
  const MAX_LINKS = 5;
  /** A button may ask its server first. */
  const PATIENCE = 4000;

  let path = [];
  let video = null;

  const button = () => path.find((n) => n.matches(BUTTON)) ?? path[0];

  /** The links that are written at the button itself. */
  function links() {
    const end = path.indexOf(button());
    const found = [];
    for (const node of path.slice(0, end + 1)) {
      if (node.localName === "a" && node.href) found.push(node.href);
      for (const { value } of node.attributes) {
        found.push(...(value.match(LINK) ?? []));
        if (/^[^\s"'<>]+\.torrent(\?\S*)?$/i.test(value) && URL.canParse(value, document.baseURI)) found.push(new URL(value, document.baseURI).href);
      }
    }
    // A link that is only written there as text.
    if (path[0]?.childElementCount === 0) found.push(...(path[0].textContent.slice(0, 5000).match(LINK) ?? []));
    return [...new Set(found)].slice(0, MAX_LINKS);
  }

  /** A link to a video of YouTube, on any page. */
  function youtube() {
    // Not in the store: begin
    const link = path.find((n) => n.localName === "a" && n.href)?.href ?? "";
    const id = /^https?:\/\/(?:(?:www|m|music)\.youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|live\/)|youtu\.be\/)([\w-]{11})(?![\w-])/.exec(link)?.[1];
    const url = id && `https://www.youtube.com/watch?v=${id}`;
    if (url) return { stream: { url, kind: "youtube" }, link: url };
    // Not in the store: end
    return null;
  }

  const isTorrent = (link) => new RegExp(LINK.source, "i").test(link);

  /** Whether it could be a torrent. Many links and buttons only tell where they go when they are clicked. */
  function maybe() {
    const node = button();
    if (!node?.matches(BUTTON)) return Boolean(node) && getComputedStyle(node).cursor === "pointer" && !node.closest("a");
    if (node.localName === "input") return /^(button|submit|image)$/.test(node.type);
    if (node.localName !== "a" || node.hasAttribute("onclick") || node.hasAttribute("download")) return true;
    // Most links are only other pages.
    const href = node.getAttribute("href") ?? "";
    return !href || /^(#|javascript:)/i.test(href) || /torrent|magnet|download|\bdl\b|tải/i.test(`${href} ${node.textContent.slice(0, 200)} ${node.title}`);
  }

  function look(e) {
    path = e.composedPath().filter((n) => n instanceof Element);
    // A link to a torrent may be on top of a video.
    const torrent = links().some(isTorrent);
    video = torrent ? null : youtube() ?? (globalThis.streamPlayerVideoAt?.(e.clientX, e.clientY) ?? null);
    return torrent || Boolean(video) || maybe();
  }

  /** The browser does not wait for us when it shows the menu, so it has to know before the click. */
  let told = null;
  let looked = 0;
  function tell(e) {
    // The extension was updated or removed: this script belongs to the old one.
    if (!chrome.runtime?.id) return stop();
    looked = Date.now();
    const on = look(e);
    if (on === told) return;
    told = on;
    chrome.runtime.sendMessage({ type: "menuState", on }).catch(() => {});
  }
  const life = new AbortController();
  const { signal } = life;
  function stop() {
    life.abort();
    [path, video] = [[], null];
    delete globalThis.streamPlayerMenu;
  }

  // Another frame or tab may have told something else meanwhile.
  document.addEventListener("pointerenter", (e) => {
    told = null;
    tell(e);
  }, { signal });
  addEventListener("focus", () => (told = null), { signal });
  addEventListener("pointermove", (e) => Date.now() - looked > 60 && tell(e), { capture: true, passive: true, signal });
  addEventListener("pointerover", tell, { capture: true, passive: true, signal });
  addEventListener("contextmenu", tell, { capture: true, signal });
  // A page in the background must not keep what it has thrown away.
  document.addEventListener("visibilitychange", () => document.hidden && ([path, video] = [[], null]), { signal });

  /** Clicks the button and tells where the page wants to go, instead of going there. */
  function click() {
    return new Promise((resolve) => {
      const done = new AbortController();
      const finish = (link) => {
        done.abort();
        resolve(link);
      };
      const { signal } = done;
      const take = (e, link) => {
        if (!/^(https?|magnet):/i.test(link)) return;
        e.preventDefault();
        finish(link);
      };
      // `location = …` and links. Not forms, as only the browser can send them.
      globalThis.navigation?.addEventListener("navigate", (e) => {
        if (e.cancelable && !e.formData && !e.hashChange) take(e, e.destination.url);
      }, { signal });
      // Links to a new tab. The page comes first.
      addEventListener("click", (e) => {
        const link = !e.defaultPrevented && e.composedPath().find((n) => n.localName === "a" && n.href);
        if (link && link.target && link.target !== "_self") take(e, link.href);
      }, { signal });
      // `window.open`, see `catchOpen`.
      addEventListener("stream-player-open", (e) => take(e, e.detail), { signal });
      setTimeout(() => finish(null), PATIENCE);
      const node = button();
      if (!node?.isConnected) return finish(null);
      if (node.click) node.click();
      else node.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, composed: true }));
    });
  }

  function none() {
    const host = document.createElement("div");
    host.style.cssText = "all:initial;position:fixed;z-index:2147483647;right:16px;bottom:16px";
    const note = document.createElement("div");
    note.textContent = chrome.i18n.getMessage("nothingHere");
    note.style.cssText = "font:14px system-ui;color:#fff;background:#1c1917;border-radius:8px;padding:12px 16px;max-width:320px";
    note.setAttribute("role", "status");
    host.attachShadow({ mode: "closed" }).append(note);
    document.documentElement.append(host);
    setTimeout(() => host.remove(), 5000);
  }

  chrome.runtime.onMessage.addListener(({ type }, _sender, reply) => {
    if (type === "menuVideo") reply(video);
    else if (type === "torrentLinks") reply(links());
    else if (type === "menuNone") none();
    else if (type === "torrentClick") {
      click().then(reply);
      return true;
    }
    return false;
  });
})();
