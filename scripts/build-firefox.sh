#!/usr/bin/env bash
# Builds the Firefox package of Profile Unhider into dist/firefox/ and
# dist/profile-unhider-firefox-<version>.zip, ready to upload to addons.mozilla.org.
#
# extension/ is the Chrome build as-is. Firefox needs a different manifest
# (extension/manifest.firefox.json):
#   - background.scripts instead of background.service_worker (Firefox has no
#     extension service workers),
#   - the two archive hosts in host_permissions, because in Firefox the background
#     script makes the archive requests (see background.js, "[Firefox]"),
#   - browser_specific_settings.gecko.id = the add-on's existing AMO ID.
# The version is always copied from extension/manifest.json so the two builds
# can't drift apart.
set -euo pipefail
cd "$(dirname "$0")/.."

version=$(python3 -c 'import json; print(json.load(open("extension/manifest.json"))["version"])')
out=dist/firefox
rm -rf "$out" && mkdir -p "$out"
cp -R extension/. "$out/"
rm "$out/manifest.firefox.json"
python3 - "$version" "$out/manifest.json" <<'PY'
import json, sys
version, path = sys.argv[1], sys.argv[2]
m = json.load(open("extension/manifest.firefox.json"))
m["version"] = version
open(path, "w").write(json.dumps(m, indent=2) + "\n")
PY
find "$out" -name .DS_Store -delete
zip_path="dist/profile-unhider-firefox-$version.zip"
rm -f "$zip_path"
(cd "$out" && zip -qr "../profile-unhider-firefox-$version.zip" .)
echo "Built $zip_path (version $version)"
