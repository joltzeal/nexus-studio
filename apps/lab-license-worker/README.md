# Raccoon Laboratory Gate Worker

Standalone Cloudflare Worker + D1 service for issuing, redeeming, refreshing, and revoking
Raccoon Laboratory access passes (`RLAB-...`), completely decoupled from the plugin store
and plugin license service (`apps/license-worker`).

## Account & Isolation

- Cloudflare Account: `bravesfly@hotmail.com` (`aad2ea366b599f9857806bc75d220e5f`)
- Worker Name: `raccoon-lab-license`
- D1 Database: `raccoon-lab-license`
- Operator Secrets Directory: `~/.config/raccoon/lab-license-worker/` (`0700`, never committed)
- Card Prefix: `RLAB-<24 uppercase alphanumeric>`

## Endpoints

- `GET /health` → `{ "ok": true, "gate": "laboratory" }`
- `GET /v1/admin/skus` (Bearer `ADMIN_TOKEN`) → lists enabled preset SKUs (`lab-trial-7d`, `lab-month`, `lab-quarter`, `lab-year`).
- `POST /v1/admin/cards` (Bearer `ADMIN_TOKEN`) → `{ "sku": "lab-month", "count": 1, "note": "optional" }` or `{ "durationDays": 14, "count": 1, "note": "optional" }`.
- `POST /v1/admin/revoke` (Bearer `ADMIN_TOKEN`) → `{ "code": "RLAB-..." }` or `{ "passId": "<uuid>" }`.
- `POST /v1/pass/redeem` (Ed25519 device headers) → `{ "code": "RLAB-...", "devicePublicKey": "<base64>" }`.
- `POST /v1/pass/refresh` (Ed25519 device headers) → `{ "passId": "<uuid>", "devicePublicKey": "<base64>" }`.

Use the local operator TUI (`rtk proxy pnpm run gate:tui`) to issue and manage codes interactively.
