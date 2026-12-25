// Runs as a part of the page, as only that can see `window.open`. It has no access to the extension:
// it asks `magnet.js` with an event, and that decides.

(() => {
  const MARK = Symbol.for("stream-player");
  const open = window.open;
  if (open[MARK]) return;
  window.open = function (...args) {
    const link = String(args[0] ?? "").trim();
    if (/^magnet:\?/i.test(link) && !window.dispatchEvent(new CustomEvent("stream-player-magnet", { detail: link, cancelable: true }))) return null;
    return open.apply(this, args);
  };
  window.open[MARK] = true;
})();
