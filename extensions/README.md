# Standalone extensions

This directory contains standalone native helpers that can be built and verified
independently of the Raccoon pnpm workspace.

- Nothing here is part of `pnpm-workspace.yaml`.
- Nothing here is imported by `apps/desktop`, `apps/desktop-v2`, or `packages/*`.
- Each directory owns its own standalone `Makefile` and verification script.

`raccoon-virtual-camera` provides the standalone macOS AVFoundation camera
bridge (`libraccoon_obs_camera_bridge.dylib`) and end-to-end `ShardX` + `OBS
Virtual Camera` verification harness. Raccoon's Tauri backend compiles its own
embedded copy from `apps/desktop/src-tauri/macos/obs_camera_bridge.m` during
macOS builds without depending on this directory.

`raccoon-companion` provides the built-in zero-fingerprint Chromium MV3 extension
(`chrome://raccoon` full-page view and `chrome.sidePanel` sidebar) seeded into
the ShardBrowser Extension Library by `apps/desktop/src-tauri/src/core/shardbrowser_extensions.rs`.
