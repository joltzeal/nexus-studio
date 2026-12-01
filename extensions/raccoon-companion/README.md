# Raccoon Companion Browser Extension (`raccoon-companion`)

Built-in Chromium Manifest V3 extension seeded into the ShardBrowser Extension Library (`v2/shardbrowser-extensions/builtin-shardbrowser/raccoon-companion`).

## Zero-Fingerprint & Security Guarantees

- **Opt-in per Profile**: Available in the Extension Library by default, never force-loaded unless explicitly checked in a Profile's Extensions configuration.
- **Zero Web Page Footprint**:
  - No `content_scripts`, no `host_permissions`, no `externally_connectable`, no `web_accessible_resources`, and no `chrome_url_overrides`.
  - Omit static manifest `key` so unpacked extension IDs remain derived from each host machine's local path rather than a globally fingerprintable constant.
  - Strict Content Security Policy with `connect-src 'none'`: the extension never issues HTTP, HTTPS, or WebSocket requests, preserving ShardBrowser's `--proxy-bypass-list=<-loopback>` anti-port-scan isolation.
- **Out-of-Band Native Messaging Bridge (`com.raccoon.companion`)**:
  - Uses Chromium `chrome.runtime.connectNative` over OS `stdio` pipes with a 256-bit per-launch token bound exclusively to the launched `(connectionId, profileId)`.
  - Manual ShardBrowser launches keep `--remote-debugging-port` (`enable_cdp = false`) completely disabled and `--proxy-bypass-list=<-loopback>` untouched.
  - Live snapshots are cached only in in-memory `chrome.storage.session` (never written to Profile disk or exported archives).

## Entry Points

1. **Address Bar (`chrome://raccoon`)**: Typing `chrome://raccoon` redirects immediately to `raccoon-companion.html?mode=page` (full-page Bento workbench).
2. **Browser Side Panel**: Clicking the Raccoon toolbar action opens `raccoon-companion.html?mode=sidepanel` via `chrome.sidePanel`.
