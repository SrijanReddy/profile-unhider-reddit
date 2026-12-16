# Profile Unhider

Chrome extension that surfaces publicly indexed posts and comments
for Reddit users who have hidden their profiles.

## What's what

- `extension/` — the Chrome extension. `manifest.json` lives here.
  This is the folder you load unpacked and zip for the Web Store.
- `website/` — the landing page + privacy policy (static site).

## Extension

Load unpacked: `chrome://extensions` → Developer mode → Load unpacked → select `extension/`.

Ship to the Web Store — zip ONLY the extension folder:

    cd extension && zip -r ../profile-unhider.zip . -x '*.DS_Store'

## Firefox

The Firefox add-on (addons.mozilla.org ID `profileunhider@srijanreddy`) is built from
the same `extension/` folder with its own manifest, `extension/manifest.firefox.json`:

    scripts/build-firefox.sh    # -> dist/firefox/ and dist/profile-unhider-firefox-<version>.zip

The script copies `extension/`, swaps in the Firefox manifest and takes the version from
`extension/manifest.json`, so bump the version there only. AMO only accepts a version
higher than the one it already has.

Test it: `about:debugging` → This Firefox → Load Temporary Add-on → `dist/firefox/manifest.json`.

Differences from Chrome, and why:

- **Archive requests go through the background script.** Firefox checks a content
  script's cross-site `fetch()` against the page's Content Security Policy, and
  reddit.com's policy doesn't list the archives, so requests to both servers were
  blocked. `content.js` (`archiveFetch`) asks `background.js` to make them instead.
  Chrome keeps fetching from the content script.
- **The archive hosts are in `host_permissions`** (Firefox manifest only), because the
  background script makes the requests there.
- **Host permissions are optional in Firefox MV3** and may not be granted, for example
  after an update. The popup then shows "Allow access to the archives", and the panel
  says what to do.
- `background.scripts` instead of `background.service_worker`, and
  `browser_specific_settings.gecko.id`.

## Website

Static site. Deploy from the `website/` directory — set your
Vercel/Netlify project root to `website/`.

When cutting a release, update the version history in both
`extension/whats-new.json` and the site's What's new section.
