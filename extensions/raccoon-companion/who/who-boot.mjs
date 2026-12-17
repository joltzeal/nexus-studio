// Exposes the Who-Are-You engine & panel renderer to classic-parseable `raccoon-companion.js`.
import { createWhoController, buildFpArtSvg } from './who-engine.mjs'
import { mountWhoPanel } from './who-panel.mjs'
import { GROUPS, SNIFFERS, CHECKS, PROTO } from './sniffers.mjs'

globalThis.__raccoonWho = {
  createWhoController,
  mountWhoPanel,
  buildFpArtSvg,
  GROUPS,
  SNIFFERS,
  CHECKS,
  PROTO,
}
