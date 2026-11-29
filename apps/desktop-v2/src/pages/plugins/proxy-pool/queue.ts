/**
 * Runs at most `concurrency` jobs at once. Each finish frees its slot and the
 * next queued job starts immediately, so callers can show results as they land
 * instead of waiting for the whole batch.
 */
export async function runBoundedQueue<T>(items: readonly T[], options: {
  concurrency: number
  run: (item: T) => Promise<void>
  shouldContinue?: () => boolean
}): Promise<void> {
  const limit = Math.max(1, Math.min(options.concurrency, items.length))
  let cursor = 0
  const worker = async () => {
    while (options.shouldContinue?.() !== false) {
      const index = cursor++
      const item = items[index]
      if (item === undefined) return
      await options.run(item)
    }
  }
  await Promise.all(Array.from({ length: limit }, worker))
}
