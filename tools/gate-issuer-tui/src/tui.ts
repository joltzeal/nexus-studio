import { closeSync, openSync } from 'node:fs'
import * as tty from 'node:tty'
import {
  checkGateHealth,
  issueLabCodes,
  issuePluginCards,
  listLabSkus,
  listPluginProducts,
  resolveIssuablePlugins,
  revokeLabTarget,
  revokePluginTarget,
  type DiscoveredPluginOption,
  type GateHealthStatus,
  type LabSku,
  type PluginProduct,
} from './client.ts'
import {
  loadGateConfig,
  saveGateProxy,
  type GateKind,
  type GateOperatorConfig,
} from './config.ts'
import {
  BatchWriter,
  copyToSystemClipboard,
  maskCode,
  readBatchRows,
  readLedgerEntries,
  type IssuedRow,
} from './ledger.ts'

const ESC = String.fromCharCode(0x1b)
const ALT_ON = `${ESC}[?1049h${ESC}[?25l`
const ALT_OFF = `${ESC}[?25h${ESC}[?1049l`
const CLEAR = `${ESC}[2J${ESC}[H`
const CURSOR_ON = `${ESC}[?25h`
const CURSOR_OFF = `${ESC}[?25l`

const c = {
  reset: `${ESC}[0m`,
  bold: `${ESC}[1m`,
  dim: `${ESC}[2m`,
  cyan: `${ESC}[36m`,
  green: `${ESC}[32m`,
  yellow: `${ESC}[33m`,
  red: `${ESC}[31m`,
  magenta: `${ESC}[35m`,
  bgSelect: `${ESC}[48;5;237m`,
}

interface SelectItem<T> {
  label: string
  hint?: string
  value: T
}

interface InteractiveTerminal {
  input: tty.ReadStream
  output: tty.WriteStream
  dispose: () => void
}

function openInteractiveTerminal(): InteractiveTerminal {
  if (process.stdin.isTTY && process.stdout.isTTY) {
    return {
      input: process.stdin,
      output: process.stdout,
      dispose: () => {},
    }
  }
  if (process.platform !== 'win32') {
    let readFd: number | null = null
    let writeFd: number | null = null
    try {
      readFd = openSync('/dev/tty', 'r')
      writeFd = openSync('/dev/tty', 'w')
      const input = new tty.ReadStream(readFd)
      const output = new tty.WriteStream(writeFd)
      return {
        input,
        output,
        dispose: () => {
          input.destroy()
          output.destroy()
          try {
            if (readFd !== null) closeSync(readFd)
          } catch {
            // Stream destroy may already close fd
          }
          try {
            if (writeFd !== null) closeSync(writeFd)
          } catch {
            // Stream destroy may already close fd
          }
        },
      }
    } catch {
      if (readFd !== null) {
        try {
          closeSync(readFd)
        } catch {
          // Ignore close error on fallback cleanup
        }
      }
      if (writeFd !== null) {
        try {
          closeSync(writeFd)
        } catch {
          // Ignore close error on fallback cleanup
        }
      }
    }
  }
  throw new Error(
    '当前环境没有交互式终端 (TTY)。请在本地终端直接运行 `pnpm run gate:tui`，或使用 `pnpm run gate:tui -- --check` 执行非交互自检。',
  )
}

const REPAINT_TOKEN = '__REPAINT__'

class KeyReader {
  private queue: string[] = []
  private waiter: ((key: string) => void) | null = null
  private onDataBound: (chunk: string) => void
  private term: InteractiveTerminal
  private active = false

  constructor(term: InteractiveTerminal) {
    this.term = term
    this.onDataBound = (chunk: string) => {
      const tokens = tokenizeInput(chunk)
      for (const token of tokens) {
        if (token === '\u0003') {
          this.stop()
          process.exit(0)
        }
        if (this.waiter) {
          const resolve = this.waiter
          this.waiter = null
          resolve(token)
        } else {
          this.queue.push(token)
        }
      }
    }
  }

  write(text: string): void {
    if (!this.active) return
    this.term.output.write(text)
  }

  requestRepaint(): void {
    if (!this.active) return
    if (this.waiter) {
      const resolve = this.waiter
      this.waiter = null
      resolve(REPAINT_TOKEN)
    }
  }

  start(): void {
    if (this.active) return
    this.active = true
    this.term.output.write(ALT_ON)
    if (this.term.input.isTTY) {
      this.term.input.setRawMode(true)
    }
    this.term.input.setEncoding('utf8')
    this.term.input.resume()
    this.term.input.on('data', this.onDataBound)
  }

  stop(): void {
    if (!this.active) return
    this.active = false
    this.term.input.off('data', this.onDataBound)
    if (this.term.input.isTTY) {
      try {
        this.term.input.setRawMode(false)
      } catch {
        // Ignore raw mode reset on closed fd
      }
    }
    this.term.input.pause()
    try {
      this.term.output.write(ALT_OFF)
    } catch {
      // Ignore write error on closed fd
    }
    this.term.dispose()
  }

  nextKey(): Promise<string> {
    const queued = this.queue.shift()
    if (queued !== undefined) return Promise.resolve(queued)
    return new Promise((resolve) => {
      this.waiter = resolve
    })
  }
}

function tokenizeInput(chunk: string): string[] {
  const out: string[] = []
  let i = 0
  while (i < chunk.length) {
    if (chunk[i] === ESC) {
      if (chunk.slice(i, i + 3) === `${ESC}[A`) {
        out.push('UP')
        i += 3
        continue
      }
      if (chunk.slice(i, i + 3) === `${ESC}[B`) {
        out.push('DOWN')
        i += 3
        continue
      }
      if (chunk.slice(i, i + 3) === `${ESC}[C`) {
        out.push('RIGHT')
        i += 3
        continue
      }
      if (chunk.slice(i, i + 3) === `${ESC}[D`) {
        out.push('LEFT')
        i += 3
        continue
      }
      if (chunk.length === 1) {
        out.push('ESC')
        i += 1
        continue
      }
      // Skip unknown CSI sequence
      let end = i + 1
      while (end < chunk.length && !/[A-Za-z~]/.test(chunk[end])) end += 1
      i = Math.min(chunk.length, end + 1)
      continue
    }
    const ch = chunk[i]
    if (ch === '\r' || ch === '\n') {
      out.push('ENTER')
      i += 1
      continue
    }
    if (ch === '\u007f' || ch === '\b') {
      out.push('BACKSPACE')
      i += 1
      continue
    }
    const cp = chunk.codePointAt(i)!
    const charStr = String.fromCodePoint(cp)
    out.push(charStr)
    i += charStr.length
  }
  return out
}

interface DashboardState {
  labConfig: GateOperatorConfig
  pluginConfig: GateOperatorConfig
  labHealth: GateHealthStatus | { error: string } | null
  pluginHealth: GateHealthStatus | { error: string } | null
  flash: { kind: 'ok' | 'err' | 'info'; text: string } | null
}

function renderHeader(state: DashboardState, subtitle: string): string {
  const formatHealth = (
    cfg: GateOperatorConfig,
    h: GateHealthStatus | { error: string } | null,
  ) => {
    const proxyTag = cfg.proxy ? ` ${c.dim}[代理: ${cfg.proxy}]${c.reset}` : ''
    const keyTag = cfg.hasAdminToken
      ? `${c.green}密钥就绪${c.reset}`
      : `${c.red}缺 ADMIN_TOKEN${c.reset}`
    if (!h) return `${c.dim}待检测${c.reset} · ${keyTag}${proxyTag}`
    if ('error' in h) return `${c.red}离线 (${h.error})${c.reset} · ${keyTag}${proxyTag}`
    return `${c.green}在线 ${h.durationMs}ms${c.reset} · ${keyTag}${proxyTag}`
  }

  const lines = [
    `${c.bold}${c.cyan}╭──────────────────────────────────────────────────────────────────────────╮${c.reset}`,
    `${c.bold}${c.cyan}│${c.reset}  ${c.bold}Raccoon 门禁验证码签发台 (Local Operator TUI)${c.reset}   Account: bravesfly@hotmail.com`,
    `${c.bold}${c.cyan}╰──────────────────────────────────────────────────────────────────────────╯${c.reset}`,
    `  ${c.magenta}◆ 实验室门禁${c.reset} ${c.dim}${state.labConfig.origin}${c.reset}`,
    `    状态: ${formatHealth(state.labConfig, state.labHealth)}`,
    `  ${c.cyan}◆ 插件门禁  ${c.reset} ${c.dim}${state.pluginConfig.origin}${c.reset}`,
    `    状态: ${formatHealth(state.pluginConfig, state.pluginHealth)}`,
    `${c.dim}────────────────────────────────────────────────────────────────────────────${c.reset}`,
    `  ${c.bold}${subtitle}${c.reset}`,
    '',
  ]
  if (state.flash) {
    const color =
      state.flash.kind === 'ok' ? c.green : state.flash.kind === 'err' ? c.red : c.yellow
    lines.push(`  ${color}● ${state.flash.text}${c.reset}`, '')
  }
  return CLEAR + lines.join('\n')
}

async function promptSelect<T>(
  keys: KeyReader,
  state: DashboardState,
  subtitle: string,
  items: SelectItem<T>[],
  footer = '↑/↓ 选择 · 数字键快选 · Enter 确认 · Esc/q 返回',
): Promise<T | null> {
  let index = 0
  const maxVisible = 14

  while (true) {
    const start = Math.max(
      0,
      Math.min(
        index - Math.floor(maxVisible / 2),
        Math.max(0, items.length - maxVisible),
      ),
    )
    const slice = items.slice(start, start + maxVisible)

    const body = slice.map((item, offset) => {
      const actual = start + offset
      const active = actual === index
      const num = actual < 9 ? `${actual + 1}.` : '  '
      const prefix = active ? `${c.cyan}❯${c.reset}` : ' '
      const rowText = active
        ? `${c.bgSelect}${c.bold} ${num} ${item.label} ${c.reset}`
        : ` ${c.dim}${num}${c.reset} ${item.label}`
      const hint = item.hint ? `  ${c.dim}${item.hint}${c.reset}` : ''
      return `  ${prefix}${rowText}${hint}`
    })

    if (items.length > maxVisible) {
      body.push(
        `    ${c.dim}(共 ${items.length} 项，当前显示 ${start + 1}–${start + slice.length})${c.reset}`,
      )
    }

    keys.write(
      `${renderHeader(state, subtitle)}${body.join('\n')}\n\n  ${c.dim}${footer}${c.reset}\n`,
    )

    const key = await keys.nextKey()
    if (key === REPAINT_TOKEN) continue
    state.flash = null
    if (key === 'UP' || key === 'k') {
      index = (index - 1 + items.length) % items.length
    } else if (key === 'DOWN' || key === 'j') {
      index = (index + 1) % items.length
    } else if (key === 'ENTER') {
      return items[index].value
    } else if (key === 'ESC' || key === 'q') {
      return null
    } else if (/^[1-9]$/.test(key)) {
      const target = Number(key) - 1
      if (target < items.length) return items[target].value
    }
  }
}

async function promptInput(
  keys: KeyReader,
  state: DashboardState,
  subtitle: string,
  options: {
    label: string
    defaultValue?: string
    placeholder?: string
    validate?: (raw: string) => string | null
  },
): Promise<string | null> {
  let value = options.defaultValue ?? ''
  let error: string | null = null

  keys.write(CURSOR_ON)
  try {
    while (true) {
      const shown =
        value.length > 0
          ? `${c.bold}${value}${c.reset}`
          : `${c.dim}${options.placeholder ?? ''}${c.reset}`
      const lines = [
        renderHeader(state, subtitle),
        `  ${options.label}`,
        `  ${c.cyan}❯${c.reset} ${shown}`,
      ]
      if (error) {
        lines.push(`  ${c.red}⚠ ${error}${c.reset}`)
      }
      lines.push('', `  ${c.dim}输入内容 · Enter 确认 · Esc 取消返回${c.reset}`)
      keys.write(lines.join('\n'))

      const key = await keys.nextKey()
      if (key === REPAINT_TOKEN) continue
      if (key === 'ESC') {
        return null
      }
      if (key === 'ENTER') {
        const problem = options.validate ? options.validate(value) : null
        if (problem) {
          error = problem
          continue
        }
        return value.trim()
      }
      if (key === 'BACKSPACE') {
        const cps = Array.from(value)
        cps.pop()
        value = cps.join('')
        error = null
        continue
      }
      if (key.length >= 1 && !['UP', 'DOWN', 'LEFT', 'RIGHT'].includes(key)) {
        const code = key.codePointAt(0) ?? 0
        if (code >= 32) {
          value += key
          error = null
        }
      }
    }
  } finally {
    keys.write(CURSOR_OFF)
  }
}

async function showIssuedBatchScreen(
  keys: KeyReader,
  state: DashboardState,
  info: {
    gate: GateKind
    skuSummary: string
    note: string | null
    filePath: string
    rows: IssuedRow[]
    warning?: string | null
  },
): Promise<void> {
  let selected = 0
  let reveal = false
  let copyNotice: string | null = null
  const maxVisible = 12

  while (true) {
    const start = Math.max(
      0,
      Math.min(
        selected - Math.floor(maxVisible / 2),
        Math.max(0, info.rows.length - maxVisible),
      ),
    )
    const slice = info.rows.slice(start, start + maxVisible)

    const listLines = slice.map((row, offset) => {
      const idx = start + offset
      const active = idx === selected
      const shownCode = reveal ? row.code : maskCode(row.code)
      const cursor = active ? `${c.cyan}❯${c.reset}` : ' '
      const style = active ? `${c.bgSelect}${c.bold}` : ''
      const end = active ? c.reset : ''
      return `  ${cursor} ${style}[${String(idx + 1).padStart(2, '0')}] ${row.sku.padEnd(22)} ${shownCode}${end}`
    })

    const out = [
      renderHeader(
        state,
        `签发结果 — ${info.gate === 'laboratory' ? '实验室门禁 (RLAB-)' : '插件门禁 (RAC-)'}`,
      ),
      `  套餐汇总: ${c.bold}${info.skuSummary}${c.reset}  (共 ${c.green}${info.rows.length}${c.reset} 张)`,
      `  本地文件: ${c.cyan}${info.filePath}${c.reset} ${c.dim}(0600 权限已落盘)${c.reset}`,
    ]
    if (info.note) {
      out.push(`  备注信息: ${info.note}`)
    }
    if (info.warning) {
      out.push(`  ${c.yellow}⚠ ${info.warning}${c.reset}`)
    }
    if (copyNotice) {
      out.push(`  ${c.green}✓ ${copyNotice}${c.reset}`)
    }
    out.push('', ...listLines, '')
    out.push(
      `  ${c.dim}Space ${reveal ? '隐藏明文' : '显示明文'} · c 复制当前码 · a 复制整批全部码 · ↑/↓ 选择 · Esc/q 返回主菜单${c.reset}\n`,
    )
    keys.write(out.join('\n'))

    const key = await keys.nextKey()
    if (key === REPAINT_TOKEN) continue
    copyNotice = null
    if (key === 'UP' || key === 'k') {
      selected = (selected - 1 + info.rows.length) % info.rows.length
    } else if (key === 'DOWN' || key === 'j') {
      selected = (selected + 1) % info.rows.length
    } else if (key === ' ') {
      reveal = !reveal
    } else if (key === 'c') {
      const row = info.rows[selected]
      if (row && copyToSystemClipboard(row.code)) {
        copyNotice = `已复制第 ${selected + 1} 张验证码 (${maskCode(row.code)}) 到剪贴板`
      } else {
        copyNotice = '剪贴板命令不可用，请直接从上方本地 0600 文件读取'
      }
    } else if (key === 'a') {
      const distinctSkus = new Set(info.rows.map((r) => r.sku)).size
      const text =
        distinctSkus > 1
          ? info.rows.map((r) => `${r.sku}\t${r.code}`).join('\n')
          : info.rows.map((r) => r.code).join('\n')
      if (copyToSystemClipboard(text)) {
        copyNotice = `已复制整批全部 ${info.rows.length} 张验证码到剪贴板`
      } else {
        copyNotice = '剪贴板命令不可用，请直接从上方本地 0600 文件读取'
      }
    } else if (key === 'ESC' || key === 'q' || key === 'ENTER') {
      return
    }
  }
}

async function refreshHealthAll(state: DashboardState, keys?: KeyReader): Promise<void> {
  const [lab, plugin] = await Promise.all([
    checkGateHealth(state.labConfig).catch((err: unknown) => ({
      error: err instanceof Error ? err.message : String(err),
    })),
    checkGateHealth(state.pluginConfig).catch((err: unknown) => ({
      error: err instanceof Error ? err.message : String(err),
    })),
  ])
  state.labHealth = lab
  state.pluginHealth = plugin
  keys?.requestRepaint()
}

async function flowIssueLab(keys: KeyReader, state: DashboardState): Promise<void> {
  keys.write(renderHeader(state, '正在同步实验室门禁套餐规格…'))
  let skus: LabSku[] = [
    {
      sku: 'lab-trial-7d',
      label: '实验室 7 天体验码',
      durationDays: 7,
      durationMonths: null,
      priceCny: 500,
    },
    {
      sku: 'lab-month',
      label: '实验室月卡 (1 个月)',
      durationDays: null,
      durationMonths: 1,
      priceCny: 2900,
    },
    {
      sku: 'lab-quarter',
      label: '实验室季卡 (3 个月)',
      durationDays: null,
      durationMonths: 3,
      priceCny: 6900,
    },
    {
      sku: 'lab-year',
      label: '实验室年卡 (12 个月)',
      durationDays: null,
      durationMonths: 12,
      priceCny: 19900,
    },
  ]
  try {
    const remote = await listLabSkus(state.labConfig)
    if (remote.length > 0) skus = remote
  } catch {
    // Keep fallback preset list if offline until actual submit
  }

  const choice = await promptSelect<{ kind: 'preset'; sku: string } | { kind: 'custom' }>(
    keys,
    state,
    '签发实验室验证码 (RLAB-) — 选择有效期规格',
    [
      ...skus.map((s) => ({
        label: `${s.label} (${s.sku})`,
        hint: s.durationDays ? `${s.durationDays} 天` : `${s.durationMonths} 个月`,
        value: { kind: 'preset' as const, sku: s.sku },
      })),
      {
        label: '自定义有效天数 (1–3650 天)',
        hint: '灵活签发测试码或指定天数通行码',
        value: { kind: 'custom' as const },
      },
    ],
  )
  if (!choice) return

  let customDays: number | undefined
  if (choice.kind === 'custom') {
    const rawDays = await promptInput(keys, state, '签发实验室验证码 — 自定义天数', {
      label: '请输入有效天数 (1–3650):',
      defaultValue: '14',
      validate: (v) => {
        const n = Number(v.trim())
        return Number.isInteger(n) && n >= 1 && n <= 3650
          ? null
          : '请输入 1 到 3650 之间的整数天数'
      },
    })
    if (!rawDays) return
    customDays = Number(rawDays)
  }

  const rawCount = await promptInput(keys, state, '签发实验室验证码 — 签发数量', {
    label: '请输入本次签发张数 (1–100):',
    defaultValue: '1',
    validate: (v) => {
      const n = Number(v.trim())
      return Number.isInteger(n) && n >= 1 && n <= 100
        ? null
        : '请输入 1 到 100 之间的整数张数'
    },
  })
  if (!rawCount) return
  const count = Number(rawCount)

  const note = await promptInput(keys, state, '签发实验室验证码 — 备注信息 (可留空)', {
    label: '客户标识或用途备注 (直接回车跳过):',
    placeholder: '例如: VIP客户 / 内部测试',
    validate: (v) => (v.trim().length > 160 ? '备注最多 160 个字符' : null),
  })
  if (note === null) return

  const summarySku = choice.kind === 'preset' ? choice.sku : `custom-${customDays}d`
  const confirm = await promptSelect<boolean>(keys, state, '确认签发实验室验证码', [
    {
      label: `确认立即签发 ${count} 张 [${summarySku}]`,
      hint: note ? `备注: ${note}` : '无备注',
      value: true,
    },
    { label: '取消返回', value: false },
  ])
  if (!confirm) return

  keys.write(
    `${renderHeader(state, '正在连接 raccoon-lab-license 签发验证码…')}`,
  )
  const writer = await BatchWriter.create({
    gate: 'laboratory',
    skuSummary: summarySku,
    note,
  })
  try {
    const result = await issueLabCodes(state.labConfig, {
      sku: choice.kind === 'preset' ? choice.sku : undefined,
      durationDays: customDays,
      count,
      note: note || undefined,
    })
    await writer.appendCodes(result.sku, result.codes)
    await writer.finalizeLedger()
    await showIssuedBatchScreen(keys, state, {
      gate: 'laboratory',
      skuSummary: result.sku,
      note: note || null,
      filePath: writer.filePath,
      rows: writer.savedRows(),
    })
  } catch (err) {
    state.flash = {
      kind: 'err',
      text: err instanceof Error ? err.message : String(err),
    }
  }
}

function formatTermLabel(durationMonths: number): string {
  if (durationMonths === 1) return '月卡 (1 个月)'
  if (durationMonths === 3) return '季卡 (3 个月)'
  if (durationMonths === 12) return '年卡 (12 个月)'
  return `${durationMonths} 个月套餐`
}

async function flowIssuePlugin(keys: KeyReader, state: DashboardState): Promise<void> {
  keys.write(renderHeader(state, '正在同步线上与本地付费插件清单…'))
  const remoteProducts = await listPluginProducts(state.pluginConfig).catch(
    (): PluginProduct[] | null => null,
  )
  const plugins = await resolveIssuablePlugins(remoteProducts)
  const readyPlugins = plugins.filter((p) => p.remoteReady)
  const pendingPlugins = plugins.filter((p) => !p.remoteReady)

  const pluginChoice = await promptSelect<DiscoveredPluginOption | 'all-year'>(
    keys,
    state,
    '签发插件激活码 (RAC-) — 选择目标插件或全套年卡',
    [
      {
        label: `★ 全套 ${readyPlugins.length} 个在线付费插件年卡通发 (all-year)`,
        hint:
          pendingPlugins.length > 0
            ? `为线上已就绪的 ${readyPlugins.length} 个插件各签发年卡（另有 ${pendingPlugins.length} 个新插件待推送远端 D1）`
            : '一次性为每个付费第一方插件各签发 N 张年卡',
        value: 'all-year',
      },
      ...plugins.map((plugin) => ({
        label: `${plugin.label} (${plugin.pluginId})`,
        hint: plugin.remoteReady
          ? plugin.skus.map((s) => s.sku).join(' / ')
          : '⚠ 本地已新增，待执行远端 D1 迁移同步',
        value: plugin,
      })),
    ],
  )
  if (!pluginChoice) return

  let targetSkus: string[]
  let skuSummary: string

  if (pluginChoice === 'all-year') {
    if (readyPlugins.length === 0) {
      state.flash = {
        kind: 'err',
        text: '远端 D1 尚无可用付费插件套餐，请先执行 D1 迁移同步',
      }
      return
    }
    targetSkus = readyPlugins.map((plugin) => {
      const yearSku =
        plugin.skus.find((s) => s.durationMonths === 12) ??
        plugin.skus[plugin.skus.length - 1]
      return yearSku ? yearSku.sku : `${plugin.slug}-year`
    })
    skuSummary = 'all-year'
  } else {
    if (!pluginChoice.remoteReady) {
      state.flash = {
        kind: 'err',
        text: `${pluginChoice.pluginId} 尚未同步至远端 D1，请先运行 wrangler -c apps/license-worker/wrangler.jsonc d1 migrations apply DB --remote`,
      }
      return
    }
    const pickedSku = await promptSelect<string>(
      keys,
      state,
      `选择套餐周期 — ${pluginChoice.label} (${pluginChoice.pluginId})`,
      pluginChoice.skus.map((s) => ({
        label: formatTermLabel(s.durationMonths),
        hint: s.sku,
        value: s.sku,
      })),
    )
    if (!pickedSku) return
    skuSummary = pickedSku
    targetSkus = [pickedSku]
  }

  const rawCount = await promptInput(
    keys,
    state,
    `签发插件激活码 (${skuSummary}) — 数量`,
    {
      label:
        pluginChoice === 'all-year'
          ? '每个插件签发几套年卡 (1–100):'
          : '请输入签发张数 (1–100):',
      defaultValue: '1',
      validate: (v) => {
        const n = Number(v.trim())
        return Number.isInteger(n) && n >= 1 && n <= 100
          ? null
          : '请输入 1 到 100 之间的整数'
      },
    },
  )
  if (!rawCount) return
  const count = Number(rawCount)

  const note = await promptInput(
    keys,
    state,
    `签发插件激活码 (${skuSummary}) — 备注 (可留空)`,
    {
      label: '订单号或客户备注 (直接回车跳过):',
      placeholder: '可选备注',
      validate: (v) => (v.trim().length > 160 ? '备注最多 160 个字符' : null),
    },
  )
  if (note === null) return

  const totalCards = count * targetSkus.length
  const confirm = await promptSelect<boolean>(keys, state, '确认签发插件激活码', [
    {
      label: `确认签发 [${skuSummary}] 共 ${totalCards} 张激活码`,
      hint: note ? `备注: ${note}` : '无备注',
      value: true,
    },
    { label: '取消返回', value: false },
  ])
  if (!confirm) return

  const writer = await BatchWriter.create({
    gate: 'plugin',
    skuSummary,
    note,
  })
  let warning: string | null = null

  try {
    for (const sku of targetSkus) {
      keys.write(
        `${renderHeader(state, `正在签发 ${sku} (${writer.savedRows().length}/${totalCards})…`)}`,
      )
      const codes = await issuePluginCards(state.pluginConfig, { sku, count })
      await writer.appendCodes(sku, codes)
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (writer.savedRows().length === 0) {
      state.flash = { kind: 'err', text: msg }
      return
    }
    warning = `部分套餐中断 (${msg})；前序已签发的 ${writer.savedRows().length} 张卡密已安全保存`
  }

  await writer.finalizeLedger()
  await showIssuedBatchScreen(keys, state, {
    gate: 'plugin',
    skuSummary,
    note: note || null,
    filePath: writer.filePath,
    rows: writer.savedRows(),
    warning,
  })
}

async function flowRevoke(keys: KeyReader, state: DashboardState): Promise<void> {
  const gate = await promptSelect<GateKind>(
    keys,
    state,
    '吊销 / 作废验证码或已激活租约',
    [
      {
        label: '实验室门禁 (输入 RLAB-... 验证码 或 passId UUID)',
        value: 'laboratory',
      },
      {
        label: '插件门禁 (输入 RAC-... 激活码 或 licenseId UUID)',
        value: 'plugin',
      },
    ],
  )
  if (!gate) return

  const rawTarget = await promptInput(
    keys,
    state,
    `吊销目标 — ${gate === 'laboratory' ? '实验室门禁' : '插件门禁'}`,
    {
      label:
        gate === 'laboratory'
          ? '请输入 RLAB-... 验证码原文，或已激活的 passId:'
          : '请输入 RAC-... 激活码原文，或已激活的 licenseId:',
      validate: (v) => (v.trim().length < 8 ? '请输入有效的验证码或租约 ID' : null),
    },
  )
  if (!rawTarget) return

  const ok = await promptSelect<boolean>(keys, state, '危险操作二次确认', [
    {
      label: `确认立即吊销: ${rawTarget}`,
      hint: '吊销后不可恢复，已绑定设备将在下次刷新时失效',
      value: true,
    },
    { label: '取消', value: false },
  ])
  if (!ok) return

  try {
    if (gate === 'laboratory') {
      const isCode = /^RLAB-/i.test(rawTarget)
      const res = await revokeLabTarget(
        state.labConfig,
        isCode ? { code: rawTarget } : { passId: rawTarget },
      )
      state.flash = {
        kind: 'ok',
        text: res.passRevoked
          ? '已成功吊销实验室验证码及其关联活跃设备租约'
          : '已成功作废未兑换的实验室验证码',
      }
    } else {
      const isCard = /^RAC-/i.test(rawTarget)
      const res = await revokePluginTarget(
        state.pluginConfig,
        isCard ? { card: rawTarget } : { licenseId: rawTarget },
      )
      state.flash = {
        kind: 'ok',
        text: res.licenseRevoked
          ? '已成功吊销插件激活码及对应活跃许可证'
          : '已成功作废未兑换的插件激活码',
      }
    }
  } catch (err) {
    state.flash = {
      kind: 'err',
      text: err instanceof Error ? err.message : String(err),
    }
  }
}

async function flowHistory(keys: KeyReader, state: DashboardState): Promise<void> {
  const entries = await readLedgerEntries(30)
  if (entries.length === 0) {
    state.flash = { kind: 'info', text: '本机暂无通过 TUI 签发的验证码台账记录' }
    return
  }
  const picked = await promptSelect(
    keys,
    state,
    '本机历史签发台账 (最近 30 批)',
    entries.map((entry) => ({
      label: `[${entry.gate === 'laboratory' ? '实验室' : '插件'}] ${entry.skuSummary} × ${entry.count}`,
      hint: `${new Date(entry.issuedAt).toLocaleString()}${entry.note ? ` · ${entry.note}` : ''}`,
      value: entry,
    })),
  )
  if (!picked) return

  try {
    const rows = await readBatchRows(picked.filePath)
    await showIssuedBatchScreen(keys, state, {
      gate: picked.gate,
      skuSummary: picked.skuSummary,
      note: picked.note,
      filePath: picked.filePath,
      rows,
    })
  } catch (err) {
    state.flash = {
      kind: 'err',
      text: `无法读取批次文件 ${picked.filePath}: ${err instanceof Error ? err.message : String(err)}`,
    }
  }
}

async function flowConfigureProxy(keys: KeyReader, state: DashboardState): Promise<void> {
  const target = await promptSelect<'both' | GateKind>(
    keys,
    state,
    '配置本地管理请求代理 (留空则清除并跟随系统环境)',
    [
      { label: '同时应用到两套门禁', value: 'both' },
      { label: '仅实验室门禁', value: 'laboratory' },
      { label: '仅插件门禁', value: 'plugin' },
    ],
  )
  if (!target) return

  const rawProxy = await promptInput(keys, state, '设置代理地址', {
    label: '代理 URL (如 socks5h://127.0.0.1:7890 或 http://127.0.0.1:7890，留空清除):',
    defaultValue: state.labConfig.proxy ?? '',
  })
  if (rawProxy === null) return

  try {
    const gates: GateKind[] = target === 'both' ? ['laboratory', 'plugin'] : [target]
    for (const g of gates) {
      await saveGateProxy(g, rawProxy || null)
    }
    state.labConfig = await loadGateConfig('laboratory')
    state.pluginConfig = await loadGateConfig('plugin')
    await refreshHealthAll(state)
    state.flash = {
      kind: 'ok',
      text: rawProxy
        ? `已保存代理配置: ${rawProxy}`
        : '已清除显式代理配置，恢复默认网络环境',
    }
  } catch (err) {
    state.flash = {
      kind: 'err',
      text: err instanceof Error ? err.message : String(err),
    }
  }
}

export async function runInteractiveTui(): Promise<void> {
  const term = openInteractiveTerminal()

  const state: DashboardState = {
    labConfig: await loadGateConfig('laboratory'),
    pluginConfig: await loadGateConfig('plugin'),
    labHealth: null,
    pluginHealth: null,
    flash: null,
  }
  const initialPlugins = await resolveIssuablePlugins(null)

  const keys = new KeyReader(term)
  keys.start()
  const onExit = () => keys.stop()
  process.on('exit', onExit)

  try {
    void refreshHealthAll(state, keys)
    while (true) {
      const action = await promptSelect<
        'issue_lab' | 'issue_plugin' | 'history' | 'revoke' | 'check' | 'proxy' | 'quit'
      >(
        keys,
        state,
        '主菜单 — 请选择操作',
        [
          {
            label: '签发「实验室门禁」验证码 (RLAB-...)',
            hint: '7天体验 / 月卡 / 季卡 / 年卡 / 自定义任意天数',
            value: 'issue_lab',
          },
          {
            label: '签发「插件门禁」激活码 (RAC-...)',
            hint: `${initialPlugins.length} 个付费插件单发 或 all-year 全套年卡（自动同步线上/本地清单）`,
            value: 'issue_plugin',
          },
          {
            label: '查看本机历史发卡台账与一键复制',
            hint: '~/.config/raccoon/issued-cards/',
            value: 'history',
          },
          {
            label: '吊销 / 作废验证码或设备租约',
            hint: '支持未兑换码作废与已激活租约远程吊销',
            value: 'revoke',
          },
          {
            label: '刷新两套线上 Worker 连通性自检',
            hint: '实时检测 /health 延迟与密钥就绪状态',
            value: 'check',
          },
          {
            label: '配置本地请求代理 (HTTP / SOCKS5)',
            hint: '可选覆盖 curl 默认代理',
            value: 'proxy',
          },
          {
            label: '退出程序',
            value: 'quit',
          },
        ],
        '↑/↓ 选择 · 数字键 1–7 快选 · Enter 确认 · q 退出',
      )

      if (!action || action === 'quit') break
      if (action === 'issue_lab') await flowIssueLab(keys, state)
      else if (action === 'issue_plugin') await flowIssuePlugin(keys, state)
      else if (action === 'history') await flowHistory(keys, state)
      else if (action === 'revoke') await flowRevoke(keys, state)
      else if (action === 'proxy') await flowConfigureProxy(keys, state)
      else if (action === 'check') {
        keys.write(renderHeader(state, '正在检测两套线上 Worker 健康状态…'))
        await refreshHealthAll(state, keys)
        state.flash = { kind: 'ok', text: '已完成线上双门禁连通性检测' }
      }
    }
  } finally {
    process.off('exit', onExit)
    keys.stop()
  }
}
