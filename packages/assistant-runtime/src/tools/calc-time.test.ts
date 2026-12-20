import { describe, expect, it } from 'vitest'
import {
  evaluateMathExpression,
  executeCalculate,
  executeGetCurrentTime,
} from './calc-time.js'

describe('calculate and current time tools', () => {
  it('evaluates arithmetic, percentages, variables, and e-commerce margin helpers safely', () => {
    expect(evaluateMathExpression('2 + 3 * 4')).toBe(14)
    expect(evaluateMathExpression('(2 + 3) * 4')).toBe(20)
    expect(evaluateMathExpression('2 ^ 3 ^ 2')).toBe(512)
    expect(evaluateMathExpression('100 * 15%')).toBe(15)
    expect(
      evaluateMathExpression('round(margin(39.99, 14.5 + 39.99 * 15%) * 100, 2)'),
    ).toBe(48.74)
    expect(evaluateMathExpression('roi(profit, cost)', { profit: 12.5, cost: 25 })).toBe(
      0.5,
    )
    expect(() => evaluateMathExpression('10 / 0')).toThrow(/除数不能为 0/)
    expect(() => evaluateMathExpression('process.exit(1)')).toThrow()
  })

  it('supports batch profit calculations', () => {
    const out = executeCalculate({
      variables: { fx: 7.2 },
      precision: 2,
      expressions: [
        { label: 'SKU-A 采购美元', expression: '36 / fx' },
        {
          label: 'SKU-A 毛利率%',
          expression: 'margin(29.99, 36 / fx + 5.2 + 29.99 * 15%) * 100',
        },
      ],
    })
    expect(out.results).toHaveLength(2)
    expect(out.results[0]?.formatted).toBe('5')
    expect(Number(out.results[1]?.formatted)).toBeCloseTo(50.99, 1)
  })

  it('formats multi-timezone snapshots deterministically', () => {
    const res = executeGetCurrentTime({
      timestamp: '2026-12-18T00:00:00.000Z',
      timezones: ['Asia/Shanghai', 'America/Los_Angeles', 'Europe/London'],
    })
    expect(res.isoUtc).toBe('2026-12-18T00:00:00.000Z')
    expect(res.zones[0]?.date).toBe('2026-12-18')
    expect(res.zones[0]?.time).toBe('08:00:00')
    expect(res.zones[1]?.date).toBe('2026-12-17')
    expect(res.zones[1]?.time).toBe('16:00:00')
    expect(() => executeGetCurrentTime({ timezones: ['Mars/Olympus'] })).toThrow(
      /无效的 IANA/,
    )
  })
})
