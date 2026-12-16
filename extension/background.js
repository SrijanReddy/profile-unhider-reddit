/* ── Uninstall feedback ──
   Open the leaving-only goodbye box when the extension is removed.
   Set on every background start, not only on install: Firefox does not
   persist the URL the way Chrome does, and re-setting it is harmless.
   Chrome opens it on removal; Firefox does too unless the extension was
   disabled first; Safari ignores the call. No new permission needed.
   The version rides in the hash query (?v=) so the site can tell which
   release someone left on; app.js reads it from either the hash or the
   query string. */
function refreshUninstallUrl() {
  if (typeof chrome === "undefined" || !chrome.runtime || !chrome.runtime.setUninstallURL) return;
  var url = "https://profile-unhider.vercel.app/#goodbye?v=" + chrome.runtime.getManifest().version;
  try {
    var result = chrome.runtime.setUninstallURL(url);
    if (result && typeof result.catch === "function") result.catch(function () {});
  } catch (e) { /* older runtimes / Safari: no-op */ }
}
refreshUninstallUrl();

chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === "install") {
    chrome.tabs.create({ url: "https://profile-unhider.vercel.app/welcome" });
    // Seed lastSeenVersion so popup.js's own version check (see popup.js) never
    // shows the what's-new screen on a brand-new install — only on later updates.
    chrome.storage.local.set({ lastSeenVersion: chrome.runtime.getManifest().version });
  }

  /* ── fallback (pre-2026-08-31): showWhatsNew flag set on reason === "update" ──
     Replaced by a version-comparison check that popup.js runs on every open
     (see popup.js), since onInstalled's "update" reason turned out to be an
     unreliable trigger to depend on in some dev/reload setups (e.g. more than
     one copy of the unpacked extension loaded). Uncomment this to revert:
  else if (details.reason === "update") {
    chrome.storage.local.set({ showWhatsNew: true });
  }
  */
});

/* ── [Firefox] Archive requests on behalf of content.js ──
   Why: in Firefox, a Manifest V3 content script's fetch() to another site is
   checked against the PAGE's Content Security Policy. reddit.com's policy does not
   list the archives, so Firefox blocked every request to Server 1 (Arctic Shift)
   AND Server 2 (PullPush) before it left the browser. The panel saw two network
   errors and reported both servers as down, while the same code worked in Chrome,
   which exempts content scripts from the page's policy.
   The extension's own background script is not under reddit.com's policy, so in
   Firefox content.js asks this listener to make the request instead (see
   archiveFetch in content.js). Chrome keeps fetching directly from content.js and
   never sends this message, so Chrome needs no new permission.

   Safety: only HTTPS requests to the two archive hosts are made, with no cookies;
   any other URL is refused. Only this extension's own scripts can send runtime
   messages, never the web page. */
var ARCHIVE_HOSTS = ["arctic-shift.photon-reddit.com", "api.pullpush.io"];
var ARCHIVE_ORIGINS = ARCHIVE_HOSTS.map(function (h) { return "https://" + h + "/*"; });
// Rate-limit headers content.js reads (see serverRequestedWait in content.js).
var PASS_HEADERS = ["x-ratelimit-reset", "x-ratelimit-reset-at", "retry-after"];

chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
  if (!msg || msg.type !== "rpu-archive-fetch") return false;
  var url;
  try { url = new URL(msg.url); } catch (e) { sendResponse({ error: "bad-url" }); return false; }
  if (url.protocol !== "https:" || ARCHIVE_HOSTS.indexOf(url.hostname) === -1) {
    sendResponse({ error: "bad-url" });
    return false;
  }
  var ctl = new AbortController();
  var timer = setTimeout(function () { ctl.abort(); }, Math.min(Number(msg.timeoutMs) || 12000, 30000));
  fetch(url.href, { headers: { Accept: "application/json" }, credentials: "omit", signal: ctl.signal })
    .then(function (res) {
      return res.text().then(function (text) {
        var headers = {};
        PASS_HEADERS.forEach(function (n) { var v = res.headers.get(n); if (v !== null) headers[n] = v; });
        sendResponse({ ok: res.ok, status: res.status, headers: headers, text: text });
      });
    })
    .catch(function (e) {
      if (e && e.name === "AbortError") { sendResponse({ error: "timeout" }); return; }
      // Firefox MV3 treats host permissions as optional: users who installed before
      // this version, or who switched access off, may not have granted the archives.
      // Tell content.js so the panel can say how to fix it instead of retrying blindly.
      var report = function (granted) { sendResponse({ error: granted ? "network" : "permission" }); };
      try {
        var p = chrome.permissions.contains({ origins: ARCHIVE_ORIGINS }, report);
        if (p && typeof p.then === "function") p.then(report, function () { report(true); });
      } catch (err) { report(true); }
    })
    .finally(function () { clearTimeout(timer); });
  return true; // keep sendResponse alive for the async reply
});
