import { describe, expect, it, vi } from 'vitest'
import { runBoundedQueue } from './queue'

describe('runBoundedQueue', () => {
  it('keeps at most the requested number in flight and refills a slot as soon as one lands', async () => {
    const items = Array.from({ length: 12 }, (_, index) => index)
    const released: (() => void)[] = []
    const started: number[] = []
    let active = 0
    let maxActive = 0
    let settled = 0

    const run = runBoundedQueue(items, {
      concurrency: 3,
      run: async (item) => {
        started.push(item)
        active += 1
        maxActive = Math.max(maxActive, active)
        await new Promise<void>((resolve) => released.push(resolve))
        active -= 1
        settled += 1
      },
    })

    expect(started).toEqual([0, 1, 2])
    released.shift()?.()
    await vi.waitFor(() => expect(started).toEqual([0, 1, 2, 3]))
    expect(settled).toBe(1)
    while (settled < 12) {
      await new Promise((resolve) => setTimeout(resolve, 0))
      while (released.length > 0) released.shift()?.()
    }
    await run
    expect(maxActive).toBe(3)
    expect(settled).toBe(12)
  })
})
