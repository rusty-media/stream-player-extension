// Magnet links that are clicked go to the app, if that is switched on in the popup. Otherwise the
// system decides which program opens them, as always.

(() => {
  if (globalThis.streamPlayerMagnet) return;
  globalThis.streamPlayerMagnet = true;

  // See `torrent.js`.
  const TORRENTS = "torrents";
  let on = false;
  const read = (settings) => (on = settings?.magnets === true);
  chrome.storage.local.get(TORRENTS).then((all) => read(all[TORRENTS]));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes[TORRENTS]) read(changes[TORRENTS].newValue);
  });

  addEventListener(
    "click",
    (e) => {
      // Not for clicks that the page makes, nor with a key held, nor if the extension was updated meanwhile.
      if (!on || !e.isTrusted || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || !chrome.runtime?.id) return;
      const link = e.composedPath().find((n) => n.localName === "a" && /^magnet:\?/i.test(n.href))?.href;
      if (!link) return;
      e.preventDefault();
      chrome.runtime.sendMessage({ type: "magnet", link }).catch(() => {});
    },
    true,
  );
})();
