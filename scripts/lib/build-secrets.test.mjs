import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { normalizeEnvSecret, resolveBuildSecret } from './build-secrets.mjs'

const tempDirs = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('build-secrets resolution', () => {
  it('strips accidental KEY= prefixes and matching quotes', () => {
    expect(
      normalizeEnvSecret('VITE_GOOGLE_MAPS_API_KEY="AIzaExampleKey12345"', [
        'VITE_GOOGLE_MAPS_API_KEY',
      ]),
    ).toBe('AIzaExampleKey12345')
    expect(normalizeEnvSecret("'AIzaSingleQuoted12345'")).toBe('AIzaSingleQuoted12345')
  })

  it('prefers explicit env vars over .env files and operator slots', () => {
    const root = mkdtempSync(join(tmpdir(), 'raccoon-build-secret-root-'))
    const home = mkdtempSync(join(tmpdir(), 'raccoon-build-secret-home-'))
    tempDirs.push(root, home)

    writeFileSync(join(root, '.env.local'), 'GOOGLE_MAPS_API_KEY=from-dotenv\n')
    mkdirSync(join(home, '.config/raccoon/vinted-helper'), { recursive: true })
    writeFileSync(
      join(home, '.config/raccoon/vinted-helper/GOOGLE_MAPS_API_KEY'),
      'from-operator-slot\n',
    )

    expect(
      resolveBuildSecret({
        root,
        homeDir: home,
        envNames: ['VITE_GOOGLE_MAPS_API_KEY', 'GOOGLE_MAPS_API_KEY'],
        operatorSlot: 'vinted-helper/GOOGLE_MAPS_API_KEY',
        env: { VITE_GOOGLE_MAPS_API_KEY: '"from-env"' },
      }),
    ).toBe('from-env')

    expect(
      resolveBuildSecret({
        root,
        homeDir: home,
        envNames: ['VITE_GOOGLE_MAPS_API_KEY', 'GOOGLE_MAPS_API_KEY'],
        operatorSlot: 'vinted-helper/GOOGLE_MAPS_API_KEY',
        env: {},
      }),
    ).toBe('from-dotenv')

    rmSync(join(root, '.env.local'))
    expect(
      resolveBuildSecret({
        root,
        homeDir: home,
        envNames: ['VITE_GOOGLE_MAPS_API_KEY', 'GOOGLE_MAPS_API_KEY'],
        operatorSlot: 'vinted-helper/GOOGLE_MAPS_API_KEY',
        env: {},
      }),
    ).toBe('from-operator-slot')
  })
})
