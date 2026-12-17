# Raccoon Companion Browser Extension (`raccoon-companion`)

Built-in Chromium Manifest V3 extension seeded into the ShardBrowser Extension Library (`v2/shardbrowser-extensions/builtin-shardbrowser/raccoon-companion`).

## Zero-Fingerprint & Security Guarantees

- **Opt-in per Profile**: Available in the Extension Library by default, never force-loaded unless explicitly checked in a Profile's Extensions configuration.
- **Zero Web Page Footprint**:
  - No `content_scripts`, no `host_permissions`, no `externally_connectable`, no `web_accessible_resources`, and no `chrome_url_overrides`.
  - Omit static manifest `key` so unpacked extension IDs remain derived from each host machine's local path rather than a globally fingerprintable constant.
  - Strict Content Security Policy with `connect-src 'none'` and `script-src 'self'` (plus `frame-src 'self'` solely for same-origin blank iframe API consistency checks): the extension itself never issues external HTTP, HTTPS, or WebSocket requests, preserving ShardBrowser's `--proxy-bypass-list=<-loopback>` anti-port-scan isolation.
- **Out-of-Band Native Messaging Bridge (`com.raccoon.companion`)**:
  - Uses Chromium `chrome.runtime.connectNative` over OS `stdio` pipes with a 256-bit per-launch token bound exclusively to the launched `(connectionId, profileId)`.
  - Outbound network/exit/DNS/Tor/tracker diagnostics (`companion.who.*`) and payment connectivity probes (`companion.payment.verify`) execute from the Rust host through the Profile's exact proxy configuration without exposing proxy credentials to the browser extension.
  - Manual ShardBrowser launches keep `--remote-debugging-port` (`enable_cdp = false`) completely disabled and `--proxy-bypass-list=<-loopback>` untouched.
  - Live snapshots are cached only in in-memory `chrome.storage.session` (never written to Profile disk or exported archives).

## Built-in Views & Tools

1. **Workbench (`工作台` / `概览与代理`)**: Profile metadata & proxy editor, IP rotation, and live Plugin Profile Panels (Account Pool, Proxy Pool, Virtual Cards, etc.).
2. **Environment & Fingerprint Diagnostics (`环境检测` / `who-are-you`)**:
   - Full browser + proxy-aware environment audit covering 136 sniffer items across 7 groups, 15 disguise consistency checks (`A+`–`F` score & scene switch), 4 protocol checks, natural-language visitor portrait, target-region 5-item checklist, 7-ring fingerprint card + stability diff + 10-run history trend, OpenRTB preview, masked text & JSON export, plus interactive tools (typing rhythm, local JPEG EXIF, local fonts, gamepad, geolocation distance, motion sensors, 7-tracker probe, FP-Agent pointer monitor).
3. **Payment Connectivity Verification (`支付检测`)**:
   - Stripe / PayPal / All fast tunnel check via Profile proxy (surfaces HTTP `403`, SOCKS5 `0x02` ruleset refusals, proxy auth failure, and per-endpoint latencies) and optional live browser CDP Stripe Payment Element verification.

## Entry Points

1. **Address Bar (`chrome://raccoon`)**: Typing `chrome://raccoon` redirects immediately to `raccoon-companion.html?mode=page` (full-page workbench with `工作台` / `环境检测` / `支付检测` switcher).
2. **Browser Side Panel**: Clicking the Raccoon toolbar action opens `raccoon-companion.html?mode=sidepanel` via `chrome.sidePanel`.

## Open-Source Attribution

- Environment & fingerprint analysis modules (`who/*.mjs`) migrated and adapted from [yt1988/who-are-you](https://github.com/yt1988/who-are-you) — MIT License, Copyright (c) 2026 yt1988.
- WebAssembly feature probe (`who/wasm.mjs`) adapted from `wasm-feature-detect` — Apache License 2.0, Copyright 2019 Google Inc.
