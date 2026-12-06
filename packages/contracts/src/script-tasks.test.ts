import { describe, expect, it } from 'vitest'

import {
  ScriptPackManifestSchema,
  ScriptRunRecordSchema,
  ScriptRunRequestSchema,
} from './script-tasks.js'

describe('script-tasks contracts', () => {
  it('validates a multi-task manifest and forces password fields to secret=true', () => {
    const parsed = ScriptPackManifestSchema.parse({
      schemaVersion: 1,
      id: 'raccoon.sample-pack',
      name: 'Raccoon Sample Scripts',
      version: '0.1.0',
      description: 'Sample CDP check and form dry-run tasks',
      tasks: [
        {
          id: 'page-health-check',
          name: 'Page Health Check',
          category: 'check',
          driver: 'cdp',
          entry: 'tasks/health-check.mjs',
          dryRunDefault: true,
          fields: [
            {
              name: 'targetUrl',
              label: 'Target URL',
              type: 'text',
              required: true,
            },
            {
              name: 'accountSecret',
              label: 'Password',
              type: 'password',
            },
          ],
        },
        {
          id: 'webdriver-placeholder',
          name: 'WebDriver Placeholder',
          category: 'custom',
          driver: 'webdriver',
          entry: 'tasks/webdriver.mjs',
        },
      ],
    })

    expect(parsed.tasks).toHaveLength(2)
    expect(parsed.tasks[0]?.fields[1]?.secret).toBe(true)
    expect(parsed.tasks[1]?.driver).toBe('webdriver')
  })

  it('rejects parent-traversal entry paths, duplicate task ids, and select fields without options', () => {
    expect(() =>
      ScriptPackManifestSchema.parse({
        schemaVersion: 1,
        id: 'bad.pack',
        name: 'Bad Pack',
        version: '0.1.0',
        tasks: [
          {
            id: 'escape',
            name: 'Escape',
            entry: '../outside.mjs',
          },
        ],
      }),
    ).toThrow(/relative/)

    expect(() =>
      ScriptPackManifestSchema.parse({
        schemaVersion: 1,
        id: 'dup.pack',
        name: 'Dup Pack',
        version: '0.1.0',
        tasks: [
          { id: 'same-id', name: 'One', entry: 'one.mjs' },
          { id: 'same-id', name: 'Two', entry: 'two.mjs' },
        ],
      }),
    ).toThrow(/Duplicate task id/)

    expect(() =>
      ScriptPackManifestSchema.parse({
        schemaVersion: 1,
        id: 'select.pack',
        name: 'Select Pack',
        version: '0.1.0',
        tasks: [
          {
            id: 'pick',
            name: 'Pick',
            entry: 'pick.mjs',
            fields: [{ name: 'mode', label: 'Mode', type: 'select' }],
          },
        ],
      }),
    ).toThrow(/requires options/)
  })

  it('validates ScriptRunRequest defaults and ScriptRunRecord payloads', () => {
    const req = ScriptRunRequestSchema.parse({
      operationId: '11111111-1111-4111-8111-111111111111',
      packId: 'raccoon.sample-pack',
      taskId: 'page-health-check',
      connectionId: 'builtin-shardbrowser',
      profileId: '22222222-2222-4222-8222-222222222222',
    })
    expect(req.dryRun).toBe(true)
    expect(req.timeoutMs).toBe(60_000)

    const record = ScriptRunRecordSchema.parse({
      runId: 'run-1',
      operationId: req.operationId,
      packId: req.packId,
      packName: 'Raccoon Sample Scripts',
      taskId: req.taskId,
      taskName: 'Page Health Check',
      driver: 'cdp',
      connectionId: req.connectionId,
      profileId: req.profileId,
      profileName: 'US-01',
      dryRun: true,
      status: 'dry_run_ok',
      startedAt: '2026-12-05T00:00:00Z',
      finishedAt: '2026-12-05T00:00:01Z',
      durationMs: 1000,
      reusedCdp: true,
      profileStopped: false,
      currentUrl: 'https://example.com/',
      logs: ['connected over CDP'],
      output: { title: 'Example Domain' },
      error: null,
    })
    expect(record.status).toBe('dry_run_ok')
  })
})
