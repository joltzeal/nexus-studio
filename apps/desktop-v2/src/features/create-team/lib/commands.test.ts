// node --test: the guide's command lines (`npm run test:unit`).
import { test } from "node:test";
import assert from "node:assert/strict";
import { binaryCommand, dockerCommand } from "./commands.ts";

test("a name goes in as one word in either shell, and a blank one is left to the server", () => {
  assert.match(dockerCommand("Ads crew"), /-e RACCOON_SYNC_NAME='Ads crew' -e RACCOON_SYNC_BIND=0\.0\.0\.0:8787/);
  assert.match(dockerCommand("Bob's"), /RACCOON_SYNC_NAME='Bob'\\''s'/);
  assert.doesNotMatch(dockerCommand("  "), /RACCOON_SYNC_NAME/);
  assert.match(binaryCommand("Bob's", "windows"), /^\$env:RACCOON_SYNC_NAME='Bob''s'; \$env:RACCOON_SYNC_BIND='0\.0\.0\.0:8787';/);
  assert.match(binaryCommand("", "windows"), /\.\\raccoon-sync-server\.exe$/);
  assert.match(binaryCommand("Ads", "unix"), /^chmod \+x \.\/raccoon-sync-server && RACCOON_SYNC_NAME='Ads' RACCOON_SYNC_BIND=/);
});
