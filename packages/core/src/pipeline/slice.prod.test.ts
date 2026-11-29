import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSlicer, IDLE_MS } from './slice'

// R6 S5 (2.3.0): background work that throws is reported in development only (`DK_INTERNAL`,
// once per table: slice.test.ts). A production build reports nothing and carries no text for
// it; the work is not started again for its key there either.
vi.mock('../diagnostics/env', () => ({ DEV: false }))

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('slicer.idle in production: background work that throws', () => {
  it('reports nothing, leaves no timer and is not started again for its key', async () => {
    vi.useFakeTimers()
    const emit = vi.fn()
    const done = vi.fn()
    const slicer = createSlicer({ emit, enabled: () => true, trigger: () => 'api:test', done })
    const key = {}
    const starts = vi.fn()
    const failing = function* () {
      starts()
      yield
      throw new TypeError('job failed')
    }
    slicer.idle(key, failing, 'f')
    await vi.advanceTimersByTimeAsync(IDLE_MS + 1_000)
    expect(starts).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
    slicer.idle(key, failing, 'f')
    slicer.idle(key, failing, 'f')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(starts).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
    slicer.cancel()
    expect(emit).not.toHaveBeenCalled()
    expect(done).not.toHaveBeenCalled()
  })
})
