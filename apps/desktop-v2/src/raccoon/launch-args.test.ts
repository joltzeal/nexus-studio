import assert from 'node:assert/strict'
import test from 'node:test'
import {
  allowlistProblem,
  launchArgsProblem,
  riskyLaunchArgs,
  type LaunchArgRisk,
} from './launch-args.ts'

test('accepts whitespace-separated double-dash switches and quoted values', () => {
  assert.equal(
    launchArgsProblem(
      '--disable-background-timer-throttling\n--force-device-scale-factor=1.25 --flag="value with spaces"',
    ),
    null,
  )
})

test('refuses positional values, single-dash switches, unclosed quotes and invalid switch prefixes', () => {
  for (const raw of [
    'https://example.com',
    '--flag="unclosed',
    '/proxy-server=http://127.0.0.1:8080',
    '-single-prefix=yes',
    '-flag',
    '--',
    '---flag',
  ]) {
    assert.notEqual(launchArgsProblem(raw), null, raw)
  }
})

test('refuses every switch that owns identity, networking, security or automation', () => {
  for (const raw of [
    '--user-data-dir=/tmp/other',
    '-user-data-dir=/tmp/other',
    '--fingerprint-profile=/tmp/fp.json',
    '--proxy-server=http://127.0.0.1:8080',
    '-proxy-server=http://127.0.0.1:8080',
    '--no-proxy-server',
    '--proxy-resolver=other',
    '--fingerprint-other',
    '--remote-debugging-port=9222',
    '--remote-debugging-pipe',
    '--remote-debugging-socket-name=raccoon',
    '--load-extension=/tmp/ext',
    '--shardx-profile-icon=/tmp/icon.png',
    '--shardx-camera',
    '--window-size=1280,800',
    '--renderer-cmd-prefix=/tmp/cmd',
    '--gpu-launcher=/tmp/cmd',
    '--utility-cmd-prefix=/tmp/cmd',
    '--ppapi-plugin-launcher=/tmp/cmd',
    '--browser-subprocess-path=/tmp/cmd',
    '--nacl-loader-cmd-prefix=/tmp/cmd',
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--disable-gpu-sandbox',
    '--no-zygote',
    '--host-resolver-rules=MAP * 127.0.0.1',
    '--host-rules=MAP * 127.0.0.1',
    '--ignore-certificate-errors',
    '--ignore-certificate-errors-spki-list=abc',
    '--allow-running-insecure-content',
    '--disable-web-security',
    '--disk-cache-dir=/tmp/cache',
    '--media-cache-dir=/tmp/media',
    '--log-net-log=/tmp/net.json',
    '--net-log-capture-mode=Everything',
    '--sslkeylogfile=/tmp/keys',
    '--ssl-key-log-file=/tmp/keys',
  ]) {
    assert.notEqual(launchArgsProblem(raw), null, raw)
  }
})

test('riskyLaunchArgs helper still classifies dangerous switches', () => {
  const risky = riskyLaunchArgs(
    '--no-sandbox --disable-web-security --load-extension=/tmp/ext --force-device-scale-factor=1.25',
  )
  const expected: Array<[string, LaunchArgRisk]> = [
    ['--no-sandbox', 'unsafe'],
    ['--disable-web-security', 'unsafe'],
    ['--load-extension', 'extension'],
  ]
  assert.deepEqual(
    risky.map((row) => [row.flag, row.risk]),
    expected,
  )
})

test('validates the field limits', () => {
  assert.notEqual(launchArgsProblem(`--${'x'.repeat(8 * 1024)}`), null)
  const many = Array.from({ length: 65 }, (_, index) => `--flag-${index}`).join('\n')
  assert.notEqual(launchArgsProblem(many), null)
})

test('local allowlist supports switches, exact values and prefixes', () => {
  const policy = [
    '--disable-background-timer-throttling',
    '--force-device-scale-factor=1.25',
    '--disable-features=*',
  ].join('\n')
  assert.equal(
    launchArgsProblem(
      '--disable-background-timer-throttling --force-device-scale-factor=1.25 --disable-features=Foo,Bar',
      policy,
    ),
    null,
  )
  assert.notEqual(launchArgsProblem('--force-device-scale-factor=2', policy), null)
  assert.notEqual(launchArgsProblem('--new-flag', policy), null)
})

test('local allowlist keeps switch values case-sensitive', () => {
  assert.equal(launchArgsProblem('--flag=Value', '--flag=Value'), null)
  assert.equal(launchArgsProblem('--FLAG=Value', '--flag=Value'), null)
  assert.notEqual(launchArgsProblem('--flag=value', '--flag=Value'), null)
  assert.notEqual(launchArgsProblem('--flag=prefix', '--flag=Prefix*'), null)
  assert.equal(launchArgsProblem('--flag=Prefix', '--flag=Prefix*'), null)
})

test('managed switches stay denied even when the local allowlist names them', () => {
  assert.notEqual(launchArgsProblem('--shardx-camera', '--shardx-camera'), null)
  assert.notEqual(launchArgsProblem('--no-sandbox', '--no-sandbox'), null)
  assert.notEqual(
    launchArgsProblem(
      '--proxy-server=http://127.0.0.1:1',
      '--proxy-server=http://127.0.0.1:1',
    ),
    null,
  )
})

test('local allowlist notation is bounded and unambiguous', () => {
  assert.equal(allowlistProblem('--flag\n--flag=value\n--flag=prefix*'), null)
  for (const raw of [
    '-flag',
    '---flag',
    'flag',
    '--',
    '--flag=pre*fix',
    '--flag=**',
    '--flag value',
  ])
    assert.notEqual(allowlistProblem(raw), null, raw)
  const many = Array.from({ length: 65 }, (_, index) => `--flag-${index}`).join('\n')
  assert.notEqual(allowlistProblem(many), null)
})
