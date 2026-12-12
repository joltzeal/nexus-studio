import assert from 'node:assert/strict'
import test from 'node:test'
import {
  ERROR_ALERT_COOLDOWN_MS,
  evaluateMonitorErrorAlerts,
  muteMonitorFailures,
  summarizeMonitorFailures,
  unmutedFailures,
  type MonitorAlertRecord,
} from './error-alerts.ts'
import type { Monitor, Run } from './model.ts'

function monitor(overrides: Partial<Monitor> = {}): Monitor {
  return {
    id: 'm1',
    name: 'Nike',
    searchUrl: 'https://vinted.fr/catalog?search_text=nike',
    kind: 'catalog',
    host: 'vinted.fr',
    userId: null,
    proxyId: null,
    intervalMinutes: 10,
    maxPages: 3,
    perPage: 20,
    enabled: true,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    lastRunAt: '2026-12-01T10:00:00.000Z',
    lastStatus: 'failed',
    ...overrides,
  }
}

function run(overrides: Partial<Run> = {}): Run {
  return {
    id: 'r1',
    monitorId: 'm1',
    monitorName: 'Nike',
    status: 'failed',
    startedAt: '2026-12-01T10:00:00.000Z',
    finishedAt: '2026-12-01T10:00:05.000Z',
    discovered: 0,
    inserted: 0,
    updated: 0,
    userFailed: 0,
    skipped: 0,
    failed: 1,
    truncated: false,
    pages: 0,
    error: '代理连接超时',
    ...overrides,
  }
}

test('summarizeMonitorFailures uses health fields and falls back to recent runs', () => {
  const withFields = summarizeMonitorFailures([
    monitor({
      id: 'a',
      name: 'Alpha',
      lastError: '站点拒绝访问 (403)',
      consecutiveFailures: 6,
      firstFailureAt: '2026-12-01T08:00:00.000Z',
      lastFailureAt: '2026-12-01T10:00:00.000Z',
    }),
    monitor({
      id: 'ok',
      name: 'Healthy',
      lastStatus: 'success',
      lastError: null,
      consecutiveFailures: 0,
    }),
    monitor({
      id: 'disabled',
      name: 'Disabled',
      enabled: false,
      lastError: 'ignored',
      consecutiveFailures: 3,
    }),
  ])
  assert.equal(withFields.length, 1)
  assert.equal(withFields[0]?.monitorId, 'a')
  assert.equal(withFields[0]?.consecutiveFailures, 6)
  assert.equal(withFields[0]?.error, '站点拒绝访问 (403)')

  const legacyFallback = summarizeMonitorFailures(
    [monitor({ id: 'legacy', name: 'Legacy' })],
    [
      run({
        id: 'r3',
        monitorId: 'legacy',
        startedAt: '2026-12-01T10:20:00.000Z',
        finishedAt: '2026-12-01T10:20:05.000Z',
        error: '代理认证失败',
      }),
      run({
        id: 'r2',
        monitorId: 'legacy',
        startedAt: '2026-12-01T10:10:00.000Z',
        finishedAt: '2026-12-01T10:10:05.000Z',
        error: '代理连接失败',
      }),
      run({
        id: 'r1',
        monitorId: 'legacy',
        status: 'success',
        startedAt: '2026-12-01T10:00:00.000Z',
        finishedAt: '2026-12-01T10:00:05.000Z',
        error: null,
      }),
    ],
  )
  assert.equal(legacyFallback.length, 1)
  assert.equal(legacyFallback[0]?.consecutiveFailures, 2)
  assert.equal(legacyFallback[0]?.error, '代理认证失败')
  assert.equal(legacyFallback[0]?.firstFailureAt, '2026-12-01T10:10:05.000Z')
})

test('evaluateMonitorErrorAlerts coalesces backlogs into one digest, honors cooldowns, and resets on recovery', () => {
  let state: Record<string, MonitorAlertRecord> = {}
  const baseFailures = summarizeMonitorFailures([
    monitor({
      id: 'm1',
      name: 'Nike',
      lastError: '代理连接超时',
      consecutiveFailures: 12,
      lastFailureAt: '2026-12-01T10:00:00.000Z',
    }),
    monitor({
      id: 'm2',
      name: 'Zara',
      lastError: '请求过于频繁 (429)',
      consecutiveFailures: 5,
      lastFailureAt: '2026-12-01T10:05:00.000Z',
    }),
  ])

  const first = evaluateMonitorErrorAlerts(baseFailures, state, 1_000_000)
  state = first.nextState
  assert.ok(first.digest)
  assert.equal(first.digest.monitorCount, 2)
  assert.equal(first.digest.totalFailures, 17)
  assert.match(first.digest.title, /2 个 Vinted 监控持续异常/)

  // Repeated polling within cooldown with identical failure timestamps does not spam.
  const repeat = evaluateMonitorErrorAlerts(baseFailures, state, 1_000_000 + 60_000)
  state = repeat.nextState
  assert.equal(repeat.digest, null)

  // New failure run before cooldown expires is also suppressed.
  const newRunBeforeCooldown = summarizeMonitorFailures([
    monitor({
      id: 'm1',
      name: 'Nike',
      lastError: '代理连接超时',
      consecutiveFailures: 13,
      lastFailureAt: '2026-12-01T10:15:00.000Z',
    }),
  ])
  const beforeCooldown = evaluateMonitorErrorAlerts(
    newRunBeforeCooldown,
    state,
    1_000_000 + 5 * 60_000,
  )
  state = beforeCooldown.nextState
  assert.equal(beforeCooldown.digest, null)
  // Recovered monitor m2 was pruned from alert state.
  assert.equal(state.m2, undefined)

  // Ongoing new failure AFTER cooldown triggers a single consolidated reminder.
  const afterCooldownFailures = summarizeMonitorFailures([
    monitor({
      id: 'm1',
      name: 'Nike',
      lastError: '代理连接超时',
      consecutiveFailures: 14,
      lastFailureAt: '2026-12-01T10:40:00.000Z',
    }),
  ])
  const afterCooldown = evaluateMonitorErrorAlerts(
    afterCooldownFailures,
    state,
    1_000_000 + ERROR_ALERT_COOLDOWN_MS + 1_000,
  )
  state = afterCooldown.nextState
  assert.ok(afterCooldown.digest)
  assert.equal(afterCooldown.digest.monitorCount, 1)
  assert.match(afterCooldown.digest.title, /连续失败 14 次/)

  // User mutes active failure; identical error stays quiet even past cooldown.
  state = muteMonitorFailures(afterCooldownFailures, state, 5_000_000)
  assert.equal(unmutedFailures(afterCooldownFailures, state).length, 0)
  const mutedStill = evaluateMonitorErrorAlerts(
    afterCooldownFailures.map((entry) => ({
      ...entry,
      lastFailureAt: '2026-12-01T12:00:00.000Z',
    })),
    state,
    5_000_000 + ERROR_ALERT_COOLDOWN_MS * 2,
  )
  state = mutedStill.nextState
  assert.equal(mutedStill.digest, null)

  // Materially different error unmutes and notifies immediately.
  const changedError = summarizeMonitorFailures([
    monitor({
      id: 'm1',
      name: 'Nike',
      lastError: '监控代理已停用',
      consecutiveFailures: 15,
      lastFailureAt: '2026-12-01T12:10:00.000Z',
    }),
  ])
  const unmutedByChange = evaluateMonitorErrorAlerts(changedError, state, 9_000_000)
  assert.ok(unmutedByChange.digest)
  assert.equal(unmutedByChange.digest.detail, '监控代理已停用')
})
