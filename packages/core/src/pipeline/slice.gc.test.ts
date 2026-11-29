import { describe, expect, it } from 'vitest'
import { createDefaultFeatures } from '../preset'
import { createTable } from '../table/create-table'
import { createSlicer, IDLE_MS } from './slice'

// #135: a job that ended keeps only its result. Its generator object, once done, still holds its
// frame (V8 keeps a finished generator's parameters and registers): the run context the job was
// started from and, through it, the outputs of every step of that run. A search index built on the
// first keystroke kept that run's search and sort outputs (4 B per hit each) for as long as the
// index lived. Runs in the `core-memory` project (--expose-gc).

type Mem = { heapUsed: number; arrayBuffers: number }
const { process, gc } = globalThis as unknown as {
  process: { memoryUsage(): Mem }
  gc?: () => void
}
if (typeof gc !== 'function') throw new Error('slice.gc.test.ts needs --expose-gc')

const used = () => {
  let last = -1
  for (let i = 0; i < 12; i++) {
    gc()
    const m = process.memoryUsage()
    if (i >= 3 && m.arrayBuffers === last) return m.heapUsed + m.arrayBuffers
    last = m.arrayBuffers
  }
  const m = process.memoryUsage()
  return m.heapUsed + m.arrayBuffers
}

const MB = 1024 * 1024

/** A job whose frame holds `h` (a parameter) across its yields, as `buildIndex` holds its `ctx`. */
function* holding(h: object) {
  yield
  yield
  return Object.keys(h).length
}

const settle = async (rounds = 50) => {
  for (let i = 0; i < rounds; i++) await new Promise((r) => setTimeout(r, 0))
}

describe('slicer: a job that ended releases its frame (#135)', () => {
  for (const enabled of [false, true]) {
    it(`${enabled ? 'sliced (async)' : 'synchronous'} job: its result stays, its frame goes`, async () => {
      let ref: WeakRef<object> | undefined
      const slicer = createSlicer({
        emit: () => {},
        enabled: () => enabled,
        trigger: () => ({ kind: 'data' }) as never,
        done: () => {},
      })
      const key = {}
      const job = () => {
        const big = { a: 1, b: 2, payload: new Uint32Array(1000) }
        ref = new WeakRef(big)
        return holding(big)
      }
      // An 8 ms slice: an enabled slicer may finish this tiny job at once or in a later slice.
      slicer.begin()
      let r = slicer.run(key, job, 'test')
      slicer.end()
      await settle()
      slicer.begin()
      r = slicer.run(key, job, 'test')
      slicer.end()
      expect(r).toBe(3)
      used()
      expect(ref?.deref()).toBeUndefined()
      // Still cached: the job is not started again.
      slicer.begin()
      expect(slicer.run(key, job, 'test')).toBe(3)
      slicer.end()
    })
  }

  it('a job that threw rethrows for each ask, its frame released', async () => {
    let ref: WeakRef<object> | undefined
    const slicer = createSlicer({
      emit: () => {},
      enabled: () => false,
      trigger: () => ({ kind: 'data' }) as never,
      done: () => {},
    })
    const key = {}
    const job = function* () {
      const big = { payload: new Uint32Array(1000) }
      ref = new WeakRef(big)
      yield
      if (big.payload.length) throw new Error('boom')
      return 1
    }
    expect(() => slicer.run(key, job, 'test')).toThrow('boom')
    // A WeakRef keeps its target until the end of the job that created it.
    await settle(1)
    used()
    expect(ref?.deref()).toBeUndefined()
    expect(() => slicer.run(key, job, 'test')).toThrow('boom')
  })

  // The table-level effect: 100k rows, filter + sort + two broad one-word keystrokes. The second
  // keystroke keeps what the first did (its outputs replace the first one's), not 2 × 4 B per hit
  // more (#135 (a): +0.65 MB at 82,535 hits before the fix).
  it('a second broad keystroke under a sort keeps no more than the first (100k rows)', async () => {
    const N = 100_000
    const data = Array.from({ length: N }, (_, i) => ({
      id: i,
      age: (i * 7919) % 100,
      name: `user ${(i * 2654435761) % N}`,
    }))
    const t = createTable({
      data,
      rowKey: 'id',
      features: createDefaultFeatures(),
      onDiagnostic() {},
    })
    t.getRowModel()
    t.setColumnFilter('age', { type: 'range', value: { min: 20 } })
    t.toggleSort('age')
    await t.setSearch('usr')
    const hits = t.getRowModel().filteredCount
    const one = used()
    await t.setSearch('user')
    expect(t.getRowModel().filteredCount).toBe(hits)
    const two = used()
    const extra = (two - one) / MB
    console.info(`[#135] second keystroke keeps ${extra.toFixed(3)} MB more (${hits} hits)`)
    expect(hits).toBeGreaterThan(70_000)
    // Less than one hit-sized Uint32Array (4 B × hits, 0.31 MB here); 0.71 MB before the fix.
    expect(two - one).toBeLessThan(4 * hits)
    expect(t.getData()).toBe(data)
  })
})

// R5 (2.3.0): background work (`Slicer.idle`) waits on a timer for its first slice. Stopped
// before that (the feature dropped what the job was for, or the table was destroyed), nothing
// keeps the job or the object it is keyed by: both are collected while the timer is still to
// fire. (The job's task waits in an async frame; it held its key, which for a `contains` filter
// is the column's folded cells: 5 MB at 100k rows, in a reading taken right after `destroy()`.)
describe('slicer: background work that is stopped keeps nothing (R5)', () => {
  for (const how of ['cancel()', 'idle(key) without a job'] as const) {
    it(`${how}: the key and the job's frame are collected before the timer fires`, async () => {
      const slicer = createSlicer({
        emit: () => {},
        enabled: () => true,
        trigger: () => ({ kind: 'data' }) as never,
        done: () => {},
      })
      let key: object | undefined = { cells: new Array(1000).fill('x') }
      const keyRef = new WeakRef(key)
      let held: WeakRef<object> | undefined
      slicer.idle(
        key,
        () => {
          const big = { payload: new Uint32Array(1000) }
          held = new WeakRef(big)
          return holding(big)
        },
        'test',
      )
      if (how === 'cancel()') slicer.cancel()
      else slicer.idle(key, undefined, 'test')
      key = undefined
      // A later task (a WeakRef keeps its target to the end of the task that made it), well
      // before the 32 ms of the job's timer.
      await new Promise((r) => setTimeout(r, 0))
      used()
      expect(keyRef.deref()).toBeUndefined()
      expect(held?.deref()).toBeUndefined()
    })
  }
})

// R6 S5 (2.3.0): background work that threw is not started again for its key; what stays for
// the key is that mark alone, not the job's frame and not the error.
describe('slicer.idle: background work that threw keeps nothing (R6 S5)', () => {
  it('its frame and its error go; its key stays marked as failed', async () => {
    const slicer = createSlicer({
      emit: () => {},
      enabled: () => true,
      trigger: () => ({ kind: 'data' }) as never,
      done: () => {},
    })
    const key = {}
    let frame: WeakRef<object> | undefined
    let thrown: WeakRef<object> | undefined
    let starts = 0
    const job = () => {
      starts++
      const big = { payload: new Uint32Array(1000) }
      const error = new Error('failed')
      frame = new WeakRef(big)
      thrown = new WeakRef(error)
      return (function* (h: object, e: Error) {
        yield
        throw Object.assign(e, { size: Object.keys(h).length })
      })(big, error)
    }
    slicer.idle(key, job, 'f')
    await new Promise((r) => setTimeout(r, IDLE_MS + 20))
    await settle()
    used()
    expect(frame?.deref()).toBeUndefined()
    expect(thrown?.deref()).toBeUndefined()
    slicer.idle(key, job, 'f')
    await settle()
    expect(starts).toBe(1)
  })
})
