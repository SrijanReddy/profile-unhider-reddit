(function () {
  "use strict";

  const toggle = document.getElementById("toggle");
  const statusBox = document.getElementById("status-box");
  const statusDot = document.getElementById("status-dot");
  const statusTitle = document.getElementById("status-title");
  const statusSub = document.getElementById("status-sub");
  const statProfiles = document.getElementById("stat-profiles");
  const statPosts = document.getElementById("stat-posts");
  const resetBtn = document.getElementById("reset-btn");
  const refreshBtn = document.getElementById("refresh-btn");
  const supportLink = document.getElementById("support-link");

  /* ── Compact stat counts: under 1,000 exact, then 1.2k / 10k / 100k / 1M.
     The raw count is written straight into a 20px number today, so 1000000
     would crowd its half of the stat row. Full number stays on hover. ── */
  function formatCount(n) {
    n = Number(n) || 0;
    if (n < 1000) return String(n);
    if (n < 1000000) {
      const k = n / 1000;
      return (k < 10 ? k.toFixed(1).replace(/\.0$/, "") : Math.floor(k)) + "k";
    }
    const m = n / 1000000;
    return (m < 10 ? m.toFixed(1).replace(/\.0$/, "") : Math.floor(m)) + "M";
  }
  function setStat(el, n) {
    n = Number(n) || 0;
    el.textContent = formatCount(n);
    el.title = n.toLocaleString("en-US");
  }

  /* ── Support: deep-link to the website's support form ── */
  if (supportLink) {
    supportLink.addEventListener("click", () => {
      chrome.tabs.create({ url: "https://profile-unhider.vercel.app/#support" });
    });
  }

  const defaultView = document.getElementById("default-view");
  const whatsNewView = document.getElementById("whats-new-view");
  const wnBadge = document.getElementById("wn-badge");
  const wnTitle = document.getElementById("wn-title");
  const wnItems = document.getElementById("wn-items");
  const wnGotIt = document.getElementById("wn-got-it");

  /* ── theme (shared with the on-page panel via chrome.storage "theme") ──
     The popup has always been dark, so it stays dark until the user picks light. */
  const themeBtn = document.getElementById("theme-btn");
  const SUN = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
  const MOON = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>';
  function applyPopupTheme(t) {
    const light = t === "light";
    document.documentElement.setAttribute("data-theme", light ? "light" : "dark");
    themeBtn.innerHTML = light ? MOON : SUN; // icon shows where a click takes you
  }
  chrome.storage.local.get(["theme"], (res) => applyPopupTheme(res.theme));
  themeBtn.addEventListener("click", () => {
    const next = document.documentElement.getAttribute("data-theme") === "light" ? "dark" : "light";
    chrome.storage.local.set({ theme: next });
    applyPopupTheme(next);
  });

  document.getElementById("version-label").textContent = "v" + chrome.runtime.getManifest().version;

  /* ── What's new ──
     Detected by comparing the current version against the last one this popup
     recorded, checked fresh on every open — rather than trusting a flag set by
     background.js's onInstalled(reason:"update"), which isn't a reliable signal
     in every dev/reload setup (e.g. more than one copy of the unpacked extension
     loaded at once). A fresh install has no lastSeenVersion yet; background.js
     seeds it on install so this never fires there, only on later version bumps. */
  chrome.storage.local.get(["lastSeenVersion"], (res) => {
    const version = chrome.runtime.getManifest().version;
    const lastSeen = res.lastSeenVersion;
    if (lastSeen === undefined) { chrome.storage.local.set({ lastSeenVersion: version }); return; }
    if (lastSeen === version) return;
    fetch(chrome.runtime.getURL("whats-new.json"))
      .then((r) => r.json())
      .then((data) => {
        const entry = data[version];
        if (entry) {
          renderWhatsNew(entry, version);
        } else {
          chrome.storage.local.set({ lastSeenVersion: version });
        }
      })
      .catch(() => {});
  });

  function renderWhatsNew(entry, version) {
    wnBadge.textContent = "UPDATED TO V" + version;
    wnTitle.textContent = entry.title || "What's new";
    wnItems.innerHTML = "";
    (entry.items || []).forEach((item) => {
      const row = document.createElement("div");
      row.className = "wn-item";

      const icon = document.createElement("div");
      icon.className = "wn-item-icon";
      icon.textContent = item.icon || "✨";

      const text = document.createElement("div");
      text.className = "wn-item-text";
      const title = document.createElement("strong");
      title.textContent = item.title || "";
      const desc = document.createElement("span");
      desc.textContent = item.desc || "";
      text.appendChild(title);
      text.appendChild(desc);

      row.appendChild(icon);
      row.appendChild(text);
      wnItems.appendChild(row);
    });
    defaultView.style.display = "none";
    whatsNewView.style.display = "";
  }

  wnGotIt.addEventListener("click", () => {
    chrome.storage.local.set({ lastSeenVersion: chrome.runtime.getManifest().version });
    whatsNewView.style.display = "none";
    defaultView.style.display = "";
  });

  /* ── Enable toggle: a labelled On/Off pill backed by a real checkbox.
     toggle.checked is the source of truth; the label text follows it. ── */
  const toggleLabel = document.getElementById("toggle-label");
  function setToggleUI(enabled) {
    toggle.checked = enabled;
    if (toggleLabel) toggleLabel.textContent = enabled ? "On" : "Off";
  }

  /* ── Load state ── */
  chrome.storage.local.get(["profilesRevealed", "postsSurfaced", "enabled"], (res) => {
    setStat(statProfiles, res.profilesRevealed);
    setStat(statPosts, res.postsSurfaced);
    const enabled = res.enabled !== false;
    setToggleUI(enabled);
    if (!enabled) {
      setStatus("disabled", "", "Extension disabled", "Click toggle to re-enable");
    } else {
      updatePageStatus();
    }
  });

  /* ── Toggle ── */
  toggle.addEventListener("change", () => {
    const nowEnabled = toggle.checked;
    chrome.storage.local.set({ enabled: nowEnabled });
    setToggleUI(nowEnabled);
    if (!nowEnabled) {
      setStatus("disabled", "", "Extension disabled", "Click toggle to re-enable");
    } else {
      updatePageStatus();
    }
  });

  /* ── Refresh page ── */
  refreshBtn.addEventListener("click", () => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (tabs && tabs[0]) {
        chrome.tabs.reload(tabs[0].id);
        window.close();
      }
    });
  });

  /* ── Reset stats: two taps. First tap arms (3s window), second confirms.
     Reset is a quiet text link now, so an accidental single tap must not
     wipe the counts. ── */
  var resetArmed = false;
  var resetArmTimer = null;
  function disarmReset() {
    resetArmed = false;
    resetBtn.classList.remove("armed");
    resetBtn.textContent = "Reset stats";
    if (resetArmTimer) { clearTimeout(resetArmTimer); resetArmTimer = null; }
  }
  resetBtn.addEventListener("click", () => {
    if (!resetArmed) {
      resetArmed = true;
      resetBtn.classList.add("armed");
      resetBtn.textContent = "Tap again to confirm reset";
      resetArmTimer = setTimeout(disarmReset, 3000);
      return;
    }
    disarmReset();
    chrome.storage.local.set({ profilesRevealed: 0, postsSurfaced: 0 }, () => {
      setStat(statProfiles, 0);
      setStat(statPosts, 0);
    });
  });

  /* ── Page status ── */
  function updatePageStatus() {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (!tabs || !tabs[0]) { setStatus("idle", "", "No active tab", "Open Reddit to use this extension"); return; }
      const url = tabs[0].url || "";
      if (!url.includes("reddit.com")) { setStatus("idle", "", "Not a Reddit page", "Extension idle on this tab"); return; }
      if (!url.includes("reddit.com/user/")) { setStatus("active", "", "Active — watching", "Navigate to a Reddit profile to use"); return; }
      chrome.tabs.sendMessage(tabs[0].id, { type: "getStatus" }, (response) => {
        if (chrome.runtime.lastError) { setStatus("active", "", "Active — watching", "On a Reddit profile page"); return; }
        if (response && response.injected) {
          setStatus("detected", "detected", "Hidden profile detected", "Reveal button injected on this page");
        } else {
          setStatus("active", "", "Active — watching", "No hidden profile detected yet");
        }
      });
    });
  }

  function setStatus(dotClass, boxClass, title, sub) {
    statusDot.className = "status-dot " + dotClass;
    statusBox.className = "status-box " + boxClass;
    statusTitle.textContent = title;
    statusSub.textContent = sub;
  }

  /* ── [Firefox] Access to the archive sites ──
     Firefox treats Manifest V3 host permissions as optional: they can be off after an
     update or switched off by the user, and then the background script can't reach the
     archives (see background.js). The manifest for Firefox lists the archives in
     host_permissions; this box appears only when they aren't granted, and the button
     asks Firefox for them. permissions.request() has to run from a click, which is why
     this lives in the popup rather than the Reddit page. Chrome's manifest doesn't list
     the archives (Chrome fetches them from the page), so Chrome never shows the box. */
  const ARCHIVE_ORIGINS = ["https://arctic-shift.photon-reddit.com/*", "https://api.pullpush.io/*"];
  const permBox = document.getElementById("perm-box");
  const permBtn = document.getElementById("perm-btn");
  const wantsArchiveHosts = (chrome.runtime.getManifest().host_permissions || []).some((h) => ARCHIVE_ORIGINS.indexOf(h) !== -1);

  function checkArchiveAccess() {
    if (!permBox || !wantsArchiveHosts || !chrome.permissions) return;
    chrome.permissions.contains({ origins: ARCHIVE_ORIGINS }, (granted) => { permBox.hidden = !!granted; });
  }

  if (permBtn) {
    permBtn.addEventListener("click", () => {
      chrome.permissions.request({ origins: ARCHIVE_ORIGINS }, (granted) => {
        if (!granted) return;
        permBox.hidden = true;
        setStatus("active", "", "Access allowed", "Reload the Reddit tab to load posts");
      });
    });
  }
  checkArchiveAccess();
})();
