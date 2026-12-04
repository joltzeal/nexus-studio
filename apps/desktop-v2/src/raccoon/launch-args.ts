import {
  parseLaunchArgs,
  riskyLaunchArgs,
  type LaunchArgRisk,
} from '../shared/lib/launchArgs.ts'

const MAX_RAW_BYTES = 8 * 1024
const MAX_ARGS = 64
const MAX_ALLOW_RULES = 64
const MAX_ALLOW_RULE_BYTES = 512

/** Switches owned by the provider or blocked for process/network security.
 *  Letting the operator repeat one would override the Profile's identity,
 *  proxy, automation bus, extension map or security boundary. */
export const MANAGED_LAUNCH_ARGS = new Set([
  '--user-data-dir',
  '--fingerprint',
  '--fingerprint-profile',
  '--license-route',
  '--raccoon-session-id',
  '--proxy-server',
  '--proxy-bypass-list',
  '--no-proxy-server',
  '--proxy-pac-url',
  '--proxy-auto-detect',
  '--remote-debugging-port',
  '--remote-debugging-address',
  '--remote-debugging-pipe',
  '--load-extension',
  '--disable-extensions-except',
  '--shardx-extension-library',
  '--headless',
  '--shardx-automation',
  '--shardx-bus',
  '--shardx-bus-token',
  '--shardx-helper',
  '--shardx-sync-profile',
  '--shardx-sync-group',
  '--shardx-change-ip',
  '--shardx-change-ip-key',
  '--shardx-profile-icon',
  '--shardx-profile-pill-color',
  '--shardx-hide-profile-name',
  '--shardx-camera',
  '--shardx-real-screen',
  '--shardx-android-media',
  '--restore-last-session',
  '--ozone-platform',
  '--use-mock-keychain',
  '--password-store',
  '--lang',
  '--window-size',
  '--start-maximized',
  '--renderer-cmd-prefix',
  '--gpu-launcher',
  '--utility-cmd-prefix',
  '--ppapi-plugin-launcher',
  '--browser-subprocess-path',
  '--nacl-loader-cmd-prefix',
  '--no-sandbox',
  '--disable-setuid-sandbox',
  '--disable-gpu-sandbox',
  '--no-zygote',
  '--host-resolver-rules',
  '--host-rules',
  '--ignore-certificate-errors',
  '--ignore-certificate-errors-spki-list',
  '--allow-running-insecure-content',
  '--disable-web-security',
  '--disk-cache-dir',
  '--media-cache-dir',
  '--log-net-log',
  '--net-log-capture-mode',
  '--sslkeylogfile',
  '--ssl-key-log-file',
])

function switchName(argument: string): string | null {
  if (!argument.startsWith('--')) return null
  return argument.slice(2).split('=', 1)[0].toLowerCase()
}

function isManaged(name: string): boolean {
  return (
    MANAGED_LAUNCH_ARGS.has(name) ||
    name.startsWith('--shardx-') ||
    name.startsWith('--aliasmode-') ||
    name.startsWith('--remote-debugging-') ||
    name.startsWith('--proxy-') ||
    name.startsWith('--fingerprint-')
  )
}

function allowRuleProblem(rule: string): string | null {
  if (!rule) return '启动参数允许清单包含空项'
  const match = /^--([A-Za-z0-9][A-Za-z0-9-]*)(=.*)?$/.exec(rule)
  if (
    rule.length > MAX_ALLOW_RULE_BYTES ||
    /[\u0000-\u001f\u007f]/.test(rule) ||
    !match ||
    (rule.match(/\*/g)?.length ?? 0) > 1 ||
    (rule.includes('*') && !rule.endsWith('*'))
  )
    return `启动参数允许项格式无效：${rule}`
  return null
}

function allowRules(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
}

type AllowValue = { kind: 'exact'; value: string } | { kind: 'prefix'; value: string }

type AllowRule = { switch: string; value: AllowValue | null }

function parseAllowRule(rule: string): AllowRule | null {
  const match = /^--([A-Za-z0-9][A-Za-z0-9-]*)(?:=(.*))?$/.exec(rule)
  if (!match) return null
  const [, name, rawValue] = match
  if ((rule.match(/\*/g)?.length ?? 0) > 1) return null
  if (rule.includes('*') && !rule.endsWith('*')) return null
  if (rawValue === undefined) return { switch: `--${name.toLowerCase()}`, value: null }
  return {
    switch: `--${name.toLowerCase()}`,
    value: rawValue.endsWith('*')
      ? { kind: 'prefix', value: rawValue.slice(0, -1) }
      : { kind: 'exact', value: rawValue },
  }
}

/** Validate the local ShardBrowser allowlist notation. An empty policy keeps
 *  the managed-switch guard but does not narrow other extra switches. */
export function allowlistProblem(raw: string): string | null {
  const rules = allowRules(raw)
  if (rules.length > MAX_ALLOW_RULES) return '启动参数允许清单最多 64 项'
  for (const rule of rules) {
    const problem = allowRuleProblem(rule)
    if (problem) return problem
  }
  return null
}

function allowedByPolicy(
  argument: string,
  name: string,
  rules: readonly AllowRule[],
): boolean {
  const normalizedSwitch = `--${name.toLowerCase()}`
  const equals = argument.indexOf('=')
  const value = equals === -1 ? null : argument.slice(equals + 1)
  return rules.some((rule) => {
    if (rule.switch !== normalizedSwitch) return false
    if (rule.value === null) return true
    if (value === null) return false
    return rule.value.kind === 'exact'
      ? value === rule.value.value
      : value.startsWith(rule.value.value)
  })
}

function hasUnclosedQuote(raw: string): boolean {
  let quote: string | null = null
  for (const character of raw) {
    if (quote) {
      if (character === quote) quote = null
    } else if (character === "'" || character === '"') {
      quote = character
    }
  }
  return quote !== null
}

/** A message for an invalid or protected switch, or null when the whole
 *  field is safe to save. */
export function launchArgsProblem(raw: string, allowlist = ''): string | null {
  if (raw.length > MAX_RAW_BYTES) return '额外启动参数过长'
  const policy = allowlistProblem(allowlist)
  if (policy) return policy
  const rules = allowRules(allowlist)
    .map(parseAllowRule)
    .filter((rule): rule is AllowRule => rule !== null)
  if (hasUnclosedQuote(raw)) return '额外启动参数的引号未闭合'
  const tokens = parseLaunchArgs(raw)
  if (tokens.length > MAX_ARGS) return '额外启动参数最多 64 项'
  for (const [index, argument] of tokens.entries()) {
    const position = index + 1
    const name = switchName(argument)
    if (!name || !/^[a-z0-9]/i.test(name))
      return `第 ${position} 项必须是一个以 -- 开头的启动参数`
    if (argument.length > 2048 || /[\u0000-\u001f\u007f]/.test(argument))
      return `第 ${position} 项的启动参数格式无效`
    const managed = `--${name}`
    if (isManaged(managed)) return `第 ${position} 项不能覆盖受管参数 ${managed}`
    if (rules.length > 0 && !allowedByPolicy(argument, name, rules))
      return `第 ${position} 项不在 ShardBrowser 启动参数允许清单中`
  }
  return null
}

export { riskyLaunchArgs, type LaunchArgRisk }
