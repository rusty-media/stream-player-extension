// Magnet links go to the app, unless that is switched off in the popup: then the system decides which
// program opens them. Many pages have buttons instead of links, so it also looks at where the page goes.

(() => {
  if (globalThis.streamPlayerMagnet) return;
  globalThis.streamPlayerMagnet = true;

  // See `torrent.js`.
  const TORRENTS = "torrents";
  const isMagnet = (link) => /^magnet:\?/i.test(link ?? "");
  let on = false;
  const read = (settings) => (on = settings?.magnets !== false);
  chrome.storage.local.get(TORRENTS).then((all) => read(all[TORRENTS]));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes[TORRENTS]) read(changes[TORRENTS].newValue);
  });

  /** With a key held, a click does what it always does. */
  let key = false;
  let last = { link: "", at: 0 };

  /** Whether the app gets the link. `e` must not go on then. */
  function take(e, link) {
    // Nothing without the person, and nothing if the extension was updated meanwhile.
    if (!on || key || !navigator.userActivation.isActive || !chrome.runtime?.id) return;
    e.preventDefault();
    // A page may try it in two ways at once.
    if (last.link === link && Date.now() - last.at < 1000) return;
    last = { link, at: Date.now() };
    chrome.runtime.sendMessage({ type: "magnet", link }).catch(() => {});
  }

  addEventListener(
    "click",
    (e) => {
      // Not for clicks that the page makes: those end in "navigate".
      if (!e.isTrusted) return;
      key = e.ctrlKey || e.metaKey || e.shiftKey || e.altKey;
      const link = e.composedPath().find((n) => n.localName === "a" && isMagnet(n.href))?.href;
      if (link && !e.button) take(e, link);
    },
    true,
  );
  // `location = …`, links that the page clicks itself, and the like.
  globalThis.navigation?.addEventListener("navigate", (e) => {
    if (e.cancelable && isMagnet(e.destination.url)) take(e, e.destination.url);
  });
  // `window.open`, from `magnet-page.js`.
  addEventListener("stream-player-magnet", (e) => {
    if (isMagnet(e.detail)) take(e, e.detail);
  });
})();
