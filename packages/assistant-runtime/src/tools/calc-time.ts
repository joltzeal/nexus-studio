/**
 * Deterministic safe math/finance evaluator & multi-timezone time engine.
 * Zero eval() / Function() — pure recursive-descent parser + Intl.DateTimeFormat.
 */

type Token =
  | { kind: 'num'; value: number }
  | { kind: 'ident'; name: string }
  | { kind: 'op'; op: string }
  | { kind: 'lparen' }
  | { kind: 'rparen' }
  | { kind: 'comma' }
  | { kind: 'percent' }

function tokenize(expression: string): Token[] {
  const tokens: Token[] = []
  let i = 0
  const s = expression.trim()
  while (i < s.length) {
    const ch = s[i]!
    if (/\s/.test(ch)) {
      i += 1
      continue
    }
    if ((ch >= '0' && ch <= '9') || (ch === '.' && /[0-9]/.test(s[i + 1] ?? ''))) {
      const start = i
      let hasDot = false
      while (i < s.length) {
        const c = s[i]!
        if (c >= '0' && c <= '9') {
          i += 1
        } else if (c === '.' && !hasDot) {
          hasDot = true
          i += 1
        } else if (c === '_' || c === ',') {
          // Allow numeric thousands separator like 1,200.50 ONLY when followed by 3 digits
          if (c === ',' && !/^\d{3}(?!\d)/.test(s.slice(i + 1))) {
            break
          }
          i += 1
        } else {
          break
        }
      }
      if ((s[i] === 'e' || s[i] === 'E') && /[+-]?\d/.test(s.slice(i + 1))) {
        i += 1
        if (s[i] === '+' || s[i] === '-') i += 1
        while (i < s.length && s[i]! >= '0' && s[i]! <= '9') i += 1
      }
      const raw = s.slice(start, i).replace(/[,_]/g, '')
      const num = Number(raw)
      if (!Number.isFinite(num)) throw new Error(`无效数字：${raw}`)
      tokens.push({ kind: 'num', value: num })
      continue
    }
    if (/[A-Za-z_]/.test(ch)) {
      const start = i
      while (i < s.length && /[A-Za-z0-9_]/.test(s[i]!)) i += 1
      tokens.push({ kind: 'ident', name: s.slice(start, i) })
      continue
    }
    if (ch === '*' && s[i + 1] === '*') {
      tokens.push({ kind: 'op', op: '^' })
      i += 2
      continue
    }
    if (ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '^') {
      tokens.push({ kind: 'op', op: ch })
      i += 1
      continue
    }
    if (ch === '%') {
      tokens.push({ kind: 'percent' })
      i += 1
      continue
    }
    if (ch === '(') {
      tokens.push({ kind: 'lparen' })
      i += 1
      continue
    }
    if (ch === ')') {
      tokens.push({ kind: 'rparen' })
      i += 1
      continue
    }
    if (ch === ',') {
      tokens.push({ kind: 'comma' })
      i += 1
      continue
    }
    throw new Error(`表达式包含不支持的字符：${ch}`)
  }
  return tokens
}

const BUILTIN_CONSTANTS: Record<string, number> = {
  PI: Math.PI,
  E: Math.E,
}

function callMathFunction(name: string, args: number[]): number {
  const fn = name.toLowerCase()
  const requireArgs = (min: number, max?: number) => {
    if (args.length < min || (max !== undefined && args.length > max)) {
      throw new Error(`函数 ${name} 参数数量不正确`)
    }
  }
  switch (fn) {
    case 'abs':
      requireArgs(1, 1)
      return Math.abs(args[0]!)
    case 'floor':
      requireArgs(1, 1)
      return Math.floor(args[0]!)
    case 'ceil':
      requireArgs(1, 1)
      return Math.ceil(args[0]!)
    case 'round': {
      requireArgs(1, 2)
      const digits = args[1] ?? 0
      const factor = 10 ** Math.min(10, Math.max(0, Math.trunc(digits)))
      return Math.round((args[0]! + Number.EPSILON) * factor) / factor
    }
    case 'sqrt':
      requireArgs(1, 1)
      if (args[0]! < 0) throw new Error('sqrt 参数不能为负数')
      return Math.sqrt(args[0]!)
    case 'pow':
      requireArgs(2, 2)
      return args[0]! ** args[1]!
    case 'ln':
      requireArgs(1, 1)
      if (args[0]! <= 0) throw new Error('ln 参数必须大于 0')
      return Math.log(args[0]!)
    case 'log':
    case 'log10':
      requireArgs(1, 1)
      if (args[0]! <= 0) throw new Error('log 参数必须大于 0')
      return Math.log10(args[0]!)
    case 'min':
      requireArgs(1)
      return Math.min(...args)
    case 'max':
      requireArgs(1)
      return Math.max(...args)
    case 'sum':
      requireArgs(1)
      return args.reduce((acc, v) => acc + v, 0)
    case 'avg':
    case 'mean':
      requireArgs(1)
      return args.reduce((acc, v) => acc + v, 0) / args.length
    case 'margin': {
      // margin(price, totalCost) -> gross margin ratio (0..1)
      requireArgs(2, 2)
      if (args[0]! === 0) throw new Error('margin 售价不能为 0')
      return (args[0]! - args[1]!) / args[0]!
    }
    case 'roi': {
      // roi(profit, cost) -> ROI ratio
      requireArgs(2, 2)
      if (args[1]! === 0) throw new Error('roi 成本不能为 0')
      return args[0]! / args[1]!
    }
    case 'markup': {
      // markup(price, cost) -> markup ratio
      requireArgs(2, 2)
      if (args[1]! === 0) throw new Error('markup 成本不能为 0')
      return (args[0]! - args[1]!) / args[1]!
    }
    default:
      throw new Error(`不支持的函数：${name}`)
  }
}

export function evaluateMathExpression(
  expression: string,
  variables?: Record<string, number>,
): number {
  const tokens = tokenize(expression)
  if (tokens.length === 0) {
    throw new Error('表达式不能为空')
  }
  let pos = 0

  const peek = (): Token | undefined => tokens[pos]
  const consume = (): Token => tokens[pos++]!

  const parseExpression = (): number => {
    let left = parseTerm()
    while (peek()?.kind === 'op' && (peek() as { op: string }).op.match(/^[+-]$/)) {
      const op = (consume() as { op: string }).op
      const right = parseTerm()
      left = op === '+' ? left + right : left - right
    }
    return left
  }

  const parseTerm = (): number => {
    let left = parsePower()
    while (true) {
      const next = peek()
      if (next?.kind === 'op' && (next.op === '*' || next.op === '/')) {
        consume()
        const right = parsePower()
        if (next.op === '/') {
          if (right === 0) throw new Error('除数不能为 0')
          left /= right
        } else {
          left *= right
        }
      } else {
        break
      }
    }
    return left
  }

  const parsePower = (): number => {
    const base = parseUnary()
    if (peek()?.kind === 'op' && (peek() as { op: string }).op === '^') {
      consume()
      const exponent = parsePower()
      return base ** exponent
    }
    return base
  }

  const parseUnary = (): number => {
    const next = peek()
    if (next?.kind === 'op' && (next.op === '+' || next.op === '-')) {
      consume()
      const val = parseUnary()
      return next.op === '-' ? -val : val
    }
    return parsePostfix()
  }

  const parsePostfix = (): number => {
    let value = parsePrimary()
    while (peek()?.kind === 'percent') {
      consume()
      value /= 100
    }
    return value
  }

  const parsePrimary = (): number => {
    const tok = peek()
    if (!tok) throw new Error('表达式不完整')

    if (tok.kind === 'num') {
      consume()
      return tok.value
    }

    if (tok.kind === 'lparen') {
      consume()
      const val = parseExpression()
      if (peek()?.kind !== 'rparen') {
        throw new Error('括号不匹配，缺少右括号 ")"')
      }
      consume()
      return val
    }

    if (tok.kind === 'ident') {
      consume()
      if (peek()?.kind === 'lparen') {
        consume()
        const args: number[] = []
        if (peek()?.kind !== 'rparen') {
          args.push(parseExpression())
          while (peek()?.kind === 'comma') {
            consume()
            args.push(parseExpression())
          }
        }
        if (peek()?.kind !== 'rparen') {
          throw new Error(`函数 ${tok.name} 缺少右括号 ")"`)
        }
        consume()
        return callMathFunction(tok.name, args)
      }
      if (variables && Object.prototype.hasOwnProperty.call(variables, tok.name)) {
        const val = variables[tok.name]!
        if (!Number.isFinite(val)) throw new Error(`变量 ${tok.name} 数值无效`)
        return val
      }
      const upper = tok.name.toUpperCase()
      if (Object.prototype.hasOwnProperty.call(BUILTIN_CONSTANTS, upper)) {
        return BUILTIN_CONSTANTS[upper]!
      }
      throw new Error(`未定义的变量：${tok.name}`)
    }

    throw new Error('表达式语法错误')
  }

  const result = parseExpression()
  if (pos !== tokens.length) {
    throw new Error('表达式末尾存在多余符号')
  }
  if (!Number.isFinite(result)) {
    throw new Error('计算结果溢出或非有限数')
  }
  return result
}

export interface CalculateParams {
  expression?: string
  expressions?: Array<{ label?: string; expression: string }>
  variables?: Record<string, number>
  precision?: number
}

export interface CalculateOutput {
  results: Array<{
    label?: string
    expression: string
    value: number
    formatted: string
  }>
}

function formatNumber(value: number, precision?: number): string {
  if (typeof precision === 'number' && Number.isFinite(precision)) {
    const clamped = Math.min(10, Math.max(0, Math.trunc(precision)))
    return Number(value.toFixed(clamped)).toString()
  }
  return Number(value.toPrecision(12)).toString()
}

export function executeCalculate(params: CalculateParams): CalculateOutput {
  const items: Array<{ label?: string; expression: string }> = []
  if (params.expression && params.expression.trim()) {
    items.push({ expression: params.expression.trim() })
  }
  if (Array.isArray(params.expressions)) {
    for (const item of params.expressions.slice(0, 50)) {
      if (item && typeof item.expression === 'string' && item.expression.trim()) {
        items.push({
          ...(item.label ? { label: item.label.trim() } : {}),
          expression: item.expression.trim(),
        })
      }
    }
  }
  if (items.length === 0) {
    throw new Error('请提供要计算的表达式（expression 或 expressions）')
  }

  const results = items.map((item) => {
    const value = evaluateMathExpression(item.expression, params.variables)
    return {
      ...(item.label ? { label: item.label } : {}),
      expression: item.expression,
      value,
      formatted: formatNumber(value, params.precision),
    }
  })

  return { results }
}

export interface GetCurrentTimeParams {
  timezones?: string[]
  timestamp?: string | number
}

export interface TimezoneSnapshot {
  timezone: string
  formatted: string
  date: string
  time: string
  weekday: string
  offset: string
}

export interface GetCurrentTimeOutput {
  epochMs: number
  isoUtc: string
  localTimezone: string
  zones: TimezoneSnapshot[]
}

const DEFAULT_ECOM_TIMEZONES = [
  'Asia/Shanghai',
  'America/Los_Angeles',
  'America/New_York',
  'Europe/London',
  'Asia/Tokyo',
]

function formatZoneSnapshot(date: Date, timezone: string): TimezoneSnapshot {
  const partsFormatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    weekday: 'short',
    hour12: false,
    timeZoneName: 'shortOffset',
  })
  const parts = Object.fromEntries(
    partsFormatter.formatToParts(date).map((p) => [p.type, p.value]),
  )
  const dateStr = `${parts.year}-${parts.month}-${parts.day}`
  const hour = parts.hour === '24' ? '00' : (parts.hour ?? '00')
  const timeStr = `${hour}:${parts.minute ?? '00'}:${parts.second ?? '00'}`
  const offset = parts.timeZoneName ?? ''
  return {
    timezone,
    formatted: `${dateStr} ${timeStr} (${offset})`,
    date: dateStr,
    time: timeStr,
    weekday: parts.weekday ?? '',
    offset,
  }
}

export function executeGetCurrentTime(
  params?: GetCurrentTimeParams,
): GetCurrentTimeOutput {
  const baseDate =
    params?.timestamp !== undefined && params.timestamp !== ''
      ? new Date(params.timestamp)
      : new Date()
  if (Number.isNaN(baseDate.getTime())) {
    throw new Error(`无效的时间戳或日期字符串：${String(params?.timestamp)}`)
  }
  const localTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  const requested =
    params?.timezones && params.timezones.length > 0
      ? params.timezones
      : [localTimezone, ...DEFAULT_ECOM_TIMEZONES]
  const uniqueZones = [...new Set(requested.map((z) => z.trim()).filter(Boolean))].slice(
    0,
    12,
  )

  const zones: TimezoneSnapshot[] = uniqueZones.map((tz) => {
    try {
      return formatZoneSnapshot(baseDate, tz)
    } catch {
      throw new Error(`无效的 IANA 时区标识：${tz}`)
    }
  })

  return {
    epochMs: baseDate.getTime(),
    isoUtc: baseDate.toISOString(),
    localTimezone,
    zones,
  }
}
