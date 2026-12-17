import { describe, expect, it } from 'vitest'
import {
  buildCompactionPrompt,
  estimateConversationTokens,
  generateFallbackSessionTitle,
  selectCompactionSlice,
  truncateToolOutput,
} from './compactor.js'

describe('assistant-runtime compactor', () => {
  it('preserves outputs under byte limit and truncates oversized arrays, strings, and objects safely', () => {
    const small = truncateToolOutput({ ok: true, count: 2 }, 1024)
    expect(small.truncated).toBe(false)
    expect(small.content).toEqual({ ok: true, count: 2 })

    const bigArray = Array.from({ length: 120 }, (_, idx) => ({
      id: `profile-${idx}`,
      name: `Profile Number ${idx} with descriptive payload`,
    }))
    const arrayResult = truncateToolOutput(bigArray, 1024)
    expect(arrayResult.truncated).toBe(true)
    expect(arrayResult.outputBytes).toBeLessThanOrEqual(1024)
    const structured = arrayResult.content as {
      items: unknown[]
      truncated: boolean
      totalCount: number
      returnedCount: number
    }
    expect(structured.truncated).toBe(true)
    expect(structured.totalCount).toBe(120)
    expect(structured.returnedCount).toBeGreaterThan(0)
    expect(structured.returnedCount).toBeLessThan(120)

    const bigText = '中文测试内容'.repeat(400)
    const textResult = truncateToolOutput(bigText, 512)
    expect(textResult.truncated).toBe(true)
    expect(textResult.outputBytes).toBeLessThanOrEqual(512)
    expect(String(textResult.content)).toContain('[truncated from')
  })

  it('selects compaction slices only when token estimate exceeds threshold and keeps recent turns', () => {
    const messages = Array.from({ length: 10 }, (_, idx) => ({
      id: `m-${idx}`,
      role: (idx % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      text: `Message ${idx}: ${'x'.repeat(300)}`,
    }))

    expect(selectCompactionSlice('sys', messages, 100_000, 0.75)).toBeNull()

    const slice = selectCompactionSlice('sys', messages, 1000, 0.5, null, 4)
    expect(slice).not.toBeNull()
    expect(slice?.toSummarize).toHaveLength(6)
    expect(slice?.keptRecent).toHaveLength(4)
    expect(slice?.uptoMessageId).toBe('m-5')

    const prompt = buildCompactionPrompt('Prior context', slice!.toSummarize)
    expect(prompt).toContain('Prior context')
    expect(prompt).toContain('[USER]: Message 0')
    expect(estimateConversationTokens('sys', messages)).toBeGreaterThan(500)
  })

  it('generates clean fallback titles', () => {
    expect(generateFallbackSessionTitle('   ')).toBe('新对话')
    expect(generateFallbackSessionTitle('帮我诊断全部异常代理')).toBe(
      '帮我诊断全部异常代理',
    )
    expect(generateFallbackSessionTitle('a'.repeat(50))).toBe(`${'a'.repeat(36)}…`)
  })
})
