import { ExSearch } from 'ex-search'
import fc from 'fast-check'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Diagnostic } from '../diagnostics/types'
import { defineFeature } from '../feature/define'
import type { AnyFeature } from '../feature/types'
import { columnFilters } from '../features/column-filters'
import { search } from '../features/search/search'
import { withSearchFn } from '../features/search/with-search-fn'
import { sorting } from '../features/sorting/sorting'
import { defineInterceptor } from '../intercept/define'
import { createTable } from '../table/create-table'
import { createDeferred } from '../table/ssr'
import { IDLE, type Idler } from './release'
import { createSlicer, IDLE_MS, runJob, SLICE_MS } from './slice'

// Time-slicing (§9.1, §6.6). Slicing needs a browser phase (`document`, else the run is SSR and
// synchronous) and a table that already has a row model. A fast clock (every reading +100 ms)
// makes every `yield` end the slice, so jobs go async deterministically with tiny data.

let seen: Diagnostic[]
const onDiagnostic = (d: Diagnostic) => {
  seen.push(d)
}
const of = (code: string) => seen.filter((d) => d.code === code)

let clock = 0
const fastClock = () =>
  vi.spyOn(performance, 'now').mockImplementation(() => {
    clock += 100
    return clock
  })

/** Lets every pending slice run (setTimeout fallback: one macrotask per slice). */
async function settle(rounds = 200) {
  for (let i = 0; i < rounds; i++) await new Promise((r) => setTimeout(r, 0))
}

beforeEach(() => {
  seen = []
  vi.stubGlobal('document', {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.spyOn(console, 'groupCollapsed').mockImplementation(() => {})
  vi.spyOn(console, 'groupEnd').mockImplementation(() => {})
  vi.spyOn(console, 'log').mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

type P = { id: number; name: string }
const people = (n: number): P[] =>
  Array.from({ length: n }, (_, i) => ({ id: i, name: `name ${i}` }))
const at = (m: { rows: readonly { index: number }[] }) => m.rows.map((r) => r.index)

/** A filter whose kept set comes from a sliced job of `steps` yields (keeps even rows). */
function slicedFilter(steps: number, opts: { throwAt?: number } = {}) {
  const key = {}
  const jobs = vi.fn()
  const feature = defineFeature({
    name: 'evens',
    stage: 'filter',
    initialState: () => ({ on: false }),
    createApi: (ctx) => ({ turnOn: () => ctx.setState({ on: true }) }),
    rowModel: (indices, state, ctx) => {
      if (!state.on) return indices
      const keep = ctx.slice?.(key, function* () {
        jobs()
        for (let i = 0; i < steps; i++) {
          if (i === opts.throwAt) throw new Error('job failed')
          yield
        }
        return indices.filter((r) => r % 2 === 0)
      })
      return keep ?? indices
    },
  }) as AnyFeature
  return { feature, jobs }
}
const api = (t: object) => t as unknown as { turnOn(): void }

describe('ctx.slice: the runner contract (§9.1)', () => {
  it('a job that fits in one slice is synchronous: no pending, no async step', () => {
    const { feature } = slicedFilter(3)
    const t = createTable({ data: people(6), features: [feature], onDiagnostic })
    t.getRowModel()
    api(t).turnOn()
    const m = t.getRowModel()
    expect(m.status).toBe('idle')
    expect(at(m)).toEqual([0, 2, 4])
  })

  it("a longer job: 'pending' with the previous rows, then the result; both notified", async () => {
    fastClock()
    const { feature, jobs } = slicedFilter(5)
    const t = createTable({ data: people(6), features: [feature], onDiagnostic })
    const first = t.getRowModel()
    const statuses: string[] = []
    t.subscribe(() => {
      statuses.push(t.getRowModel().status)
    })
    api(t).turnOn()
    const pending = t.getRowModel()
    expect(pending.status).toBe('pending')
    expect(pending).not.toBe(first)
    expect(at(pending)).toEqual(at(first))
    expect(statuses).toEqual(['pending'])
    // A later run while the job runs asks for the same job: not restarted.
    t.setState({})
    expect(t.getRowModel().status).toBe('pending')
    await settle()
    const done = t.getRowModel()
    expect(done.status).toBe('idle')
    expect(at(done)).toEqual([0, 2, 4])
    expect(statuses).toEqual(['pending', 'idle'])
    expect(jobs).toHaveBeenCalledTimes(1)
  })

  it("the table's first row model is never sliced (SSR / hydration parity)", () => {
    fastClock()
    const { feature } = slicedFilter(5)
    const t = createTable({
      data: people(6),
      features: [feature],
      initialState: { evens: { on: true } },
      onDiagnostic,
    })
    const m = t.getRowModel()
    expect(m.status).toBe('idle')
    expect(at(m)).toEqual([0, 2, 4])
  })

  it('no slicing during SSR (no document): the run completes synchronously', () => {
    vi.unstubAllGlobals()
    fastClock()
    const { feature } = slicedFilter(5)
    const t = createTable({ data: people(6), features: [feature], onDiagnostic })
    t.getRowModel()
    api(t).turnOn()
    expect(t.getRowModel().status).toBe('idle')
    expect(at(t.getRowModel())).toEqual([0, 2, 4])
  })

  it('pending ranks below the other statuses (§6.6 precedence): error wins', async () => {
    fastClock()
    const { feature } = slicedFilter(5)
    let fail = false
    const flaky = defineFeature({
      name: 'flaky',
      stage: 'sort',
      initialState: () => ({}),
      createApi: () => ({}),
      rowModel: (indices) => {
        if (fail) throw new Error('boom')
        return indices
      },
    }) as AnyFeature
    const t = createTable({ data: people(6), features: [feature, flaky], onDiagnostic })
    t.getRowModel()
    fail = true
    t.setState({ evens: { on: true }, flaky: {} })
    expect(t.getRowModel().status).toBe('error')
    fail = false
    t.setState({ flaky: {} })
    expect(t.getRowModel().status).toBe('pending')
    await settle()
    expect(t.getRowModel().status).toBe('idle')
  })

  it('a job that throws in a later slice fails its step (DK_FEATURE_FAILED), no rejection', async () => {
    fastClock()
    const { feature } = slicedFilter(5, { throwAt: 3 })
    const t = createTable({ data: people(6), features: [feature], onDiagnostic })
    const before = at(t.getRowModel())
    api(t).turnOn()
    expect(t.getRowModel().status).toBe('pending')
    await settle()
    const m = t.getRowModel()
    expect(m.status).toBe('error')
    expect(at(m)).toEqual(before)
    expect(of('DK_FEATURE_FAILED')[0]?.where).toEqual({ kind: 'feature', name: 'evens' })
  })

  it('destroy() stops sliced work: no later notification', async () => {
    fastClock()
    const { feature } = slicedFilter(50)
    const t = createTable({ data: people(6), features: [feature], onDiagnostic })
    t.getRowModel()
    const listener = vi.fn()
    t.subscribe(listener)
    api(t).turnOn()
    expect(listener).toHaveBeenCalledTimes(1)
    t.destroy()
    await settle()
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('scheduler.yield() between slices when present; else setTimeout + DK_ENV_FALLBACK once', async () => {
    fastClock()
    const { feature } = slicedFilter(5)
    const t = createTable({ data: people(6), features: [feature], onDiagnostic })
    t.getRowModel()
    api(t).turnOn()
    await settle()
    const fallback = of('DK_ENV_FALLBACK')
    expect(fallback).toHaveLength(1)
    expect(fallback[0]?.details).toMatchObject({ api: 'scheduler.yield', fallback: 'setTimeout' })
    expect(fallback[0]?.where).toEqual({ kind: 'feature', name: 'evens' })
    expect(fallback[0]?.level).toBe('info')
    expect(fallback[0]?.fix.length).toBeGreaterThan(0)

    seen = []
    const yieldFn = vi.fn(() => Promise.resolve())
    vi.stubGlobal('scheduler', { yield: yieldFn })
    const second = slicedFilter(5)
    const u = createTable({ data: people(6), features: [second.feature], onDiagnostic })
    u.getRowModel()
    api(u).turnOn()
    await settle()
    expect(yieldFn).toHaveBeenCalled()
    expect(u.getRowModel().status).toBe('idle')
    expect(of('DK_ENV_FALLBACK')).toHaveLength(0)
  })

  /** A `scheduler.yield` whose tasks run one at a time, on `next()`. */
  function steppedScheduler() {
    const waiting: (() => void)[] = []
    vi.stubGlobal('scheduler', {
      yield: () => new Promise<void>((resolve) => waiting.push(resolve)),
    })
    return {
      pending: () => waiting.length,
      async next() {
        waiting.shift()?.()
        await new Promise((r) => setTimeout(r, 0))
      },
    }
  }

  it('a job that ends past its slice deadline applies its result in a task of its own (#130)', async () => {
    fastClock() // every slice ends at its first yield, and every slice ends past its deadline
    const tasks = steppedScheduler()
    const { feature } = slicedFilter(2)
    const t = createTable({ data: people(6), features: [feature], onDiagnostic })
    t.getRowModel()
    api(t).turnOn()
    expect(t.getRowModel().status).toBe('pending') // slice 1: up to the first yield
    await tasks.next() // slice 2: up to the second yield
    expect(t.getRowModel().status).toBe('pending')
    await tasks.next() // slice 3: the job returns, past the deadline: the result waits a task
    expect(t.getRowModel().status).toBe('pending')
    expect(tasks.pending()).toBe(1)
    await tasks.next() // the recompute with the result, in its own task
    expect(t.getRowModel().status).toBe('idle')
    expect(at(t.getRowModel())).toEqual([0, 2, 4])
    expect(tasks.pending()).toBe(0)
  })

  it('a job that ends within its slice applies its result in the same task', async () => {
    // A clock that moves only when the job says so: its first step overruns the first slice, its
    // second one costs nothing.
    let clock = 0
    vi.spyOn(performance, 'now').mockImplementation(() => clock)
    const tasks = steppedScheduler()
    const key = {}
    const feature = defineFeature({
      name: 'evens',
      stage: 'filter',
      initialState: () => ({ on: false }),
      createApi: (ctx) => ({ turnOn: () => ctx.setState({ on: true }) }),
      rowModel: (indices, state, ctx) => {
        if (!state.on) return indices
        const keep = ctx.slice?.(key, function* () {
          clock += 100
          yield
          return indices.filter((r) => r % 2 === 0)
        })
        return keep ?? indices
      },
    }) as AnyFeature
    const t = createTable({ data: people(6), features: [feature], onDiagnostic })
    t.getRowModel()
    api(t).turnOn()
    expect(t.getRowModel().status).toBe('pending')
    await tasks.next() // the job returns within the slice: applied in this task
    expect(t.getRowModel().status).toBe('idle')
    expect(at(t.getRowModel())).toEqual([0, 2, 4])
    expect(tasks.pending()).toBe(0)
  })

  it('a job cancelled while its result waits for its task is not applied', async () => {
    fastClock()
    const tasks = steppedScheduler()
    const { feature } = slicedFilter(2)
    const t = createTable({ data: people(6), features: [feature], onDiagnostic })
    t.getRowModel()
    const notified = vi.fn()
    t.subscribe(notified)
    api(t).turnOn()
    await tasks.next()
    await tasks.next() // the job returned; its result waits a task
    expect(tasks.pending()).toBe(1)
    const before = notified.mock.calls.length
    t.destroy()
    await tasks.next()
    expect(notified).toHaveBeenCalledTimes(before)
    expect(of('DK_INTERNAL_ERROR')).toHaveLength(0)
  })

  it('a late job keeps its result when a run that does not ask for it comes first (R F4)', async () => {
    fastClock() // every slice ends at its first yield, past its deadline
    const tasks = steppedScheduler()
    const done = vi.fn()
    const slicer = createSlicer({
      emit: () => {},
      enabled: () => true,
      trigger: () => 'api:test',
      done,
    })
    const key = {}
    const jobs = vi.fn()
    const job = function* () {
      jobs()
      yield
      return 'A'
    }
    slicer.begin()
    expect(slicer.run(key, job, 'f')).toBeUndefined()
    slicer.end()
    await tasks.next() // the job returns past its deadline: its result waits a task
    expect(tasks.pending()).toBe(1)
    slicer.begin() // a run that does not ask for it (the query cleared, the sort removed)
    slicer.end()
    await tasks.next()
    expect(done).toHaveBeenCalledTimes(1)
    slicer.begin()
    expect(slicer.run(key, job, 'f')).toBe('A')
    slicer.end()
    expect(jobs).toHaveBeenCalledTimes(1)
    expect(done).toHaveBeenCalledTimes(1)
  })

  it('runJob runs a job to completion (replay, contexts without slicing)', () => {
    expect(
      runJob(function* () {
        yield
        yield
        return 42
      }),
    ).toBe(42)
    expect(SLICE_MS).toBeLessThan(50)
  })
})

// R5 (2.3.0): work that changes what a later run costs, never a result (the ids of a `contains`
// filter), runs between pipeline runs. It starts no slice in the call that asks for it, waits
// two frames, and recomputes nothing when it ends.
type NodeProcess = Record<'on' | 'off', (event: string, listener: () => void) => void>

describe('slicer.idle: background work between runs (R5)', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  function idler() {
    vi.useFakeTimers()
    fastClock() // every slice ends at its first yield
    const done = vi.fn()
    const emit = vi.fn()
    const slicer = createSlicer({ emit, enabled: () => true, trigger: () => 'api:test', done })
    const steps = vi.fn()
    const job = (n: number) =>
      function* () {
        for (let i = 0; i < n; i++) {
          steps()
          yield
        }
      }
    return { slicer, done, emit, steps, job }
  }
  /** One timer turn (a fake timer set to 0 ms from a timer callback fires 1 ms later). */
  const turn = (ms = 1) => vi.advanceTimersByTimeAsync(ms)

  it('no slice in the call; the first after IDLE_MS, then one per timer turn', async () => {
    const { slicer, done, emit, steps, job } = idler()
    slicer.idle({}, job(3), 'f')
    expect(steps).toHaveBeenCalledTimes(0)
    await turn(IDLE_MS - 1)
    expect(steps).toHaveBeenCalledTimes(0)
    await turn()
    expect(steps).toHaveBeenCalledTimes(1)
    await turn()
    expect(steps).toHaveBeenCalledTimes(2)
    await turn()
    expect(steps).toHaveBeenCalledTimes(3)
    await turn(1_000)
    expect(steps).toHaveBeenCalledTimes(3)
    expect(vi.getTimerCount()).toBe(0)
    // Nothing is recomputed, nothing is reported (no DK_ENV_FALLBACK without scheduler.yield).
    expect(done).not.toHaveBeenCalled()
    expect(emit).not.toHaveBeenCalled()
    expect(IDLE_MS).toBeGreaterThanOrEqual(32)
  })

  it('one job per key while it runs; asked again after it ended, it starts again', async () => {
    const { slicer, steps, job } = idler()
    const key = {}
    const starts = vi.fn()
    const counted = () => {
      starts()
      return job(2)()
    }
    slicer.idle(key, counted, 'f')
    slicer.idle(key, counted, 'f')
    await turn(IDLE_MS)
    slicer.idle(key, counted, 'f')
    expect(starts).toHaveBeenCalledTimes(1)
    await turn(1_000)
    expect(steps).toHaveBeenCalledTimes(2)
    slicer.idle(key, counted, 'f')
    expect(starts).toHaveBeenCalledTimes(2)
    await turn(1_000)
    expect(steps).toHaveBeenCalledTimes(4)
  })

  it('a pipeline run that does not ask for it leaves it running; cancel() stops it', async () => {
    const { slicer, steps, job } = idler()
    slicer.idle({}, job(50), 'f')
    await turn(IDLE_MS)
    slicer.begin()
    slicer.end()
    await turn()
    await turn()
    expect(steps).toHaveBeenCalledTimes(3)
    slicer.cancel()
    // Its timer is cleared at once (the frame that waits on it keeps the table, pipeline/slice.ts).
    expect(vi.getTimerCount()).toBe(0)
    await turn(1_000)
    expect(steps).toHaveBeenCalledTimes(3)
  })

  it('idle(key) without a job stops the work for that key; asked again, it starts again', async () => {
    const { slicer, steps, job } = idler()
    const key = {}
    const other = {}
    const others = vi.fn()
    slicer.idle(key, job(50), 'f')
    slicer.idle(
      other,
      function* () {
        for (let i = 0; i < 3; i++) {
          others()
          yield
        }
      },
      'f',
    )
    await turn(IDLE_MS)
    expect(steps).toHaveBeenCalledTimes(1)
    slicer.idle(key, undefined, 'f')
    // Its timer is cleared, the other job's is not.
    expect(vi.getTimerCount()).toBe(1)
    await turn(1_000)
    expect(steps).toHaveBeenCalledTimes(1)
    expect(others).toHaveBeenCalledTimes(3)
    // Nothing to stop: no effect.
    slicer.idle(key, undefined, 'f')
    slicer.idle({}, undefined, 'f')
    slicer.idle(key, job(2), 'f')
    await turn(1_000)
    expect(steps).toHaveBeenCalledTimes(3)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('cancelled before its first slice: none runs', async () => {
    const { slicer, steps, job } = idler()
    slicer.idle({}, job(3), 'f')
    slicer.cancel()
    await turn(1_000)
    expect(steps).not.toHaveBeenCalled()
  })

  // R6 S5 (2.3.0): a job that threw ended with no report, also in development (this test asserted
  // that nothing was emitted), and every run that offered the work started it again. Only a bug
  // in DataKable or a failed allocation throws there, and it stayed invisible. Now development
  // reports it once per table, and the work is not started again for its key.
  it('a job that throws: no rejection, DK_INTERNAL once per table in development, not started again for its key', async () => {
    const { slicer, done, emit, steps, job } = idler()
    const rejected = vi.fn()
    const proc = (globalThis as unknown as { process: NodeProcess }).process
    proc.on('unhandledRejection', rejected)
    const key = {}
    const error = new TypeError('job failed')
    const starts = vi.fn()
    const failing = function* () {
      starts()
      yield
      throw error
    }
    slicer.idle(key, failing, 'f')
    await turn(1_000)
    expect(starts).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
    expect(emit.mock.calls).toEqual([
      [
        'DK_INTERNAL',
        {
          op: 'pipeline:step',
          problem: 'escaped',
          slot: 'f',
          errorName: 'TypeError',
          message: 'job failed',
          fallback: expect.stringContaining('background work'),
        },
        { cause: error },
      ],
    ])
    // Offered again by the next runs (the next keystrokes): not started, no timer.
    slicer.idle(key, failing, 'f')
    slicer.begin()
    slicer.end()
    slicer.idle(key, failing, 'f')
    expect(starts).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
    // Its key no longer used, then offered again: still not started.
    slicer.idle(key, undefined, 'f')
    slicer.idle(key, failing, 'f')
    await turn(1_000)
    expect(starts).toHaveBeenCalledTimes(1)
    // Another key (other cells) is started; failing too, it is not reported again (a non-Error
    // value thrown as well).
    slicer.idle({}, failing, 'f')
    slicer.idle(
      {},
      // biome-ignore lint/correctness/useYield: a job that throws at its first slice
      function* () {
        throw 'not an error'
      },
      'g',
    )
    await turn(1_000)
    expect(starts).toHaveBeenCalledTimes(2)
    expect(emit).toHaveBeenCalledTimes(1)
    // Work for another key still runs to its end.
    slicer.idle({}, job(3), 'f')
    await turn(1_000)
    expect(steps).toHaveBeenCalledTimes(3)
    expect(vi.getTimerCount()).toBe(0)
    // cancel() (destroy) after a failure: nothing to stop, nothing thrown.
    slicer.cancel()
    slicer.idle(key, failing, 'f')
    expect(starts).toHaveBeenCalledTimes(2)
    vi.useRealTimers()
    await new Promise((r) => setTimeout(r, 0))
    proc.off('unhandledRejection', rejected)
    expect(rejected).not.toHaveBeenCalled()
    expect(done).not.toHaveBeenCalled()
  })

  it('a job that throws a value that is no Error is reported by its type', async () => {
    const { slicer, emit } = idler()
    slicer.idle(
      {},
      // biome-ignore lint/correctness/useYield: a job that throws at its first slice
      function* () {
        throw 'not an error'
      },
      'g',
    )
    await turn(1_000)
    expect(emit).toHaveBeenCalledTimes(1)
    expect(emit.mock.calls[0]?.[0]).toBe('DK_INTERNAL')
    expect(emit.mock.calls[0]?.[1]).toMatchObject({ slot: 'g', errorName: 'non-Error string' })
    expect(emit.mock.calls[0]?.[2]).toEqual({ cause: 'not an error' })
    expect(vi.getTimerCount()).toBe(0)
  })

  /** A feature that asks for background work at each run of its step. */
  function background(steps: () => void) {
    const key = {}
    return defineFeature({
      name: 'bg',
      stage: 'filter',
      initialState: () => ({ n: 0 }),
      createApi: (ctx) => ({ bump: () => ctx.setState({ n: ctx.getState().n + 1 }) }),
      rowModel: (indices, _state, ctx) => {
        ;(ctx as Idler)[IDLE]?.(key, function* () {
          for (let i = 0; i < 4; i++) {
            steps()
            yield
          }
        })
        return indices
      },
    }) as AnyFeature
  }

  it('a table: also from its first row model, never pending, no notification, none after destroy()', async () => {
    vi.useFakeTimers()
    fastClock()
    const steps = vi.fn()
    const t = createTable({ data: people(6), features: [background(steps)], onDiagnostic })
    const notified = vi.fn()
    t.subscribe(notified)
    expect(t.getRowModel().status).toBe('idle')
    expect(steps).not.toHaveBeenCalled()
    await turn(IDLE_MS)
    await turn()
    expect(steps).toHaveBeenCalledTimes(2)
    expect(t.getRowModel().status).toBe('idle')
    expect(notified).not.toHaveBeenCalled()
    t.destroy()
    await turn(1_000)
    expect(steps).toHaveBeenCalledTimes(2)
    // (The fast clock makes every run a long one: DK_PERF_HINT.)
    expect(seen.filter((d) => d.code !== 'DK_PERF_HINT')).toEqual([])
  })

  it('a table deferred on the server (createDeferred, no document) starts nothing: no timer is left (§7.2)', async () => {
    vi.unstubAllGlobals()
    vi.useFakeTimers()
    const steps = vi.fn()
    const t = createDeferred(() =>
      createTable({ data: people(6), features: [background(steps)], onDiagnostic }),
    )
    expect(t.getRowModel().status).toBe('idle')
    expect(vi.getTimerCount()).toBe(0)
    await turn(1_000)
    expect(steps).not.toHaveBeenCalled()
  })

  it('a deferred table in the browser, and any table without a document (Node): the work runs', async () => {
    vi.useFakeTimers()
    const deferred = vi.fn()
    createDeferred(() =>
      createTable({ data: people(6), features: [background(deferred)], onDiagnostic }),
    ).getRowModel()
    vi.unstubAllGlobals()
    const node = vi.fn()
    createTable({ data: people(6), features: [background(node)], onDiagnostic }).getRowModel()
    await turn(1_000)
    expect(deferred).toHaveBeenCalledTimes(4)
    expect(node).toHaveBeenCalledTimes(4)
  })

  it('its timers keep no Node process alive (unref)', async () => {
    const real = globalThis.setTimeout
    const unref = vi.fn()
    const waits: number[] = []
    vi.stubGlobal('setTimeout', (fn: () => void, ms: number) => {
      waits.push(ms)
      real(fn, 0)
      return { unref }
    })
    const { slicer, steps, job } = (() => {
      fastClock()
      const slicer = createSlicer({
        emit: () => {},
        enabled: () => true,
        trigger: () => 'api:test',
        done: () => {},
      })
      const steps = vi.fn()
      const job = function* () {
        for (let i = 0; i < 3; i++) {
          steps()
          yield
        }
      }
      return { slicer, steps, job }
    })()
    slicer.idle({}, job, 'f')
    for (let k = 0; k < 20; k++) await new Promise((r) => real(r, 0))
    expect(steps).toHaveBeenCalledTimes(3)
    expect(waits).toEqual([IDLE_MS, 0, 0, 0])
    expect(unref).toHaveBeenCalledTimes(4)
  })
})

type U = { id: number; name: string; city: string }
const CITIES = ['Bangkok', 'Chiang Mai', 'Phuket', 'Ada Town', 'Hat Yai']
const users = (n: number): U[] =>
  Array.from({ length: n }, (_, i) => ({
    id: i,
    name: `${['Ada', 'Bob', 'Cara', 'Dan', 'Eve'][i % 5]} ${(i * 7919) % 1000}`,
    city: CITIES[(i * 31) % CITIES.length] as string,
  }))
const columns = [
  { key: 'name' as const, search: 1 },
  { key: 'city' as const, search: 0.5 },
]

describe('search: sliced projection and matching (§6.3, §9.1)', () => {
  it("first query: 'pending' (previous rows) while the projection builds, then the results", async () => {
    const data = users(30)
    const sync = createTable({ data, columns, features: [search()] })
    sync.getRowModel()
    await sync.setSearch('ada')
    const expected = at(sync.getRowModel())
    expect(expected.length).toBeGreaterThan(0)

    fastClock()
    const t = createTable({ data, columns, features: [search()], onDiagnostic })
    const all = at(t.getRowModel())
    const statuses: string[] = []
    t.subscribe(() => statuses.push(t.getRowModel().status))
    const p = t.setSearch('ada')
    expect(t.getRowModel().status).toBe('pending')
    expect(at(t.getRowModel())).toEqual(all)
    await settle()
    expect(t.getRowModel().status).toBe('idle')
    expect(at(t.getRowModel())).toEqual(expected)
    expect(statuses.at(0)).toBe('pending')
    expect(statuses.at(-1)).toBe('idle')
    await expect(p).resolves.toEqual({ status: 'applied' })
  })

  it('a later query keeps showing the previous results while matching runs', async () => {
    // Matching yields between chunks (16,384 cells / 2 columns = 8192 rows): more than one.
    const data = users(10_000)
    fastClock()
    const t = createTable({ data, columns, features: [search()], onDiagnostic })
    t.getRowModel()
    void t.setSearch('ada')
    await settle()
    const ada = at(t.getRowModel())
    void t.setSearch('bob')
    expect(t.getRowModel().status).toBe('pending')
    expect(at(t.getRowModel())).toEqual(ada)
    await settle()
    expect(t.getRowModel().status).toBe('idle')
    expect(at(t.getRowModel())).not.toEqual(ada)
  })

  it('a newer query while matching runs: the stale job is dropped, the newest applies', async () => {
    const data = users(30)
    const sync = createTable({ data, columns, features: [search()] })
    sync.getRowModel()
    await sync.setSearch('cara')
    const expected = at(sync.getRowModel())

    fastClock()
    const t = createTable({ data, columns, features: [search()], onDiagnostic })
    t.getRowModel()
    void t.setSearch('ada')
    void t.setSearch('bob')
    void t.setSearch('cara')
    await settle()
    expect(t.getRowModel().status).toBe('idle')
    expect(at(t.getRowModel())).toEqual(expected)
  })

  // #6: the promises resolve 'applied' only once the row model reflects the query (not 'pending').
  it("setSearch / flushSearch resolve 'applied' only when the sliced row model reflects the query", async () => {
    const data = users(10_000)
    const sync = createTable({ data, columns, features: [search()] })
    sync.getRowModel()
    await sync.setSearch('ada')
    const expected = at(sync.getRowModel())

    fastClock()
    const t = createTable({ data, columns, features: [search()], onDiagnostic })
    t.getRowModel()
    const seenAt = (o: { status: string }) => ({
      outcome: o.status,
      status: t.getRowModel().status,
      rows: at(t.getRowModel()),
    })
    const first = t.setSearch('ada').then(seenAt)
    await settle()
    expect(await first).toEqual({ outcome: 'applied', status: 'idle', rows: expected })

    const t2 = createTable({
      data,
      columns,
      features: [search({ typing: { commitOn: 'enter' } })],
      onDiagnostic,
    })
    t2.getRowModel()
    void t2.setSearch('ada')
    const flushed = t2.flushSearch().then((o) => ({
      outcome: o.status,
      status: t2.getRowModel().status,
      n: t2.getRowModel().rows.length,
    }))
    await settle()
    expect(await flushed).toEqual({ outcome: 'applied', status: 'idle', n: expected.length })
  })

  it("a newer query, cancelSearch() or destroy() during sliced work: 'superseded'", async () => {
    const data = users(10_000)
    fastClock()
    const mk = () => {
      const t = createTable({ data, columns, features: [search()], onDiagnostic })
      t.getRowModel()
      return t
    }
    let t = mk()
    const older = t.setSearch('ada')
    const newer = t.setSearch('bob')
    await settle()
    await expect(older).resolves.toEqual({ status: 'superseded' })
    await expect(newer).resolves.toEqual({ status: 'applied' })
    expect(t.getRowModel().status).toBe('idle')

    t = mk()
    const cancelled = t.setSearch('ada')
    t.cancelSearch()
    await expect(cancelled).resolves.toEqual({ status: 'superseded' })

    t = mk()
    const destroyed = t.setSearch('ada')
    t.destroy()
    await expect(destroyed).resolves.toEqual({ status: 'superseded' })
  })

  it('matching in chunks equals one ex-search pass over every row (more than one chunk)', async () => {
    vi.unstubAllGlobals() // synchronous (SSR) run: same chunked code, no slicing
    const data = users(10_000)
    const t = createTable({ data, columns, features: [search()] })
    await t.setSearch('cara 1')
    const got = t.getRowModel()

    const engine = new ExSearch<{ i: number; c0: string; c1: string }>({
      keys: [
        { name: 'c0', weight: 1 },
        { name: 'c1', weight: 0.5 },
      ],
      threshold: 0.3,
      fuzzyMaxDistance: 3,
      caseSensitive: false,
      sortAlgorithm: 'tim',
    })
    engine.setData(data.map((u, i) => ({ i, c0: u.name, c1: u.city })))
    const hits = engine.search('cara 1') as unknown as { i: number; score: number }[]
    const expected = hits
      .slice()
      .sort((a, b) => b.score - a.score || a.i - b.i)
      .map((h) => h.i)
    expect(got.filteredCount).toBe(expected.length)
    expect(at(got)).toEqual(expected.slice(0, got.rows.length))
  })

  it('a slow formatted column is formatted in time-sliced batches, each row once (#40)', async () => {
    // Dates and a `format` that throws on every 7th row (a date column is searched once it has a
    // weight, #27).
    const data = Array.from({ length: 3000 }, (_, i) => ({
      id: i,
      name: `name ${i}`,
      when: new Date(Date.UTC(2020, 0, 1 + (i % 365))),
    }))
    const format = vi.fn((d: Date) => {
      if (d.getUTCDate() % 7 === 0) throw new RangeError('bad day')
      return d.toISOString().slice(0, 10)
    })
    const cols = [
      { key: 'name' as const, search: 1 },
      { key: 'when' as const, search: 1, format },
    ]
    const sync = createTable({ data, columns: cols, features: [search()] })
    sync.getRowModel()
    await sync.setSearch('2020-03-14')
    const expected = at(sync.getRowModel())
    expect(expected.length).toBeGreaterThan(0)
    format.mockClear()

    const batches: number[] = []
    fastClock() // every batch ends the slice
    const t = createTable({
      data,
      columns: cols,
      features: [search()],
      onDiagnostic,
      interceptors: [
        defineInterceptor({
          name: 'format-batches',
          on: ['column:batch'],
          hot: true,
          intercept: (c, next) => {
            if (c.input.slot === 'format') batches.push(c.input.rows.length)
            return next()
          },
        }),
      ],
    })
    t.getRowModel()
    const p = t.setSearch('2020-03-14')
    expect(t.getRowModel().status).toBe('pending')
    await settle()
    await expect(p).resolves.toEqual({ status: 'applied' })
    expect(at(t.getRowModel())).toEqual(expected)
    // Not one 3000-row task: several batches covering every row exactly once.
    expect(batches.length).toBeGreaterThan(1)
    expect(batches.every((rows) => rows <= 512)).toBe(true)
    expect(batches.reduce((a, b) => a + b, 0)).toBe(data.length)
    expect(format).toHaveBeenCalledTimes(data.length)
    // Failures are counted over the whole column: one diagnostic.
    const failed = of('DK_CALLBACK_FAILED')
    expect(failed).toHaveLength(1)
    expect(failed[0]?.details).toMatchObject({
      slot: 'columns[1].format',
      count: data.filter((u) => u.when.getUTCDate() % 7 === 0).length,
    })
  })

  it('explainRow replays reuse the built projection and leave the sliced job alone', async () => {
    const data = users(40)
    fastClock()
    const setData = vi.spyOn(ExSearch.prototype, 'setData')
    const t = createTable({ data, columns, rowKey: 'id', features: [search()], onDiagnostic })
    t.getRowModel()
    void t.setSearch('ada')
    await settle()
    const full = () => setData.mock.calls.filter(([items]) => items.length === data.length).length
    expect(full()).toBe(1)
    const removed = data.find((u) => !u.name.startsWith('Ada')) as U
    expect(t.explainRow(removed.id).steps.length).toBeGreaterThan(0)
    expect(full()).toBe(1)
    expect(t.getRowModel().status).toBe('idle')
  })

  it('a searchFn result applied again for the same rows keeps the row model (no new arrays)', async () => {
    const data = users(10)
    const t = createTable({
      data,
      columns,
      rowKey: 'id',
      features: [
        search({
          searchFn: withSearchFn(({ rows }) => rows.slice(0, 3)),
          typing: { commitOn: 'enter' },
        }),
      ],
    })
    void t.setSearch('x')
    await t.flushSearch()
    const m = t.getRowModel()
    expect(m.rows).toHaveLength(3)
    // Typing with commitOn 'enter' changes the slice (input) only: the step re-runs on the same
    // input and hits, and returns its previous output, so the row model object is kept.
    void t.setSearch('xy')
    expect(t.getRowModel()).toBe(m)
  })
})

describe('sorting: collation ranks for string columns at n ≥ 10k (§6.4, §9.1)', () => {
  const n = 12_000
  const words = ['item 10', 'item 2', 'Item 1', 'banana', 'Äpfel', 'apfel', 'Å', 'Å', 'zeta']
  const rows = Array.from({ length: n }, (_, i) => ({
    id: i,
    s: i % 97 === 0 ? null : i % 89 === 0 ? undefined : (words[(i * 7) % words.length] as string),
  }))
  const collator = new Intl.Collator(undefined, { numeric: true })
  /** The default comparator's order: collator, missing last both ways, stable by index. */
  const reference = (desc: boolean) =>
    rows
      .map((_, i) => i)
      .sort((a, b) => {
        const x = (rows[a] as { s: string | null | undefined }).s
        const y = (rows[b] as { s: string | null | undefined }).s
        const xm = x == null
        const ym = y == null
        if (xm || ym) return xm === ym ? a - b : xm ? 1 : -1
        return (desc ? -1 : 1) * collator.compare(x, y) || a - b
      })

  it('same order as the collator comparator, both directions; reported as collation ranks', () => {
    const t = createTable({
      data: rows,
      columns: [{ key: 's' }],
      features: [sorting({ debug: true })],
      onDiagnostic,
    })
    ;(t as unknown as { toggleSort(id: string): void }).toggleSort('s')
    const all = (m: { rows: readonly { index: number }[] }) => m.rows.map((r) => r.index)
    expect(all(t.getRowModel())).toEqual(reference(false))
    expect(String(of('DK_SORT_STRATEGY')[0]?.details.reason)).toContain('collation ranks')
    ;(t as unknown as { toggleSort(id: string): void }).toggleSort('s')
    expect(all(t.getRowModel())).toEqual(reference(true))
  })

  it('multi-column sorts use the ranks too (same order)', () => {
    const data = rows.map((r) => ({ ...r, k: r.id % 3 }))
    const t = createTable({
      data,
      columns: [{ key: 's' }, { key: 'k' }],
      features: [sorting()],
    })
    ;(t as unknown as { setSorting(by: unknown): void }).setSorting([
      { id: 'k', desc: false },
      { id: 's', desc: true },
    ])
    const got = t.getRowModel().rows.map((r) => r.index)
    const ref = reference(true)
    const pos = new Map(ref.map((r, p) => [r, p]))
    const expected = data
      .map((_, i) => i)
      .sort(
        (a, b) =>
          (data[a]?.k as number) - (data[b]?.k as number) ||
          (pos.get(a) as number) - (pos.get(b) as number),
      )
    expect(got).toEqual(expected)
  })

  it("sliced: 'pending' with the previous order, then sorted (no long task)", async () => {
    fastClock()
    const t = createTable({ data: rows, columns: [{ key: 's' }], features: [sorting()] })
    const unsorted = t.getRowModel().rows.map((r) => r.index)
    ;(t as unknown as { toggleSort(id: string): void }).toggleSort('s')
    expect(t.getRowModel().status).toBe('pending')
    expect(t.getRowModel().rows.map((r) => r.index)).toEqual(unsorted)
    // Up to 2000 slices, but stop once the job is done: a timer tick is ~15.6 ms on Windows.
    for (let i = 0; i < 2000 && t.getRowModel().status === 'pending'; i++) await settle(1)
    expect(t.getRowModel().status).toBe('idle')
    expect(t.getRowModel().rows.map((r) => r.index)).toEqual(reference(false))
    // The ranks are kept per column values: the other direction sorts at once.
    ;(t as unknown as { toggleSort(id: string): void }).toggleSort('s')
    expect(t.getRowModel().status).toBe('idle')
    expect(t.getRowModel().rows.map((r) => r.index)).toEqual(reference(true))
  })

  /** `Intl.Collator` whose construction takes `ms` on a frozen clock. */
  function collatorTaking(ms: number) {
    let clock = 0
    vi.spyOn(performance, 'now').mockImplementation(() => clock)
    const Real = Intl.Collator
    let built = 0
    class Timed extends Real {
      constructor(locales?: string | string[], options?: Intl.CollatorOptions) {
        built++
        clock += ms
        super(locales, options)
      }
    }
    vi.stubGlobal('Intl', Object.assign(Object.create(Intl), { Collator: Timed }))
    return { built: () => built }
  }

  it('a slow first collator (ICU data loading) ends the first slice: the ranks run in later tasks (#130)', async () => {
    const t = createTable({ data: rows, columns: [{ key: 's' }], features: [sorting()] })
    const unsorted = t.getRowModel().rows.map((r) => r.index)
    // A page's first Intl.Collator loads ICU's collation data: ~5 ms, ~20 ms under a 4x throttle.
    const timed = collatorTaking(SLICE_MS + 1)
    ;(t as unknown as { toggleSort(id: string): void }).toggleSort('s')
    // The input's task built the collator and stopped there: no rank work on top of it.
    expect(t.getRowModel().status).toBe('pending')
    expect(timed.built()).toBe(1)
    expect(t.getRowModel().rows.map((r) => r.index)).toEqual(unsorted)
    for (let i = 0; i < 2000 && t.getRowModel().status === 'pending'; i++) await settle(1)
    expect(t.getRowModel().status).toBe('idle')
    expect(t.getRowModel().rows.map((r) => r.index)).toEqual(reference(false))
    expect(timed.built()).toBe(1)
  })

  it('a fast collator keeps a sort that fits in one slice synchronous', () => {
    const t = createTable({ data: rows, columns: [{ key: 's' }], features: [sorting()] })
    t.getRowModel()
    const timed = collatorTaking(0)
    ;(t as unknown as { toggleSort(id: string): void }).toggleSort('s')
    expect(t.getRowModel().status).toBe('idle')
    expect(t.getRowModel().rows.map((r) => r.index)).toEqual(reference(false))
    expect(timed.built()).toBe(1)
  })

  it('an unsupported locale is still reported once when the collator ends the first slice (#130)', async () => {
    const t = createTable({
      data: rows,
      columns: [{ key: 's' }],
      features: [sorting({ locale: 'xx' })],
      onDiagnostic,
    })
    t.getRowModel()
    collatorTaking(SLICE_MS + 1)
    ;(t as unknown as { toggleSort(id: string): void }).toggleSort('s')
    expect(t.getRowModel().status).toBe('pending')
    const collation = () => of('DK_ENV_FALLBACK').filter((d) => d.details.api === 'Intl.Collator')
    expect(collation()).toHaveLength(1)
    for (let i = 0; i < 2000 && t.getRowModel().status === 'pending'; i++) await settle(1)
    expect(t.getRowModel().rows.map((r) => r.index)).toEqual(reference(false))
    expect(collation()).toHaveLength(1)
  })
})

// #135: a sliced job that ended drops its iterator (its frame held the run context that started
// it); its result stays cached. Sliced tables (fast clock: every job goes async) against cold ones
// after random sequences of sorts (single and multi, string columns ranked at n ≥ 10k), searches,
// filters toggled between keystrokes and in-place row edits passed in a new array.
describe('#135: sliced jobs that ended keep their result only (randomised)', () => {
  type Q = { id: number; name: string | null; city: string; age: number }
  const NAMES = ['item 10', 'item 2', 'Item 1', 'banana', 'Äpfel', 'apfel', 'zeta', 'user 7']
  const CITY = ['Bangkok', 'Oslo', 'Paris', 'São Paulo']
  const rowsOf = (n: number, seed: number): Q[] =>
    Array.from({ length: n }, (_, i) => ({
      id: i,
      name: (i + seed) % 97 === 0 ? null : `${NAMES[(i * 7 + seed) % NAMES.length]} ${i % 13}`,
      city: CITY[(i * 3 + seed) % CITY.length] as string,
      age: (i * 7919 + seed) % 100,
    }))
  type T = {
    setSearch(q: string): Promise<unknown>
    setOptions(o: { data: readonly Q[] }): void
    setColumnFilter(id: string, filter: unknown): void
    setSorting(by: readonly { id: string; desc: boolean }[]): void
    toggleSort(id: string, o?: { multi?: boolean }): void
    getState(): { sorting: { by: readonly { id: string; desc: boolean }[] } }
    getRowModel(): { status: string; rows: readonly { index: number }[] }
  }
  const make = (data: readonly Q[]) =>
    createTable({
      data,
      rowKey: 'id',
      features: [columnFilters(), search(), sorting()],
    }) as never as T
  const ids = (t: T) => t.getRowModel().rows.map((r) => r.index)
  const idle = async (t: T) => {
    for (let i = 0; i < 4000 && t.getRowModel().status === 'pending'; i++) await settle(1)
    expect(t.getRowModel().status).toBe('idle')
  }

  it('equal to a cold table after each step', async () => {
    fastClock()
    const step = fc.oneof(
      {
        weight: 3,
        arbitrary: fc.record({
          op: fc.constant('query' as const),
          q: fc.constantFrom('', 'ite', 'item', 'item 1', 'apfl', 'banan', 'user', 'zeta'),
        }),
      },
      {
        weight: 3,
        arbitrary: fc.record({
          op: fc.constant('sort' as const),
          id: fc.constantFrom('name', 'city', 'age'),
          multi: fc.boolean(),
        }),
      },
      {
        weight: 1,
        arbitrary: fc.record({ op: fc.constant('range' as const), min: fc.constantFrom(-1, 30) }),
      },
      {
        weight: 1,
        arbitrary: fc.record({
          op: fc.constant('contains' as const),
          v: fc.constantFrom('', 'a', 'o'),
        }),
      },
      {
        weight: 1,
        arbitrary: fc.record({
          op: fc.constant('edit' as const),
          at: fc.nat({ max: 11_999 }),
          name: fc.constantFrom('apfel 3', 'item 1', 'zzz', 'Äpfel 9'),
        }),
      },
    )
    await fc.assert(
      fc.asyncProperty(
        fc.nat(50),
        fc.array(step, { minLength: 2, maxLength: 7 }),
        async (seed, steps) => {
          let data = rowsOf(12_000, seed)
          let q = ''
          let range: unknown
          let contains: unknown
          const t = make(data)
          t.getRowModel()
          for (const e of steps) {
            if (e.op === 'query') q = e.q
            else if (e.op === 'sort') t.toggleSort(e.id, e.multi ? { multi: true } : undefined)
            else if (e.op === 'range') {
              range = e.min < 0 ? undefined : { type: 'range', value: { min: e.min } }
              t.setColumnFilter('age', range)
            } else if (e.op === 'contains') {
              contains = e.v === '' ? undefined : { type: 'contains', value: e.v }
              t.setColumnFilter('city', contains)
            } else {
              Object.assign(data[e.at] as Q, { name: e.name })
              data = data.slice()
              t.setOptions({ data })
            }
            const done = t.setSearch(q)
            await idle(t)
            await done
            const c = make(data)
            if (range) c.setColumnFilter('age', range)
            if (contains) c.setColumnFilter('city', contains)
            c.setSorting(t.getState().sorting.by)
            await c.setSearch(q)
            await idle(c)
            expect(ids(t), `${e.op} "${q}" ${JSON.stringify(t.getState().sorting.by)}`).toEqual(
              ids(c),
            )
          }
        },
      ),
      { numRuns: 12 },
    )
  }, 120_000)
})
