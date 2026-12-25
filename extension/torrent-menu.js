// The page's side of "Open in Stream Player" in the menu of the right mouse button: it knows what was under
// the mouse, and where a button goes that is no link. See `torrent.js`.

(() => {
  if (globalThis.streamPlayerTorrent) return;
  globalThis.streamPlayerTorrent = true;

  // Only with a whole hash: a script may put the link together from pieces.
  const LINK = /magnet:\?[^\s"'<>\\]*xt=urn:bt[im]h:[a-z0-9]{32}[^\s"'<>\\]*|https?:\/\/[^\s"'<>\\]+\.torrent\b[^\s"'<>\\)]*/gi;
  const BUTTON = "a, button, input, [role=button], [onclick]";
  const MAX_LINKS = 5;
  /** A button may ask its server first. */
  const PATIENCE = 4000;

  let path = [];
  addEventListener("contextmenu", (e) => (path = e.composedPath().filter((n) => n instanceof Element)), true);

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
    note.textContent = chrome.i18n.getMessage("noTorrent");
    note.style.cssText = "font:14px system-ui;color:#fff;background:#1c1917;border-radius:8px;padding:12px 16px;max-width:320px";
    note.setAttribute("role", "status");
    host.attachShadow({ mode: "closed" }).append(note);
    document.documentElement.append(host);
    setTimeout(() => host.remove(), 5000);
  }

  chrome.runtime.onMessage.addListener(({ type }, _sender, reply) => {
    if (type === "torrentLinks") reply(links());
    else if (type === "torrentNone") none();
    else if (type === "torrentClick") {
      click().then(reply);
      return true;
    }
    return false;
  });
})();
