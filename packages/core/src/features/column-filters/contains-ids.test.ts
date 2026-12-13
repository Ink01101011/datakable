import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Diagnostic } from '../../diagnostics/types'
import { PROBE, type Releasable } from '../../pipeline/release'
import { IDLE_MS } from '../../pipeline/slice'
import { createTable } from '../../table/create-table'
import { createDeferred } from '../../table/ssr'
import { columnFilters } from './index'
import { compile } from './match'

// R5 (2.3.0): a `contains` filter answers its first keystroke from one folded string per row,
// the fastest pass over cells not folded yet, and the column gets its ids (one folded string per
// distinct text, 1, 2 or 4 bytes per row) afterwards, in slices between keystrokes. Made within
// the first keystroke, the ids cost it a Map lookup per row: 10 to 17 ms at 100k rows of 20,000
// to 71,000 distinct texts where a string per row takes 5 to 8 (owner rule: no slowdown traded
// for memory). Only a column of few texts gets its ids at once (its lookups are cheap). A column
// that an estimate from the sampled cells reads as mostly distinct starts no work, and one
// counted past three quarters of its rows distinct keeps its strings.
//
// The ids are background work of the table (`Slicer.idle`): wherever the table may leave a
// timer (not when it is deferred on the server, §7.2), first slice two frames after the run that
// asked. A fast clock (every reading +100 ms) ends
// each slice at its first yield: 8,192 rows (STEP) per timer turn.

type R = { id: number; n: number; c: unknown }
type Shape = {
  ids?: Uint8Array | Uint16Array | Uint32Array
  texts: unknown[]
  to?: { r: number } | 0
  all?: boolean
}

/** A seeded PRNG (mulberry32): the runs are reproducible. */
function rng(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** The real method: the expectations fold outside the count of {@link countFolds}. */
const lower = String.prototype.toLowerCase

/** `contains` as specified (§6.1): case-insensitive, NFC, a substring of the cell. */
const fold = (s: string) => lower.call(s).normalize('NFC')
const matches = (cell: unknown, needle: string): boolean =>
  typeof cell === 'string'
    ? fold(cell).includes(fold(needle))
    : Array.isArray(cell) && cell.some((e) => matches(e, needle))

const ids = (t: { getRowModel(): { rows: readonly { original: unknown }[] } }) =>
  t.getRowModel().rows.map((r) => (r.original as R).id)

function probed(data: R[]) {
  const f = columnFilters()
  const t = createTable({ data, rowKey: 'id', features: [f], onDiagnostic() {} })
  const held = (): Shape[] =>
    ((f as Releasable)[PROBE] as () => { held: Shape[] })().held.filter(Boolean)
  return { t, held }
}

const CODE = /^DK_[A-Z0-9_]+$/

/** Counts String#toLowerCase calls (one per folded text), not those on a diagnostic's code. */
function countFolds() {
  const real = String.prototype.toLowerCase
  const count = { calls: 0 }
  vi.spyOn(String.prototype, 'toLowerCase').mockImplementation(function (this: string) {
    if (!CODE.test(String(this))) count.calls++
    return real.call(this)
  })
  return count
}

/** The folds of `act` alone (read before any expectation: chai lower-cases type names). */
const during = (count: { calls: number }, act: () => unknown) => {
  count.calls = 0
  act()
  return count.calls
}

let clock = 0
/**
 * Every slice ends at its first yield (8,192 rows): each reading of the clock is 9 ms later, past
 * a slice (8 ms) and short of the 50 ms of DK_PERF_HINT for a run.
 */
const fastClock = () =>
  vi.spyOn(performance, 'now').mockImplementation(() => {
    clock += 9
    return clock
  })

/** One timer turn (a fake timer set to 0 ms from a timer callback fires 1 ms later). */
const turn = (ms = 1) => vi.advanceTimersByTimeAsync(ms)
/** Lets the background work end. */
const settle = () => turn(60_000)

/** `rows` rows over `d` distinct texts, each cell a separate string, the texts interleaved. */
const spread = (rows: number, d: number): R[] =>
  Array.from({ length: rows }, (_, i) => ({ id: i, n: i % 100, c: `City ${(i * 7919) % d} Xy` }))

/** Rows that the background work gives their ids per step (match.ts STEP). */
const STEP = 8_192

const want = (data: R[], q: string) => data.filter((r) => matches(r.c, q)).map((r) => r.id)

beforeEach(() => {
  vi.stubGlobal('document', {})
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('contains: a string per row first, ids between keystrokes (R5)', () => {
  for (const d of [1_025, 5_000, 9_000]) {
    it(`${d.toLocaleString('en')} texts over 20,000 rows: the first keystroke folds each row and looks none up; then one string per text`, async () => {
      const data = spread(20_000, d)
      const { t, held } = probed(data)
      const count = countFolds()
      const get = vi.spyOn(Map.prototype, 'get')
      const before = get.mock.calls.length
      t.setColumnFilter('c', { type: 'contains', value: 'y 1' })
      expect(ids(t)).toEqual(want(data, 'y 1'))
      // The needle and the rows; those of the text the sample read most often share one fold.
      expect(count.calls).toBeGreaterThan(20_000 - Math.ceil(20_000 / d))
      expect(count.calls).toBeLessThanOrEqual(20_000 + 2)
      // The 1,024 sampled cells, no lookup per row (the table's own Map reads are a few).
      expect(get.mock.calls.length - before).toBeLessThan(1_024 + 100)
      expect(held()[0]?.ids).toBeUndefined()
      expect(held()[0]?.texts).toHaveLength(20_000)
      // Nothing in the task of the keystroke, nothing before two frames have passed.
      await turn(IDLE_MS - 1)
      expect(held()[0]?.to).toBeUndefined()
      count.calls = 0
      await settle()
      // The ids are made of the strings already folded: no text is folded twice.
      const made = count.calls
      expect(made).toBe(0)
      const f = held()[0] as Shape
      expect(f.ids).toBeInstanceOf(Uint16Array)
      expect(f.ids).toHaveLength(20_000)
      expect(f.texts).toHaveLength(d + 1)
      expect(new Set(f.texts).size).toBe(d + 1)
      expect(f.to).toBeUndefined()
      expect(vi.getTimerCount()).toBe(0)
      // A later keystroke folds its needle only, and asks for no more work.
      let got: number[] = []
      const folds = during(count, () => {
        t.setColumnFilter('c', { type: 'contains', value: 'ty 19' })
        got = ids(t)
      })
      expect(got).toEqual(want(data, 'ty 19'))
      expect(folds).toBe(1)
      expect(held()[0]).toBe(f)
      expect(vi.getTimerCount()).toBe(0)
    })
  }

  it('a column of few texts gets its ids within the first keystroke: one fold per text', async () => {
    const data = spread(20_000, 6)
    const { t, held } = probed(data)
    const count = countFolds()
    t.setColumnFilter('c', { type: 'contains', value: 'y 1' })
    expect(ids(t)).toEqual(want(data, 'y 1'))
    expect(count.calls).toBe(6 + 1)
    expect(held()[0]?.ids).toBeInstanceOf(Uint8Array)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('in slices of 8,192 rows; a keystroke in between reads the strings, which stay complete', async () => {
    fastClock()
    const data = spread(60_000, 5_000)
    const { t, held } = probed(data)
    const count = countFolds()
    t.setColumnFilter('c', { type: 'contains', value: 'y 1' })
    expect(ids(t)).toEqual(want(data, 'y 1'))
    const f = held()[0] as Shape
    await turn(IDLE_MS)
    expect((f.to as { r: number }).r).toBe(STEP)
    await turn()
    expect((f.to as { r: number }).r).toBe(2 * STEP)
    expect(f.ids).toBeUndefined()
    let folds = 0
    for (const q of ['ty 19', 'XY', 'zz', 'city 4']) {
      let got: number[] = []
      folds += during(count, () => {
        t.setColumnFilter('c', { type: 'contains', value: q })
        got = ids(t)
      })
      expect(got).toEqual(want(data, q))
      expect(held()[0]).toBe(f)
      expect(f.ids).toBeUndefined()
      expect(f.texts).toHaveLength(60_000)
      count.calls = 0
      await turn()
      folds += count.calls
    }
    // The needles only; one job, which went on through the keystrokes.
    expect(folds).toBe(4)
    expect((f.to as { r: number }).r).toBe(6 * STEP)
    count.calls = 0
    await settle()
    folds = count.calls
    expect(folds).toBe(0)
    expect(f.ids).toBeInstanceOf(Uint16Array)
    expect(f.texts).toHaveLength(5_001)
    let got: number[] = []
    folds = during(count, () => {
      t.setColumnFilter('c', { type: 'contains', value: 'y 1' })
      got = ids(t)
    })
    expect(got).toEqual(want(data, 'y 1'))
    expect(folds).toBe(1)
  })

  it('a pipeline run that leaves the filter as it is (a memoised step) does not stop the work', async () => {
    fastClock()
    const data = spread(8_000, 2_000)
    const { t, held } = probed(data)
    t.setColumnFilter('c', { type: 'contains', value: 'y 1' })
    t.getRowModel()
    const folds = held()[0] as Shape
    await turn(IDLE_MS)
    // A new options object with the same data: a run, the filter step served from its memo.
    const compiled = vi.spyOn(String.prototype, 'toLowerCase')
    t.setOptions({ data })
    t.getRowModel()
    expect(compiled).not.toHaveBeenCalled()
    await settle()
    expect(folds.ids).toBeInstanceOf(Uint16Array)
    expect(ids(t)).toEqual(want(data, 'y 1'))
  })

  for (const [name, off] of [
    ['cleared', (t: ReturnType<typeof probed>['t']) => t.setColumnFilter('c', undefined as never)],
    [
      "emptied ('')",
      (t: ReturnType<typeof probed>['t']) =>
        t.setColumnFilter('c', { type: 'contains', value: '' }),
    ],
    [
      'replaced by another kind',
      (t: ReturnType<typeof probed>['t']) =>
        t.setColumnFilter('c', { type: 'equals', value: 'City 1 Xy' }),
    ],
  ] as const) {
    it(`${name} while the ids are made: the work stops; typed back, it goes on from where it was`, async () => {
      fastClock()
      const data = spread(40_000, 5_000)
      const { t, held } = probed(data)
      const count = countFolds()
      t.setColumnFilter('c', { type: 'contains', value: 'y 1' })
      expect(ids(t)).toEqual(want(data, 'y 1'))
      const f = held()[0] as Shape
      await turn(IDLE_MS)
      await turn()
      off(t)
      t.getRowModel()
      // The feature lets go of the strings (weakly held from here: the next collection frees
      // them, with the ids half made).
      expect(held()).toEqual([])
      await turn(1_000)
      expect((f.to as { r: number }).r).toBe(2 * STEP)
      expect(vi.getTimerCount()).toBe(0)
      // Typed back before a collection: the same strings, no fold but the needle, and the work
      // goes on.
      let got: number[] = []
      const folds = during(count, () => {
        t.setColumnFilter('c', { type: 'contains', value: 'ty 19' })
        got = ids(t)
      })
      expect(got).toEqual(want(data, 'ty 19'))
      expect(held()[0]).toBe(f)
      expect(folds).toBe(1)
      count.calls = 0
      await turn(IDLE_MS)
      const one = count.calls
      expect((f.to as { r: number }).r).toBe(3 * STEP)
      count.calls = 0
      await settle()
      const rest = count.calls
      expect(f.ids).toBeInstanceOf(Uint16Array)
      expect(f.texts).toHaveLength(5_001)
      expect(one + rest).toBe(0)
      t.setColumnFilter('c', { type: 'contains', value: 'y 1' })
      expect(ids(t)).toEqual(want(data, 'y 1'))
    })
  }

  it('new data while the ids are made: the old work stops, the new array is folded for itself', async () => {
    fastClock()
    const data = spread(20_000, 5_000)
    const { t, held } = probed(data)
    t.setColumnFilter('c', { type: 'contains', value: 'y 1' })
    expect(ids(t)).toEqual(want(data, 'y 1'))
    const old = held()[0] as Shape
    await turn(IDLE_MS)
    // A row mutated in place, passed in a new array.
    ;(data[7] as R).c = 'Edited Xy 1'
    const next = data.slice()
    next[9] = { id: 9, n: 9, c: 'another xY 1' }
    t.setOptions({ data: next })
    expect(ids(t)).toEqual(want(next, 'y 1'))
    expect(ids(t)).toContain(7)
    expect(ids(t)).toContain(9)
    const now = held()[0] as Shape
    expect(now).not.toBe(old)
    await settle()
    expect((old.to as { r: number }).r).toBe(STEP)
    expect(old.ids).toBeUndefined()
    expect(now.ids).toBeInstanceOf(Uint16Array)
    expect(now.texts).toHaveLength(new Set(next.map((r) => r.c)).size + 1)
    expect(ids(t)).toEqual(want(next, 'y 1'))
    t.setColumnFilter('c', { type: 'contains', value: 'edited' })
    expect(ids(t)).toEqual([7])
  })

  it('destroy() while the ids are made: no slice runs afterwards, nothing is held', async () => {
    fastClock()
    const data = spread(20_000, 5_000)
    const { t, held } = probed(data)
    t.setColumnFilter('c', { type: 'contains', value: 'y 1' })
    t.getRowModel()
    const f = held()[0] as Shape
    await turn(IDLE_MS)
    t.destroy()
    expect(held()).toEqual([])
    await turn(60_000)
    expect((f.to as { r: number }).r).toBe(STEP)
    expect(f.ids).toBeUndefined()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('destroy() before the first slice: none runs', async () => {
    const data = spread(20_000, 5_000)
    const { t, held } = probed(data)
    t.setColumnFilter('c', { type: 'contains', value: 'y 1' })
    t.getRowModel()
    const f = held()[0] as Shape
    t.destroy()
    await turn(60_000)
    expect(f.to).toBeUndefined()
    expect(f.ids).toBeUndefined()
  })

  it('rows a filter in front hides get their ids too: when they arrive nothing is folded', async () => {
    const data = spread(20_000, 5_000)
    const { t, held } = probed(data)
    const count = countFolds()
    t.setColumnFilter('n', { type: 'range', value: { max: 9 } })
    t.setColumnFilter('c', { type: 'contains', value: 'y 1' })
    const shown = data.filter((r) => r.n <= 9)
    expect(ids(t)).toEqual(want(shown, 'y 1'))
    // The rows the range lets through, the needle, the sample's most frequent text.
    expect(count.calls).toBeLessThanOrEqual(shown.length + 2)
    count.calls = 0
    await settle()
    const made = count.calls
    // The background work folds the texts that no shown row holds, once each (one of them may
    // be the sample's most frequent text, folded before).
    const fresh = 5_000 - new Set(shown.map((r) => r.c)).size
    expect(made).toBeGreaterThanOrEqual(fresh - 1)
    expect(made).toBeLessThanOrEqual(fresh)
    const f = held()[0] as Shape
    expect(f.ids).toBeInstanceOf(Uint16Array)
    expect(f.texts).toHaveLength(5_001)
    const get = vi.spyOn(Map.prototype, 'get')
    const before = get.mock.calls.length
    let wider: number[] = []
    let all: number[] = []
    const folds = during(count, () => {
      t.setColumnFilter('n', { type: 'range', value: { max: 60 } })
      wider = ids(t)
      t.setColumnFilter('n', undefined as never)
      all = ids(t)
    })
    const lookups = get.mock.calls.length - before
    expect(wider).toEqual(
      want(
        data.filter((r) => r.n <= 60),
        'y 1',
      ),
    )
    expect(all).toEqual(want(data, 'y 1'))
    // The needle, once per run.
    expect(folds).toBe(2)
    expect(lookups).toBeLessThan(100)
  })

  it('the widening of the range arrives while the ids are made: folded per row, each row once', async () => {
    fastClock()
    const data = spread(20_000, 5_000)
    const { t, held } = probed(data)
    const count = countFolds()
    t.setColumnFilter('n', { type: 'range', value: { max: 9 } })
    t.setColumnFilter('c', { type: 'contains', value: 'y 1' })
    t.getRowModel()
    await turn(IDLE_MS)
    await turn()
    t.setColumnFilter('n', { type: 'range', value: { max: 60 } })
    expect(ids(t)).toEqual(
      want(
        data.filter((r) => r.n <= 60),
        'y 1',
      ),
    )
    await settle()
    t.setColumnFilter('n', undefined as never)
    expect(ids(t)).toEqual(want(data, 'y 1'))
    // At most every row once, the needle twice, the most frequent text.
    expect(count.calls).toBeLessThanOrEqual(20_000 + 4)
    expect(held()[0]?.ids).toBeInstanceOf(Uint16Array)
  })

  it('a column of distinct texts keeps its strings: no work is started', async () => {
    const data: R[] = Array.from({ length: 20_000 }, (_, i) => ({
      id: i,
      n: 0,
      c: `Mail${i}@Example.com`,
    }))
    const { t, held } = probed(data)
    t.setColumnFilter('c', { type: 'contains', value: 'l1' })
    expect(ids(t)).toEqual(want(data, 'l1'))
    expect(vi.getTimerCount()).toBe(0)
    expect(held()[0]?.to).toBe(0)
    expect(held()[0]?.ids).toBeUndefined()
  })

  for (const p of [1, 5, 20]) {
    it(`${p} % of the rows one text, the others distinct: read as mostly distinct, no work is started`, async () => {
      const data: R[] = Array.from({ length: 20_000 }, (_, i) => ({
        id: i,
        n: 0,
        c: (i * 7919) % 100 < p ? 'N/A' : `Mail${i}@Example.com`,
      }))
      const { t, held } = probed(data)
      t.setColumnFilter('c', { type: 'contains', value: 'l1' })
      expect(ids(t)).toEqual(want(data, 'l1'))
      expect(vi.getTimerCount()).toBe(0)
      expect(held()[0]?.to).toBe(0)
      await settle()
      expect(held()[0]?.ids).toBeUndefined()
      expect(held()[0]?.texts).toHaveLength(20_000)
      t.setColumnFilter('c', { type: 'contains', value: '/a' })
      expect(ids(t)).toEqual(want(data, '/a'))
    })
  }

  it('four rows in five distinct, the others from 300 values (read as repeating): the count gives up past three quarters, the strings stay', async () => {
    // The frequent values fill the estimate's "twice" count: the column is counted exactly.
    const data: R[] = Array.from({ length: 20_000 }, (_, i) => ({
      id: i,
      n: 0,
      c: (i * 7919) % 100 < 20 ? `Freq ${(i * 31) % 300} Value` : `Mail${i}@Example.com`,
    }))
    expect(new Set(data.map((r) => r.c)).size).toBeGreaterThan(0.8 * 20_000)
    const { t, held } = probed(data)
    const count = countFolds()
    t.setColumnFilter('c', { type: 'contains', value: 'l1' })
    expect(ids(t)).toEqual(want(data, 'l1'))
    const f = held()[0] as Shape
    expect(f.to).toBeUndefined()
    const set = vi.spyOn(Map.prototype, 'set')
    const before = set.mock.calls.length
    count.calls = 0
    await settle()
    const made = count.calls
    expect(f.to).toBe(0)
    expect(f.ids).toBeUndefined()
    expect(f.texts).toHaveLength(20_000)
    // It stopped in the step of 8,192 rows that passed 15,000 distinct texts, and folded
    // nothing.
    expect(set.mock.calls.length - before).toBeGreaterThanOrEqual(15_000)
    expect(set.mock.calls.length - before).toBeLessThan(15_000 + STEP)
    expect(made).toBe(0)
    // No keystroke starts it again.
    let got: number[] = []
    const folds = during(count, () => {
      t.setColumnFilter('c', { type: 'contains', value: 'freq 1' })
      got = ids(t)
    })
    expect(got).toEqual(want(data, 'freq 1'))
    expect(vi.getTimerCount()).toBe(0)
    expect(folds).toBe(1)
  })

  it('once it has given up, the job counts no further', async () => {
    // 200,000 rows, four in five distinct: the count passes 150,000 texts near row 187,500 and
    // stops in that step, 10,000 texts short of the end.
    const data: R[] = Array.from({ length: 200_000 }, (_, i) => ({
      id: i,
      n: 0,
      c: (i * 7919) % 100 < 20 ? `Freq ${(i * 31) % 300} Value` : `Mail${i}@Example.com`,
    }))
    const distinct = new Set(data.map((r) => r.c)).size
    expect(distinct).toBeGreaterThan(160_000)
    const { t, held } = probed(data)
    t.setColumnFilter('c', { type: 'contains', value: 'l1' })
    expect(t.getRowModel().filteredCount).toBe(want(data, 'l1').length)
    const set = vi.spyOn(Map.prototype, 'set')
    const before = set.mock.calls.length
    await settle()
    const sets = set.mock.calls.length - before
    expect(held()[0]?.to).toBe(0)
    expect(sets).toBeGreaterThanOrEqual(150_000)
    expect(sets).toBeLessThan(150_000 + STEP)
  })

  for (const p of [30, 45]) {
    it(`${p} % of the rows one text, the others distinct: ids (at most three quarters of the rows distinct)`, async () => {
      const data: R[] = Array.from({ length: 20_000 }, (_, i) => ({
        id: i,
        n: 0,
        c: (i * 7919) % 100 < p ? 'N/A' : `Mail${i}@Example.com`,
      }))
      const distinct = new Set(data.map((r) => r.c)).size
      const { t, held } = probed(data)
      t.setColumnFilter('c', { type: 'contains', value: 'l1' })
      expect(ids(t)).toEqual(want(data, 'l1'))
      await settle()
      expect(held()[0]?.ids).toBeInstanceOf(Uint16Array)
      expect(held()[0]?.texts).toHaveLength(distinct + 1)
      t.setColumnFilter('c', { type: 'contains', value: '/a' })
      expect(ids(t)).toEqual(want(data, '/a'))
    })
  }

  it('60 % of the rows one text: ids, though the sample reads over 64 texts', async () => {
    const data: R[] = Array.from({ length: 20_000 }, (_, i) => ({
      id: i,
      n: 0,
      c: (i * 7919) % 100 < 60 ? 'N/A' : `Mail${i}@Example.com`,
    }))
    const distinct = new Set(data.map((r) => r.c)).size
    const { t, held } = probed(data)
    const count = countFolds()
    t.setColumnFilter('c', { type: 'contains', value: 'l1' })
    expect(ids(t)).toEqual(want(data, 'l1'))
    // The rows of 'N/A' share its folded string from the start.
    expect(count.calls).toBe(distinct + 1)
    expect(held()[0]?.ids).toBeUndefined()
    await settle()
    expect(held()[0]?.ids).toBeInstanceOf(Uint16Array)
    expect(held()[0]?.texts).toHaveLength(distinct + 1)
    t.setColumnFilter('c', { type: 'contains', value: '/A' })
    expect(ids(t)).toEqual(want(data, '/A'))
  })

  it('the most frequent text is the empty one: the column gets its ids all the same', async () => {
    // (An empty text read most often was taken for "no text read twice": no ids, ever.)
    const data: R[] = Array.from({ length: 20_000 }, (_, i) => ({
      id: i,
      n: 0,
      c: (i * 7919) % 100 < 40 ? '' : `City ${(i * 31) % 3_000} Xy`,
    }))
    const distinct = new Set(data.map((r) => r.c)).size
    const { t, held } = probed(data)
    t.setColumnFilter('c', { type: 'contains', value: 'y 1' })
    expect(ids(t)).toEqual(want(data, 'y 1'))
    expect(held()[0]?.to).toBeUndefined()
    await settle()
    expect(held()[0]?.ids).toBeInstanceOf(Uint16Array)
    expect(held()[0]?.texts).toHaveLength(distinct + 1)
    for (const q of ['', 'city 29', 'XY']) {
      t.setColumnFilter('c', { type: 'contains', value: q })
      expect(ids(t)).toEqual(q ? want(data, q) : data.map((r) => r.id))
    }
  })

  it('texts that differ by case or normal form keep an id each: matched as specified', async () => {
    const data: R[] = Array.from({ length: 6_000 }, (_, i) => ({
      id: i,
      n: 0,
      c: `${i % 2 ? 'CITY' : 'city'} ${(i * 7919) % 1_500} ${i % 3 ? 'Zu\u0308rich' : 'Zürich'}`,
    }))
    const { t, held } = probed(data)
    t.setColumnFilter('c', { type: 'contains', value: 'zü' })
    expect(ids(t)).toHaveLength(6_000)
    await settle()
    expect(held()[0]?.texts).toHaveLength(new Set(data.map((r) => r.c)).size + 1)
    for (const q of ['ITY 7 ZÜ', 'city 7 zu\u0308', 'Y 14']) {
      t.setColumnFilter('c', { type: 'contains', value: q })
      expect(ids(t)).toEqual(want(data, q))
    }
  })

  it('cells that are not strings keep no id: the same matches and the same report afterwards', async () => {
    const data: R[] = spread(8_000, 2_000).map((r, i) =>
      i % 9 === 0
        ? { ...r, c: i % 2 ? null : i % 4 ? 42 : ['a', `City ${i} Xy`] }
        : i % 11 === 0
          ? { ...r, c: undefined }
          : r,
    )
    const seen: { code: string; details: unknown }[] = []
    const f = columnFilters()
    const t = createTable({
      data,
      rowKey: 'id',
      features: [f],
      onDiagnostic: (d) => seen.push({ code: d.code, details: d.details }),
    })
    const held = (): Shape[] =>
      ((f as Releasable)[PROBE] as () => { held: Shape[] })().held.filter(Boolean)
    t.setColumnFilter('c', { type: 'contains', value: 'y 1' })
    expect(ids(t)).toEqual(want(data, 'y 1'))
    const first = seen.splice(0)
    expect(first).toHaveLength(1)
    await settle()
    expect(held()[0]?.ids).toBeInstanceOf(Uint16Array)
    t.setColumnFilter('c', { type: 'contains', value: 'Y 1' })
    expect(ids(t)).toEqual(want(data, 'y 1'))
    // Reported once, counted again with the same cells (a repeated diagnostic is counted).
    expect(seen).toEqual([])
    const again = t.getDiagnostics().filter((d) => d.code === 'DK_FILTER_TYPE_MISMATCH')
    expect(again).toHaveLength(1)
    expect(again[0]?.details).toEqual((first[0] as { details: unknown }).details)
    expect(again[0]?.context.occurrences.count).toBe(2)
  })

  it('more than 255 and more than 65,535 texts: ids of two and four bytes, each width crossed in a slice', async () => {
    const data: R[] = Array.from({ length: 210_000 }, (_, i) => ({
      id: i,
      n: 0,
      c: `Wide ${i % 3 ? i % 100 : i} Text`,
    }))
    const distinct = new Set(data.map((r) => r.c)).size
    expect(distinct).toBeGreaterThan(65_536)
    const { t, held } = probed(data)
    t.setColumnFilter('c', { type: 'contains', value: 'e 12' })
    expect(t.getRowModel().filteredCount).toBe(want(data, 'e 12').length)
    await settle()
    const f = held()[0] as Shape
    expect(f.ids).toBeInstanceOf(Uint32Array)
    expect(f.texts).toHaveLength(distinct + 1)
    for (const q of ['e 12', 'Wide 99 ', 'wide 65535 t', 'wide 65536 t', 'e 209997']) {
      t.setColumnFilter('c', { type: 'contains', value: q })
      expect(ids(t)).toEqual(want(data, q))
    }
    const small = spread(3_000, 700)
    const s = probed(small)
    s.t.setColumnFilter('c', { type: 'contains', value: 'y 1' })
    s.t.getRowModel()
    await settle()
    expect(s.held()[0]?.ids).toBeInstanceOf(Uint16Array)
    expect(ids(s.t)).toEqual(want(small, 'y 1'))
  })

  it('a table deferred on the server (createDeferred, no document) keeps the strings: nothing is scheduled (§7.2)', async () => {
    vi.unstubAllGlobals()
    const data = spread(20_000, 5_000)
    const f = columnFilters()
    const t = createDeferred(() =>
      createTable({ data, rowKey: 'id', features: [f], onDiagnostic() {} }),
    )
    const held = (): Shape[] =>
      ((f as Releasable)[PROBE] as () => { held: Shape[] })().held.filter(Boolean)
    t.setColumnFilter('c', { type: 'contains', value: 'y 1' })
    expect(ids(t)).toEqual(want(data, 'y 1'))
    expect(vi.getTimerCount()).toBe(0)
    await settle()
    expect(held()[0]?.ids).toBeUndefined()
    expect(held()[0]?.to).toBeUndefined()
  })

  it('without a document and not deferred (Node): the ids are made as in the browser', async () => {
    vi.unstubAllGlobals()
    const data = spread(20_000, 5_000)
    const { t, held } = probed(data)
    t.setColumnFilter('c', { type: 'contains', value: 'y 1' })
    expect(ids(t)).toEqual(want(data, 'y 1'))
    expect(held()[0]?.ids).toBeUndefined()
    await settle()
    expect(held()[0]?.ids).toBeInstanceOf(Uint16Array)
    expect(held()[0]?.texts).toHaveLength(5_001)
    expect(ids(t)).toEqual(want(data, 'y 1'))
  })

  it('a filter set in initialState gets its ids after the first row model', async () => {
    const data = spread(20_000, 5_000)
    const f = columnFilters()
    const t = createTable({
      data,
      rowKey: 'id',
      features: [f],
      initialState: { columnFilters: { c: { type: 'contains', value: 'y 1' } } },
      onDiagnostic() {},
    })
    expect(ids(t)).toEqual(want(data, 'y 1'))
    await settle()
    const held = ((f as Releasable)[PROBE] as () => { held: Shape[] })().held
    expect(held[0]?.ids).toBeInstanceOf(Uint16Array)
    expect(ids(t)).toEqual(want(data, 'y 1'))
  })
})

/** The rows the sample reads (match.ts `begin`: MINSTD from 1, 1,024 draws). */
const sampled = (n: number) => {
  const rows = new Set<number>()
  let x = 1
  for (let i = 0; i < 1024; i++) {
    x = (x * 48_271) % 2_147_483_647
    rows.add(x % n)
  }
  return rows
}

/** The rows that a run over all `n` rows looks at (match.ts `atOnce`: 32 blocks of 64, spread). */
const looked = (n: number) => {
  const rows = new Set<number>()
  for (let j = 0, b = 0; j < Math.min(n, 2_048); j++) {
    if (n > 2_048 && !(j & 63)) b = (((n - 64) * j) / 2_048 - j) | 0
    rows.add(b + j)
  }
  return rows
}

/** The texts that the sample reads in `data` (at most 64: the column starts with ids). */
const read = (data: R[]) => {
  const texts = new Set<unknown>()
  for (const r of sampled(data.length)) {
    const c = (data[r] as R).c
    if (typeof c === 'string') texts.add(c)
  }
  return texts.size
}

/**
 * A column the sample misreads: the rows it reads hold `k` texts; the other rows hold a text of
 * their own (`pool` 0) or one of `pool` texts drawn at random.
 */
const misread = (n: number, k: number, pool: number, seed = 7): R[] => {
  const rows = sampled(n)
  const next = rng(seed)
  let j = 0
  return Array.from({ length: n }, (_, i) => ({
    id: i,
    n: i % 100,
    c: rows.has(i)
      ? `Same Text ${j++ % k} Xy`
      : pool
        ? `City ${Math.floor(next() * pool)} Xy`
        : `City ${i} Xy`,
  }))
}

// R6 S1 (2.3.0): the 1,024 sampled cells decided alone that a column gets its ids within the
// first keystroke (at most 64 texts among them). A column they misread (one text in every
// sampled row, a text of its own in every other row) then paid a Map lookup and a new id per
// row: 16.5 ms for the first keystroke at 100k rows against 9.2 in 2.2.0. Now a run over a column
// with ids that may meet rows without one (no run has read every row yet) first looks at the
// texts of its first 2,048 rows without an id (FIRST): more than 512 distinct ones (BAIL, one
// row in four), and the column gives its ids up before the run, which goes on with a string per
// row; the column then gets its ids as any other does, from the background work, offered by
// that same run. A column of up to 512 texts keeps its ids whatever the order of its rows, and
// so does one whose many texts are a tail (new in at most one row in four). The loop of the
// ids itself is untouched and a run still calls it once.
describe('contains: a run whose first rows hold too many texts gives the ids up (R6 S1)', () => {
  const BAIL = 512
  const FIRST = 2_048

  for (const k of [1, 2, 8, 64]) {
    for (const pool of [0, 1_000, 20_000]) {
      it(`the sampled rows hold ${k} text${k > 1 ? 's' : ''}, the others ${pool ? `one of ${pool.toLocaleString('en')}` : 'a text of their own'}: a string per row, no lookup per row, no text folded twice`, async () => {
        const data = misread(40_000, k, pool)
        expect(read(data)).toBe(k)
        const distinct = new Set(data.map((r) => r.c)).size
        const { t, held } = probed(data)
        const count = countFolds()
        const get = vi.spyOn(Map.prototype, 'get')
        const before = get.mock.calls.length
        t.setColumnFilter('c', { type: 'contains', value: 'y 1' })
        const got = ids(t)
        const lookups = get.mock.calls.length - before
        const first = count.calls
        expect(got).toEqual(want(data, 'y 1'))
        // The 1,024 sampled cells, no lookup per row (the table's own Map reads are a few).
        expect(lookups).toBeLessThan(1_024 + 100)
        // The needle and each row once.
        expect(first).toBe(40_000 + 1)
        const f = held()[0] as Shape
        expect(f.ids).toBeUndefined()
        expect(f.texts).toHaveLength(40_000)
        expect(new Set(f.texts).has(undefined)).toBe(false)
        // The run that gave up offers the background work itself: no second keystroke needed.
        expect(vi.getTimerCount()).toBe(1)
        count.calls = 0
        await settle()
        const later = count.calls
        // Made of the strings already folded.
        expect(later).toBe(0)
        expect(vi.getTimerCount()).toBe(0)
        expect(held()[0]).toBe(f)
        if (distinct > 0.75 * 40_000) {
          expect(f.to).toBe(0)
          expect(f.ids).toBeUndefined()
        } else {
          expect(f.ids).toBeInstanceOf(Uint16Array)
          expect(f.texts).toHaveLength(distinct + 1)
          expect(new Set(f.texts).size).toBe(distinct + 1)
        }
        for (const q of ['ty 19', 'same text 1', 'XY', 'zz']) {
          let rows: number[] = []
          const folds = during(count, () => {
            t.setColumnFilter('c', { type: 'contains', value: q })
            rows = ids(t)
          })
          expect(rows).toEqual(want(data, q))
          expect(folds).toBe(1)
        }
      })
    }
  }

  /** 96 % of the rows hold one of 10 values, 4 % one of `tail` texts; `order` places those. */
  const skewed = (n: number, tail: number, order: 'random' | 'first' | 'last' | 'sorted'): R[] => {
    const next = rng(3)
    const cells = Array.from({ length: n }, (_, i) =>
      i % 25 === 0 ? `Tail ${Math.floor(next() * tail)} Xy` : `Common ${i % 10} Xy`,
    )
    const rare = (c: string) => c.startsWith('Tail')
    const common = (c: string) => !rare(c)
    const ordered =
      order === 'sorted'
        ? cells.slice().sort()
        : order === 'first'
          ? [...cells.filter(rare), ...cells.filter(common)]
          : order === 'last'
            ? [...cells.filter(common), ...cells.filter(rare)]
            : cells
    return ordered.map((c, i) => ({ id: i, n: i % 100, c }))
  }

  for (const order of ['random', 'first', 'last', 'sorted'] as const) {
    for (const tail of [300, 500]) {
      it(`a skewed column of ${tail + 10} texts, its rare texts ${order === 'random' ? 'at random rows' : order === 'sorted' ? 'in sorted rows' : `${order}`}: the ids at once, one fold per text`, () => {
        const data = skewed(40_000, tail, order)
        const distinct = new Set(data.map((r) => r.c)).size
        expect(distinct).toBeGreaterThan(tail * 0.9)
        expect(distinct).toBeLessThanOrEqual(BAIL)
        expect(read(data)).toBeLessThanOrEqual(64)
        const { t, held } = probed(data)
        const count = countFolds()
        t.setColumnFilter('c', { type: 'contains', value: 'l 1' })
        const got = ids(t)
        const first = count.calls
        expect(got).toEqual(want(data, 'l 1'))
        expect(first).toBe(distinct + 1)
        expect(held()[0]?.ids).toBeInstanceOf(distinct > 255 ? Uint16Array : Uint8Array)
        expect(held()[0]?.texts).toHaveLength(distinct + 1)
        // No background work: nothing is left to make.
        expect(vi.getTimerCount()).toBe(0)
      })
    }
  }

  it('512 texts among the rows the look reads keep their ids at once, the 513th gives them up: the bound on both sides', () => {
    for (const d of [BAIL, BAIL + 1]) {
      // The look reads 2,048 rows spread over the run (R7 T1; it read the first 2,048):
      // those hold `d - 1` texts in turn, the first of them and every other row one text.
      const rows = sampled(20_000)
      const seen = looked(20_000)
      let j = 0
      const data: R[] = Array.from({ length: 20_000 }, (_, i) => ({
        id: i,
        n: 0,
        c: i && seen.has(i) && !rows.has(i) ? `City ${j++ % (d - 1)} Xy` : 'Same Text Xy',
      }))
      expect(new Set(data.map((r) => r.c)).size).toBe(d)
      const { t, held } = probed(data)
      const count = countFolds()
      t.setColumnFilter('c', { type: 'contains', value: 'y 1' })
      const got = ids(t)
      const first = count.calls
      expect(got).toEqual(want(data, 'y 1'))
      if (d > BAIL) {
        expect(held()[0]?.ids).toBeUndefined()
        expect(first).toBe(20_000 + 1)
        expect(vi.getTimerCount()).toBe(1)
      } else {
        expect(held()[0]?.ids).toBeInstanceOf(Uint16Array)
        expect(first).toBe(d + 1)
        expect(vi.getTimerCount()).toBe(0)
      }
      vi.restoreAllMocks()
      vi.clearAllTimers()
    }
  })

  it('texts new in one row in four keep their ids at once, in one row in three they give them up: the share on both sides', () => {
    // (The sampled rows, one in forty here, hold the common text too: with a new text in one
    // other row in four, 500 of the first 2,048 rows hold a text of their own.)
    for (const every of [4, 3]) {
      // The sampled rows and all rows but one in `every` hold one text; that one a new text.
      const rows = sampled(40_000)
      let j = 0
      const data: R[] = Array.from({ length: 40_000 }, (_, i) => ({
        id: i,
        n: 0,
        c: rows.has(i) || j++ % every ? 'Same Text Xy' : `City ${j} Xy`,
      }))
      const distinct = new Set(data.map((r) => r.c)).size
      expect(distinct).toBeGreaterThan(4_000)
      expect(read(data)).toBe(1)
      const { t, held } = probed(data)
      const count = countFolds()
      t.setColumnFilter('c', { type: 'contains', value: 'y 1' })
      const got = ids(t)
      const first = count.calls
      expect(got).toEqual(want(data, 'y 1'))
      if (every > 3) {
        expect(held()[0]?.ids).toBeInstanceOf(Uint16Array)
        expect(first).toBe(distinct + 1)
        expect(vi.getTimerCount()).toBe(0)
      } else {
        expect(held()[0]?.ids).toBeUndefined()
        expect(first).toBeGreaterThan(40_000 - FIRST)
        expect(vi.getTimerCount()).toBe(1)
      }
      vi.restoreAllMocks()
      vi.clearAllTimers()
    }
  })

  it('behind a filter in front (the run compacts its rows in place): gives up the same, the same rows, no text folded twice', async () => {
    const data = misread(40_000, 2, 0)
    const cut = (q: string, max: number) =>
      data.filter((r) => r.n <= max && matches(r.c, q)).map((r) => r.id)
    const { t, held } = probed(data)
    const count = countFolds()
    // `n` first in the state: the `contains` run reads and writes one array.
    t.setColumnFilter('n', { type: 'range', value: { max: 49 } })
    t.setColumnFilter('c', { type: 'contains', value: 'y 1' })
    const got = ids(t)
    const first = count.calls
    expect(got).toEqual(cut('y 1', 49))
    // Half the rows, each folded at most once.
    expect(first).toBeGreaterThan(20_000 - FIRST)
    expect(first).toBeLessThanOrEqual(20_000 + 1)
    const f = held()[0] as Shape
    expect(f.ids).toBeUndefined()
    // The rows read before the run gave up kept their folds: a keystroke later folds its needle.
    let rows: number[] = []
    let folds = during(count, () => {
      t.setColumnFilter('c', { type: 'contains', value: 'ty 2' })
      rows = ids(t)
    })
    expect(rows).toEqual(cut('ty 2', 49))
    expect(folds).toBe(1)
    // The other rows arrive: each folded once.
    folds = during(count, () => {
      t.setColumnFilter('n', undefined as never)
      rows = ids(t)
    })
    expect(rows).toEqual(cut('ty 2', 99))
    // (And the needle, folded by each run.)
    expect(folds).toBe(20_000 + 1)
    await settle()
    expect(f.to).toBe(0)
    t.setColumnFilter('c', { type: 'contains', value: 'same text 1' })
    expect(ids(t)).toEqual(cut('same text 1', 99))
  })

  it('a later run gives up (the first one read few rows): the ids of the earlier run become strings, no text folded twice', async () => {
    const data = misread(40_000, 1, 0)
    const cut = (q: string, max: number) =>
      data.filter((r) => r.n <= max && matches(r.c, q)).map((r) => r.id)
    const { t, held } = probed(data)
    const count = countFolds()
    // One row in a hundred first: 400 rows, at most 400 ids, which the column keeps.
    t.setColumnFilter('n', { type: 'range', value: { max: 0 } })
    t.setColumnFilter('c', { type: 'contains', value: 'y 1' })
    const got = ids(t)
    const first = count.calls
    expect(got).toEqual(cut('y 1', 0))
    const f = held()[0] as Shape
    expect(f.ids).toBeInstanceOf(Uint16Array)
    expect(first).toBeLessThanOrEqual(400 + 1)
    expect(vi.getTimerCount()).toBe(0)
    // Not every row has been read: the next run looks at its first rows again.
    expect(f.all).toBe(false)
    // Every row arrives: the run gives up and takes the 400 folds along.
    let rows: number[] = []
    const folds = during(count, () => {
      t.setColumnFilter('n', undefined as never)
      rows = ids(t)
    })
    expect(rows).toEqual(cut('y 1', 99))
    expect(held()[0]).toBe(f)
    expect(f.ids).toBeUndefined()
    expect(f.texts).toHaveLength(40_000)
    expect(new Set(f.texts).has(undefined)).toBe(false)
    // (The needle is folded by each run.)
    expect(first + folds).toBeLessThanOrEqual(40_000 + 2)
    expect(folds).toBeGreaterThan(40_000 - 400 - FIRST)
    expect(vi.getTimerCount()).toBe(1)
    await settle()
    expect(f.to).toBe(0)
    for (const q of ['ty 19', 'same', 'zz']) {
      t.setColumnFilter('c', { type: 'contains', value: q })
      expect(ids(t)).toEqual(cut(q, 99))
    }
  })

  it('rows of one text first, then a text per row: the look reads rows spread over the run and gives the ids up (R7 T2)', async () => {
    // Until R7 the look read the first 2,048 rows, here all one text: the run kept its ids and
    // paid a lookup and a new id per row (R7 at 100k rows: 19.2 ms for the first keystroke
    // against 9.5 in 2.2.0). The test pinned that. The rows spread over the run hold three
    // quarters of distinct texts: the column goes on with a string per row.
    const rows = sampled(20_000)
    const data: R[] = Array.from({ length: 20_000 }, (_, i) => ({
      id: i,
      n: 0,
      c: rows.has(i) || i < 5_000 ? 'Same Text Xy' : `City ${i} Xy`,
    }))
    const distinct = new Set(data.map((r) => r.c)).size
    expect(distinct).toBeGreaterThan(14_000)
    const { t, held } = probed(data)
    const count = countFolds()
    t.setColumnFilter('c', { type: 'contains', value: 'y 1' })
    const got = ids(t)
    const first = count.calls
    expect(got).toEqual(want(data, 'y 1'))
    // Each row once, and the needle.
    expect(first).toBe(20_000 + 1)
    const f = held()[0] as Shape
    expect(f.ids).toBeUndefined()
    expect(vi.getTimerCount()).toBe(1)
    count.calls = 0
    await settle()
    expect(count.calls).toBe(0)
    if (distinct > 0.75 * 20_000) expect(f.to).toBe(0)
    else expect(f.ids).toBeInstanceOf(Uint16Array)
    for (const q of ['ty 19', 'same', 'zz']) {
      t.setColumnFilter('c', { type: 'contains', value: q })
      expect(ids(t)).toEqual(want(data, q))
    }
  })

  it('once a run has read every row, the next runs are the loop of the ids alone: they look at no row first', async () => {
    const data = spread(20_000, 40)
    const cut = (q: string, max: number) =>
      data.filter((r) => r.n <= max && matches(r.c, q)).map((r) => r.id)
    const { t, held } = probed(data)
    /** Cell texts that a run looked at before its loop (a Set of its own). */
    const add = Set.prototype.add
    let looked = 0
    vi.spyOn(Set.prototype, 'add').mockImplementation(function (this: Set<unknown>, v: unknown) {
      if (typeof v === 'string' && v.startsWith('City ')) looked++
      return add.call(this, v)
    })
    const looks = () => {
      const n = looked
      looked = 0
      return n
    }
    // Behind a filter in front: half the rows read, the first 2,048 of them looked at.
    t.setColumnFilter('n', { type: 'range', value: { max: 49 } })
    t.setColumnFilter('c', { type: 'contains', value: 'y 1' })
    expect(ids(t)).toEqual(cut('y 1', 49))
    const f = held()[0] as Shape
    expect(f.ids).toBeInstanceOf(Uint8Array)
    expect(f.all).toBe(false)
    expect(looks()).toBe(FIRST)
    // The same rows again: they have their ids, none is looked at.
    t.setColumnFilter('c', { type: 'contains', value: 'y 2' })
    expect(ids(t)).toEqual(cut('y 2', 49))
    expect(f.all).toBe(false)
    expect(looks()).toBe(0)
    // Every row read: those without an id among the first 2,048, then no look at all.
    t.setColumnFilter('n', undefined as never)
    expect(ids(t)).toEqual(cut('y 2', 99))
    expect(f.all).toBe(true)
    expect(looks()).toBeGreaterThan(FIRST / 2 - 200)
    for (const q of ['y 1', 'city 3', 'zz']) {
      t.setColumnFilter('c', { type: 'contains', value: q })
      expect(ids(t)).toEqual(cut(q, 99))
    }
    t.setColumnFilter('n', { type: 'range', value: { max: 9 } })
    t.setColumnFilter('c', { type: 'contains', value: 'xy' })
    expect(ids(t)).toEqual(cut('xy', 9))
    expect(looks()).toBe(0)
    // A column whose ids come from the background work has every row read too.
    const many = spread(20_000, 5_000)
    const made = probed(many)
    made.t.setColumnFilter('c', { type: 'contains', value: 'y 1' })
    made.t.getRowModel()
    await settle()
    expect(made.held()[0]?.ids).toBeInstanceOf(Uint16Array)
    expect(made.held()[0]?.all).toBe(true)
    made.t.setColumnFilter('c', { type: 'contains', value: 'y 12' })
    expect(ids(made.t)).toEqual(want(many, 'y 12'))
    expect(looks()).toBe(0)
  })

  it('cells that are not strings are no texts: a column of two texts among numbers and arrays keeps its ids', () => {
    // Two cells in three are a number of their own or an array (a new object per row): more
    // than 512 distinct cells among the first 2,048 rows, two texts.
    const data: R[] = Array.from({ length: 20_000 }, (_, i) => ({
      id: i,
      n: 0,
      c: i % 3 === 0 ? `City ${i % 6} Xy` : i % 3 === 1 ? i : [`City ${i % 6} Xy`],
    }))
    const { t, held } = probed(data)
    const count = countFolds()
    t.setColumnFilter('c', { type: 'contains', value: 'y 1' })
    const got = ids(t)
    expect(got).toEqual(want(data, 'y 1'))
    expect(held()[0]?.ids).toBeInstanceOf(Uint8Array)
    expect(held()[0]?.texts).toHaveLength(2 + 1)
    expect(vi.getTimerCount()).toBe(0)
    expect(count.calls).toBeGreaterThan(0)
  })

  it('the look reads 2,048 rows and no more, also of a column that gives its ids up', () => {
    const data = misread(40_000, 1, 0)
    const add = Set.prototype.add
    let looked = 0
    vi.spyOn(Set.prototype, 'add').mockImplementation(function (this: Set<unknown>, v: unknown) {
      if (typeof v === 'string' && / Xy$/.test(v)) looked++
      return add.call(this, v)
    })
    const { t, held } = probed(data)
    t.setColumnFilter('c', { type: 'contains', value: 'y 1' })
    expect(ids(t)).toEqual(want(data, 'y 1'))
    expect(held()[0]?.ids).toBeUndefined()
    expect(looked).toBe(FIRST)
  })

  it('cells that are not strings in a run that gives up: the same matches and the same report as a cold table', () => {
    const odd = (i: number): unknown =>
      [7, true, ['x', 'City 12 Xy'], ['zz', 3], null, undefined, Number.NaN][i % 7]
    const data = misread(20_000, 1, 0).map((r) => (r.id % 13 === 5 ? { ...r, c: odd(r.id) } : r))
    const reports = (rows: R[]) => {
      const seen: Diagnostic[] = []
      const t = createTable({
        data: rows,
        rowKey: 'id',
        features: [columnFilters()],
        onDiagnostic: (d) => {
          seen.push(d)
        },
      })
      return { t, seen }
    }
    const warm = reports(data)
    for (const q of ['y 1', 'y 12', 'x']) {
      warm.t.setColumnFilter('c', { type: 'contains', value: q })
      const got = ids(warm.t)
      expect(got).toEqual(want(data, q))
      const cold = reports(data)
      cold.t.setColumnFilter('c', { type: 'contains', value: q })
      expect(ids(cold.t)).toEqual(got)
      expect(cold.seen).toHaveLength(1)
      expect(warm.seen[0]?.details).toMatchObject({
        ...(cold.seen[0]?.details as object),
      })
    }
    expect(warm.seen).toHaveLength(1)
  })
})

// R7 T1 (2.3.0): the look read the first 2,048 rows of the run. A column of a few frequent texts
// whose rare texts sit together at the start of its rows (data sorted with the free-text rows
// first) met hundreds of texts there and gave its ids up, though 3 % of its rows were rare: at
// 100k rows its first keystroke took 4.0 ms against 3.1 when it kept them, and the keystrokes
// typed before the background work ran 0.8 and 1.0 ms against 0.4, holding 4.2 MB against 1.4.
// The look now reads 2,048 rows of the run in 32 blocks of 64 spread over it, so where the rare
// rows sit does not decide: a column keeps its ids while at most about one row in four holds a
// text of its own. (Single rows evenly spaced stepped in phase with a column whose every 50th
// row is a text of its own, below.)
describe('contains: rare texts together at the start, middle or end keep the ids (R7 T1)', () => {
  /**
   * `n` rows: `rare` rows together at `at`, each a text of its own (`pool` 0) or one of `pool`
   * texts; every other row one of `k` texts.
   */
  const clustered = (
    n: number,
    rare: number,
    at: 'start' | 'middle' | 'end',
    k: number,
    pool = 0,
  ): R[] => {
    const from = at === 'start' ? 0 : at === 'middle' ? (n - rare) >> 1 : n - rare
    const next = rng(5)
    return Array.from({ length: n }, (_, i) => ({
      id: i,
      n: i % 100,
      c:
        i >= from && i < from + rare
          ? pool
            ? `Rare ${Math.floor(next() * pool)} Xy`
            : `User ${i} Xy`
          : `Common ${i % k} Xy`,
    }))
  }

  /** `two`: ids of two bytes, as the sample estimates more than 255 texts (FIX10). */
  const keeps = (data: R[], two?: boolean) => {
    expect(read(data)).toBeLessThanOrEqual(64)
    const distinct = new Set(data.map((r) => r.c)).size
    const { t, held } = probed(data)
    const count = countFolds()
    t.setColumnFilter('c', { type: 'contains', value: 'r 1' })
    const got = ids(t)
    const first = count.calls
    expect(got).toEqual(want(data, 'r 1'))
    // Each text once, and the needle.
    expect(first).toBe(distinct + 1)
    const f = held()[0] as Shape
    expect(f.ids).toBeInstanceOf((two ?? distinct > 255) ? Uint16Array : Uint8Array)
    expect(f.texts).toHaveLength(distinct + 1)
    expect(f.all).toBe(true)
    // No background work: nothing is left to make.
    expect(vi.getTimerCount()).toBe(0)
    for (const q of ['e 1', 'n 1', 'XY', 'zz']) {
      let rows: number[] = []
      const folds = during(count, () => {
        t.setColumnFilter('c', { type: 'contains', value: q })
        rows = ids(t)
      })
      expect(rows).toEqual(want(data, q))
      expect(folds).toBe(1)
    }
  }

  for (const at of ['start', 'middle', 'end'] as const) {
    for (const k of [1, 2, 8]) {
      for (const pool of [0, 240]) {
        it(`1,200 rows of ${pool ? 'one of 240 rare texts' : 'a text of their own'} together at the ${at}, the others one of ${k} text${k > 1 ? 's' : ''}: the ids at once, one fold per text`, () => {
          // 240 + k texts would fit one byte, but the sample reads most of the rare ones once,
          // as it would texts of their own: it estimates more than 255 texts and the ids start
          // at two bytes (FIX10), a byte per row more than the texts need.
          keeps(clustered(40_000, 1_200, at, k, pool), pool > 0 || undefined)
        })
      }
    }
  }

  it("R7's z3000 (100k rows, the first 3,000 a text of their own, then three statuses): the ids at once", () => {
    const st = ['Active', 'Inactive', 'Pending']
    const data: R[] = Array.from({ length: 100_000 }, (_, i) => ({
      id: i,
      n: i % 100,
      c: i < 3_000 ? `User${i}@Example.com` : (st[i % 3] as string),
    }))
    keeps(data)
  })

  it('every 50th row a text of its own over 102,400 rows (the step of evenly spaced rows): the ids at once', () => {
    const st = ['Active', 'Inactive', 'Pending']
    const data: R[] = Array.from({ length: 102_400 }, (_, i) => ({
      id: i,
      n: i % 100,
      c: i % 50 === 0 ? `User${i}@Example.com` : (st[i % 3] as string),
    }))
    keeps(data)
  })

  it('one row in five a text of its own, together at the start: the ids at once; one row in three: given up', () => {
    // (The rows the sample reads hold the frequent texts: it reads two texts.)
    for (const share of [5, 3]) {
      const n = 40_000
      const rows = sampled(n)
      const data: R[] = Array.from({ length: n }, (_, i) => ({
        id: i,
        n: 0,
        c: i < n / share && !rows.has(i) ? `User ${i} Xy` : `Common ${i % 2} Xy`,
      }))
      expect(read(data)).toBe(2)
      const { t, held } = probed(data)
      t.setColumnFilter('c', { type: 'contains', value: 'r 1' })
      expect(ids(t)).toEqual(want(data, 'r 1'))
      if (share > 3) {
        expect(held()[0]?.ids).toBeInstanceOf(Uint16Array)
        expect(vi.getTimerCount()).toBe(0)
      } else {
        expect(held()[0]?.ids).toBeUndefined()
        expect(vi.getTimerCount()).toBe(1)
      }
      vi.restoreAllMocks()
      vi.clearAllTimers()
    }
  })
})

// FIX10 (2.3.0): a column of few texts (at most 64 read by the sample) whose rare texts sit
// late in its rows met its 256th text late in the run, and its ids went from one byte to two
// there; on Node 22 (V8 12.4) the run's compiled loop was thrown away and the next keystroke
// compiled it again: 100k rows, 3,000 texts of their own in the last rows, 2.0 ms against 1.2 to
// 1.45 in 2.2.0. The sample now decides the width when it gives the ids at once: two bytes from
// the start when the texts it read once stand for more than 255 texts in the column.
describe('contains: the sample decides the width of ids made at once (FIX10)', () => {
  const made = (values: unknown[]) => {
    const c = compile({ type: 'contains', value: 'y 1' }, values)
    if (c.kind !== 'test' || !c.run) throw new Error('not a contains run')
    const f = c.keep as Shape
    const before = f.ids
    const rows = Uint32Array.from(values, (_, i) => i)
    c.run(rows, rows.length, new Uint32Array(rows.length), () => false)
    return { before, after: f.ids, f }
  }

  it('3,000 texts of their own in the last rows of 100k, the others one of three: two bytes before the run, kept', () => {
    const st = ['Active', 'Inactive', 'Pending']
    const values = Array.from({ length: 100_000 }, (_, i) =>
      i >= 97_000 ? `User${i}@Example.com Xy 1` : (st[i % 3] as string),
    )
    const { before, after, f } = made(values)
    expect(before).toBeInstanceOf(Uint16Array)
    // Not widened during the run: the same array.
    expect(after).toBe(before)
    expect(f.texts).toHaveLength(3_000 + 3 + 1)
  })

  it('240 rare texts together at the end of 40,000 rows: two bytes before the run', () => {
    const next = rng(5)
    const values = Array.from({ length: 40_000 }, (_, i) =>
      i >= 38_800 ? `Rare ${Math.floor(next() * 240)} Xy` : `Common ${i % 2} Xy`,
    )
    const { before, after } = made(values)
    expect(before).toBeInstanceOf(Uint16Array)
    expect(after).toBe(before)
  })

  it('six cities: one byte, before and after the run', () => {
    const cities = ['Bangkok', 'Paris', 'Tokyo', 'Lima', 'Oslo', 'Cairo']
    const values = Array.from({ length: 100_000 }, (_, i) => cities[i % 6] as string)
    const { before, after } = made(values)
    expect(before).toBeInstanceOf(Uint8Array)
    expect(after).toBe(before)
  })

  it('a few rare texts the sample does not read: one byte, widened by the run past 255 texts', () => {
    // 300 texts of their own in the first rows, none of them at a row the sample reads.
    const rows = sampled(40_000)
    const own: number[] = []
    for (let i = 0; own.length < 300; i++) if (!rows.has(i)) own.push(i)
    const set = new Set(own)
    const values = Array.from({ length: 40_000 }, (_, i) =>
      set.has(i) ? `User ${i} Xy` : `Common ${i % 2} Xy`,
    )
    const { before, after, f } = made(values)
    expect(before).toBeInstanceOf(Uint8Array)
    expect(after).toBeInstanceOf(Uint16Array)
    expect(f.texts).toHaveLength(300 + 2 + 1)
  })
})

// Case, accents (NFC / NFD), Greek final sigma, Turkish dotted / dotless i, ß, Thai combining
// marks, emoji, whitespace.
const POOL = [
  'Bangkok',
  'BANGKOK',
  'São Paulo',
  'São Paulo',
  'Zürich',
  'Zürich',
  'ΟΔΟΣ',
  'οδος',
  'İstanbul',
  'ıstanbul',
  'Straße',
  'STRASSE',
  'กรุงเทพมหานคร',
  'น้ำ',
  '東京',
  '🔥 hot',
  ' a ',
  '',
  '__proto__',
  'constructor',
]
const NEEDLES = [
  'a',
  'A',
  'ok',
  'são',
  'zü',
  'ος',
  'Σ',
  'i̇',
  'ı',
  'ß',
  'ss',
  'น้',
  '🔥',
  ' ',
  'zz',
  '1',
  '7 x',
  'M',
]

describe('contains: exact at every moment of the background work (R5, randomised)', () => {
  type Mode =
    | 'few'
    | 'mid'
    | 'half'
    | 'most'
    | 'distinct'
    | 'placeholder'
    | 'medium'
    | 'misread'
    | 'misreadPool'
    | 'clustered'
  const MODES: Mode[] = ['few', 'mid', 'half', 'most', 'distinct', 'placeholder', 'medium']
  // R6 S1: versions that the sample misreads (their first run gives up its ids), among others.
  const MISREAD: Mode[] = ['misread', 'misreadPool', 'misread', 'misreadPool', 'mid', 'distinct']
  // R7 T1: rare texts together at the start, middle or end of the rows (most keep their ids at
  // once, the widest blocks give them up), among others.
  const CLUSTERED: Mode[] = ['clustered', 'clustered', 'clustered', 'misread', 'few', 'distinct']

  /** One data version of `n` rows in a shape that takes ids at once, later, or never. */
  function version(next: () => number, n: number, mode: Mode): R[] {
    const pick = <T>(xs: readonly T[]) => xs[Math.floor(next() * xs.length)] as T
    const d =
      mode === 'few'
        ? 5
        : mode === 'mid'
          ? Math.ceil(n / 6)
          : mode === 'half'
            ? Math.ceil(n * (0.4 + 0.2 * next()))
            : n
    // 'misread' / 'misreadPool': the rows the sample reads hold `k` texts, the others a text of
    // their own or one of `pool` texts (more than the 512 ids a run makes before it gives up).
    const rows = mode === 'misread' || mode === 'misreadPool' ? sampled(n) : undefined
    const k = rows ? pick([1, 2, 8, 64]) : 0
    const pool = mode === 'misreadPool' ? pick([700, Math.ceil(n / 6), Math.ceil(n / 2)]) : 0
    // 'clustered': a block of rare rows at the start, middle or end, each a text of its own or
    // one of a fifth as many; every other row one of `few` texts.
    const block = mode === 'clustered' ? Math.floor(n * pick([0.03, 0.05, 0.3])) : 0
    const from = pick([0, 0, (n - block) >> 1, n - block])
    const few = pick([1, 2, 8])
    const own = next() < 0.5
    return Array.from({ length: n }, (_, i) => {
      const x = next()
      let c: unknown
      if (x < 0.01) c = pick([null, undefined, 7, ['Zürich', 'x'], [], Number.NaN])
      else if (rows?.has(i)) c = `${POOL[k % POOL.length]} same ${i % k}`
      else if (rows) c = pool ? `M ${Math.floor(next() * pool)} x` : `Mail${i} ${pick(POOL)}`
      else if (mode === 'clustered')
        c =
          i < from || i >= from + block
            ? `${POOL[i % few]} ${i % few}`
            : own
              ? `Mail${i} ${pick(POOL)}`
              : `R ${Math.floor((next() * block) / 5)} x`
      else if (mode === 'distinct') c = `Mail${i}@Example.com ${pick(POOL)}`
      else if (mode === 'placeholder') c = next() < 0.4 ? 'N/A' : `Mail${i} ${pick(POOL)}`
      else if (mode === 'medium')
        c = next() < 0.3 ? `Freq ${Math.floor(next() * 40)}` : `Mail${i} ${pick(POOL)}`
      else if (mode === 'most') c = next() < 0.7 ? pick(POOL) : `M ${Math.floor(next() * d)} x`
      else c = `${pick(POOL)} ${Math.floor(next() * d)} x`
      return { id: i, n: Math.floor(next() * 100), c }
    })
  }

  async function run(
    seed: number,
    steps: number,
    wait: (next: () => number) => Promise<void>,
    modes = MODES,
  ) {
    const next = rng(seed)
    const pick = <T>(xs: readonly T[]) => xs[Math.floor(next() * xs.length)] as T
    const n = 9_000 + Math.floor(next() * 12_000)
    let data = version(next, n, pick(modes))
    /** Steps after which a column that started with ids (the sample read few texts) had none. */
    let gaveUp = 0
    /** Steps after which such a column had its ids. */
    let kept = 0
    let filters: { c?: string; n?: number; kind?: 'equals' } = {}
    const make = () => {
      const f = columnFilters()
      const t = createTable({ data, rowKey: 'id', features: [f], onDiagnostic() {} })
      if (filters.kind) t.setColumnFilter('c', { type: 'equals', value: filters.c as string })
      else if (filters.c !== undefined)
        t.setColumnFilter('c', { type: 'contains', value: filters.c })
      if (filters.n !== undefined)
        t.setColumnFilter('n', { type: 'range', value: { max: filters.n } })
      return { f, t }
    }
    let { f, t } = make()
    const shapes = new Set<string>()
    let checks = 0
    for (let k = 0; k < steps; k++) {
      const op = next()
      if (op < 0.4) {
        filters = { ...filters, c: pick(NEEDLES) }
        delete filters.kind
        t.setColumnFilter('c', { type: 'contains', value: filters.c as string })
      } else if (op < 0.47) {
        delete filters.c
        delete filters.kind
        t.setColumnFilter('c', undefined as never)
      } else if (op < 0.53) {
        filters = { ...filters, c: '' }
        delete filters.kind
        t.setColumnFilter('c', { type: 'contains', value: '' })
      } else if (op < 0.58) {
        filters = { ...filters, c: pick(POOL), kind: 'equals' }
        t.setColumnFilter('c', { type: 'equals', value: filters.c as string })
      } else if (op < 0.7) {
        if (next() < 0.3) {
          delete filters.n
          t.setColumnFilter('n', undefined as never)
        } else {
          filters = { ...filters, n: Math.floor(next() * 100) }
          t.setColumnFilter('n', { type: 'range', value: { max: filters.n as number } })
        }
      } else if (op < 0.8) {
        // A new version in another shape.
        data = version(next, n, pick(modes))
        t.setOptions({ data })
      } else if (op < 0.9) {
        // Rows mutated in place, passed in a new array.
        for (let j = 0; j < 20; j++) {
          const row = data[Math.floor(next() * n)] as R
          row.c = next() < 0.5 ? `${pick(POOL)} ${Math.floor(next() * 50)} x` : pick(POOL)
        }
        data = data.slice()
        t.setOptions({ data })
      } else if (op < 0.94) {
        t.destroy()
        ;({ f, t } = make())
      }
      const expected = data
        .filter(
          (r) =>
            (filters.c === undefined ||
              filters.c === '' ||
              (filters.kind
                ? Array.isArray(r.c)
                  ? r.c.includes(filters.c)
                  : r.c === filters.c
                : matches(r.c, filters.c))) &&
            (filters.n === undefined || r.n <= filters.n),
        )
        .map((r) => r.id)
      expect(ids(t)).toEqual(expected)
      // Against a cold table too (the same code without history).
      if (k % 7 === 0) {
        const cold = make()
        expect(ids(cold.t)).toEqual(expected)
        cold.t.destroy()
      }
      checks++
      for (const h of ((f as Releasable)[PROBE] as () => { held: Shape[] })().held) {
        if (h) shapes.add(h.ids ? 'ids' : h.to === 0 ? 'rows' : h.to ? 'making' : 'waiting')
        if (h && !h.ids && modes !== MODES && read(data) <= 64) gaveUp++
        if (h?.ids && modes !== MODES && read(data) <= 64) kept++
      }
      await wait(next)
    }
    t.destroy()
    return { checks, shapes, gaveUp, kept }
  }

  for (const seed of [1, 2, 3, 4, 5, 6]) {
    it(`fake timers, a step of 8,192 rows per slice, seed ${seed}: as specified and as a cold table`, async () => {
      fastClock()
      const { checks, shapes } = await run(seed, 120, async (next) => {
        const x = next()
        // Nothing, one frame, the wait, one slice more, or all of it.
        if (x < 0.3) return
        if (x < 0.45) await turn(16)
        else if (x < 0.7) await turn(IDLE_MS)
        else if (x < 0.9) await turn(IDLE_MS + 1)
        else await settle()
      })
      expect(checks).toBe(120)
      // Every state was checked: ids, a string per row for good, waiting for and making ids.
      expect([...shapes].sort()).toEqual(['ids', 'making', 'rows', 'waiting'])
    })
  }

  // R6 S1: columns whose first run gives up its ids in the middle (the sample misread them),
  // then a keystroke, a clear, another kind, a filter in front, new data, rows mutated in place
  // and destroy(), before, during and after the background work that follows.
  for (const seed of [11, 12, 13, 14]) {
    it(`fake timers, versions that the sample misreads, seed ${seed}: as specified and as a cold table`, async () => {
      fastClock()
      const { checks, shapes, gaveUp } = await run(
        seed,
        120,
        async (next) => {
          const x = next()
          if (x < 0.3) return
          if (x < 0.45) await turn(16)
          else if (x < 0.7) await turn(IDLE_MS)
          else if (x < 0.9) await turn(IDLE_MS + 1)
          else await settle()
        },
        MISREAD,
      )
      expect(checks).toBe(120)
      expect([...shapes].sort()).toEqual(['ids', 'making', 'rows', 'waiting'])
      // Steps that found a column the sample read as few texts without its ids: its run gave up.
      expect(gaveUp).toBeGreaterThan(10)
    })
  }

  it('real timers, versions that the sample misreads, seeds 15 and 16: as specified and as a cold table', async () => {
    vi.useRealTimers()
    let total = 0
    for (const seed of [15, 16]) {
      const { checks, gaveUp } = await run(
        seed,
        60,
        async (next) => {
          const x = next()
          if (x < 0.4) return
          await new Promise((r) => setTimeout(r, x < 0.7 ? 0 : x < 0.9 ? IDLE_MS : 2 * IDLE_MS + 8))
        },
        MISREAD,
      )
      expect(checks).toBe(60)
      total += gaveUp
    }
    expect(total).toBeGreaterThan(10)
  })

  // R7 T1: columns whose rare texts sit together, which keep their ids at once or give them up
  // by the rows the look reads, through the same steps.
  for (const seed of [21, 22, 23]) {
    it(`fake timers, rare texts together, seed ${seed}: as specified and as a cold table`, async () => {
      fastClock()
      const { checks, shapes, gaveUp, kept } = await run(
        seed,
        120,
        async (next) => {
          const x = next()
          if (x < 0.3) return
          if (x < 0.45) await turn(16)
          else if (x < 0.7) await turn(IDLE_MS)
          else if (x < 0.9) await turn(IDLE_MS + 1)
          else await settle()
        },
        CLUSTERED,
      )
      expect(checks).toBe(120)
      expect([...shapes].sort()).toEqual(['ids', 'making', 'rows', 'waiting'])
      // Steps after which a column the sample read as few texts had its ids, and steps after
      // which one had given them up (the widest blocks).
      expect(kept).toBeGreaterThan(0)
      expect(gaveUp).toBeGreaterThan(0)
    })
  }

  it('real timers, rare texts together, seeds 24 and 25: as specified and as a cold table', async () => {
    vi.useRealTimers()
    for (const seed of [24, 25]) {
      const { checks } = await run(
        seed,
        60,
        async (next) => {
          const x = next()
          if (x < 0.4) return
          await new Promise((r) => setTimeout(r, x < 0.7 ? 0 : x < 0.9 ? IDLE_MS : 2 * IDLE_MS + 8))
        },
        CLUSTERED,
      )
      expect(checks).toBe(60)
    }
  })

  it('real timers, seeds 7 to 9: as specified and as a cold table', async () => {
    vi.useRealTimers()
    const met = new Set<string>()
    for (const seed of [7, 8, 9]) {
      const { checks, shapes } = await run(seed, 60, async (next) => {
        const x = next()
        if (x < 0.4) return
        await new Promise((r) => setTimeout(r, x < 0.7 ? 0 : x < 0.9 ? IDLE_MS : 2 * IDLE_MS + 8))
      })
      expect(checks).toBe(60)
      for (const shape of shapes) met.add(shape)
    }
    // (Half-made ids are met with real timers only when a step lands between two slices: the
    // seeded runs on fake timers above meet them every time.)
    for (const shape of ['ids', 'rows', 'waiting']) expect(met.has(shape)).toBe(true)
  })
})

// R6 S5 (2.3.0): the background work calls no user code (it reads cells already materialised),
// so only a bug in DataKable or a failed allocation makes it throw. It then ended with no report
// and was started again at every keystroke. Now the column keeps its strings for good, no work is
// started again for those cells, and development reports it once per table (`DK_INTERNAL`). The
// throw is injected in `String#includes`, which the work calls with the needle of its keystroke.
describe('contains: background work that throws (R6 S5)', () => {
  type Q = R & { d: string }
  const rows = (): Q[] =>
    spread(20_000, 5_000).map((r) => ({ ...r, d: `Town ${(r.id * 31) % 3_000} Zq` }))
  const both = (data: Q[], c: string, d: string) =>
    data.filter((r) => matches(r.c, c) && matches(r.d, d)).map((r) => r.id)
  const cold = (data: Q[], c: string, d: string) => {
    const t = createTable({ data, rowKey: 'id', features: [columnFilters()], onDiagnostic() {} })
    t.setColumnFilter('c', { type: 'contains', value: c })
    t.setColumnFilter('d', { type: 'contains', value: d })
    const out = ids(t)
    t.destroy()
    return out
  }
  /** While installed, the work of a filter whose needle is one of `needles` throws `error`. */
  const failing = (error: unknown, ...needles: string[]) => {
    const real = String.prototype.includes
    return vi.spyOn(String.prototype, 'includes').mockImplementation(function (
      this: string,
      q: string,
      at?: number,
    ) {
      if (needles.includes(q)) throw error
      return real.call(this, q, at)
    })
  }

  it("development: one DK_INTERNAL per table with the error as its cause; the columns keep their strings, no work starts again, the rows are a cold table's", async () => {
    fastClock()
    const data = rows()
    const seen: Diagnostic[] = []
    const f = columnFilters()
    const t = createTable({
      data,
      rowKey: 'id',
      features: [f],
      onDiagnostic: (d) => {
        seen.push(d)
      },
    })
    const held = (): Shape[] =>
      ((f as Releasable)[PROBE] as () => { held: Shape[] })().held.filter(Boolean)
    t.setColumnFilter('c', { type: 'contains', value: 'y 1' })
    t.setColumnFilter('d', { type: 'contains', value: 'n 2' })
    const first = ids(t)
    expect(first).toEqual(both(data, 'y 1', 'n 2'))
    // The work of both columns waits.
    expect(vi.getTimerCount()).toBe(2)
    const boom = new RangeError('Array buffer allocation failed')
    const spy = failing(boom, 'y 1', 'n 2')
    await turn(IDLE_MS)
    await turn(1_000)
    spy.mockRestore()
    expect(vi.getTimerCount()).toBe(0)
    const internal = seen.filter((d) => d.code === 'DK_INTERNAL')
    // Two jobs threw: one report for the table.
    expect(internal).toHaveLength(1)
    const d = internal[0] as Diagnostic
    expect(d.level).toBe('error')
    expect(d.where).toEqual({ kind: 'operation', op: 'pipeline:step', slot: 'columnFilters' })
    expect(d.details).toMatchObject({ op: 'pipeline:step', errorName: 'RangeError' })
    expect(d.problem).toMatch(/RangeError thrown inside DataKable code/)
    expect(d.impact).toMatch(/background work was stopped/)
    expect(d.fix.some((x) => x.includes('issues/new?'))).toBe(true)
    expect(d.context.cause).toBe(boom)
    expect(seen.map((x) => x.code)).toEqual(['DK_INTERNAL'])
    // No row model changed, none is in error.
    expect(t.getRowModel().status).toBe('idle')
    expect(ids(t)).toEqual(first)
    // The columns keep a string per row; the ids that were being made are gone.
    expect(held()).toHaveLength(2)
    for (const h of held()) {
      expect(h.ids).toBeUndefined()
      expect(h.to).toBe(0)
      expect(h.texts).toHaveLength(20_000)
    }
    // The next keystrokes start no work and match as a cold table does.
    for (const [c, e] of [
      ['y 12', 'n 2'],
      ['y 12', 'n 21'],
      ['xy', 'zq'],
      ['zz', 'n 2'],
    ] as const) {
      t.setColumnFilter('c', { type: 'contains', value: c })
      t.setColumnFilter('d', { type: 'contains', value: e })
      const got = ids(t)
      expect(got).toEqual(both(data, c, e))
      expect(got).toEqual(cold(data, c, e))
      expect(vi.getTimerCount()).toBe(0)
    }
    // Cleared and typed back while the cells are still there: no work either.
    t.setColumnFilter('c', undefined as never)
    expect(ids(t)).toEqual(data.filter((r) => matches(r.d, 'n 2')).map((r) => r.id))
    t.setColumnFilter('c', { type: 'contains', value: 'y 1' })
    expect(ids(t)).toEqual(first)
    expect(vi.getTimerCount()).toBe(0)
    await settle()
    expect(seen).toHaveLength(1)
    // New data is offered the work again: it runs to its end this time.
    const next = data.map((r) => ({ ...r }))
    t.setOptions({ data: next })
    expect(ids(t)).toEqual(first)
    expect(vi.getTimerCount()).toBe(2)
    await settle()
    expect(held()).toHaveLength(2)
    for (const h of held()) expect(h.ids).toBeInstanceOf(Uint16Array)
    t.setColumnFilter('c', { type: 'contains', value: 'y 12' })
    expect(ids(t)).toEqual(both(next, 'y 12', 'n 2'))
    expect(seen).toHaveLength(1)
    t.destroy()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a slice that throws in the middle of the work: the strings stay complete, later runs are exact', async () => {
    fastClock()
    const data = rows()
    const { t, held } = probed(data)
    t.setColumnFilter('c', { type: 'contains', value: 'y 1' })
    expect(ids(t)).toEqual(want(data, 'y 1'))
    // The first slice gives 8,192 rows their ids; the second one throws (a value that is no Error).
    await turn(IDLE_MS)
    const f = held()[0] as Shape
    expect((f.to as { r: number }).r).toBe(STEP)
    const spy = failing('boom', 'y 1')
    await turn()
    spy.mockRestore()
    expect(vi.getTimerCount()).toBe(0)
    expect(held()[0]?.to).toBe(0)
    expect(held()[0]?.ids).toBeUndefined()
    expect(new Set(held()[0]?.texts).has(undefined)).toBe(false)
    for (const q of ['y 1', 'y 12', 'city 4', 'zz']) {
      t.setColumnFilter('c', { type: 'contains', value: q })
      expect(ids(t)).toEqual(want(data, q))
      expect(vi.getTimerCount()).toBe(0)
    }
  })

  it('strict: the report reaches onDiagnostic; what strict throws for it stays in the timer turn, unhandled nowhere', async () => {
    fastClock()
    const data = rows()
    const seen: Diagnostic[] = []
    const rejected = vi.fn()
    const proc = (
      globalThis as unknown as {
        process: Record<'on' | 'off', (event: string, listener: () => void) => void>
      }
    ).process
    proc.on('unhandledRejection', rejected)
    const t = createTable({
      data,
      rowKey: 'id',
      strict: true,
      features: [columnFilters()],
      onDiagnostic: (d) => {
        seen.push(d)
      },
    })
    t.setColumnFilter('c', { type: 'contains', value: 'y 1' })
    expect(ids(t)).toEqual(want(data, 'y 1'))
    const spy = failing(new TypeError('x is not a function'), 'y 1')
    await turn(IDLE_MS)
    spy.mockRestore()
    expect(seen.map((d) => d.code)).toEqual(['DK_INTERNAL'])
    // The table goes on: no work is started again, the rows are exact.
    t.setColumnFilter('c', { type: 'contains', value: 'y 12' })
    expect(ids(t)).toEqual(want(data, 'y 12'))
    expect(vi.getTimerCount()).toBe(0)
    vi.useRealTimers()
    await new Promise((r) => setTimeout(r, 0))
    proc.off('unhandledRejection', rejected)
    expect(rejected).not.toHaveBeenCalled()
    t.destroy()
  })

  it('destroy() after the work threw, and a table made again on the same data: nothing left, nothing thrown', async () => {
    fastClock()
    const data = rows()
    const f = columnFilters()
    const seen: Diagnostic[] = []
    const make = () =>
      createTable({
        data,
        rowKey: 'id',
        features: [f],
        onDiagnostic: (d) => {
          seen.push(d)
        },
      })
    const t = make()
    t.setColumnFilter('c', { type: 'contains', value: 'y 1' })
    expect(ids(t)).toEqual(want(data, 'y 1'))
    const spy = failing(new TypeError('x is not a function'), 'y 1')
    await turn(IDLE_MS)
    spy.mockRestore()
    expect(seen.map((d) => d.code)).toEqual(['DK_INTERNAL'])
    t.destroy()
    expect(vi.getTimerCount()).toBe(0)
    expect(((f as Releasable)[PROBE] as () => { held: unknown[] })().held).toEqual([])
    await settle()
    expect(seen).toHaveLength(1)
  })
})

// R8 U2: the compiled filter asked for its background work through an accessor (`get later()`,
// read after the run). An object with an accessor cost the first keystroke of a column whose
// first 7 to 10 % of rows are rare texts 0.5 to 0.7 ms at 100k rows (10 % rare and two other
// texts: 4.4 ms against 3.7). The work is now a plain property, a function that the feature
// calls after the run.
describe('contains: the background work is a plain property, asked after the run (R8 U2)', () => {
  const later = (c: unknown) => {
    const d = Object.getOwnPropertyDescriptor(c, 'later')
    expect(d && 'value' in d && !('get' in d)).toBe(true)
    return d?.value as () => unknown
  }

  it('a string per row: the function gives the job, also when called after the run', () => {
    const values = Array.from({ length: 4_096 }, (_, i) =>
      i < 400 ? `User ${i} Xy` : `Common ${i % 2} Xy`,
    )
    const c = compile({ type: 'contains', value: 'u' }, values)
    expect(typeof later(c)).toBe('function')
    expect(typeof later(c)()).toBe('function')
  })

  it('a column with its ids: the function gives no job', () => {
    const values = Array.from({ length: 4_096 }, (_, i) => `Common ${i % 3} Xy`)
    const c = compile({ type: 'contains', value: 'u' }, values)
    expect(later(c)()).toBeUndefined()
  })

  it('a run that gives its ids up: the function, called after it, gives the job', () => {
    const values = misread(40_000, 1, 0).map((r) => r.c)
    const c = compile({ type: 'contains', value: 'y 1' }, values)
    // Before the run the column has its ids: no job yet.
    expect(later(c)()).toBeUndefined()
    if (c.kind !== 'test' || !c.run) throw new Error('not a contains run')
    const rows = Uint32Array.from(values, (_, i) => i)
    c.run(rows, rows.length, new Uint32Array(rows.length), () => false)
    expect(typeof later(c)()).toBe('function')
  })
})

// #142 (2.4.0): a column of few texts gets its ids within the first keystroke, each row's text
// looked up by content. Whatever looks it up (a `Map` in 2.3.0; a shortcut that reads a few
// characters of a long text must fall back on the whole text), the rows are those of a cold
// filter: for texts of one length that differ in a single character anywhere, for texts that
// differ only by case or normal form, for rows that share one string object, rows with a string
// of their own and both in one column, and for rows changed in place and passed in a new array.
describe('contains: few long texts, shared or a string of its own per row (#142, randomised)', () => {
  const WORDS = ['Alpha', 'bravo', 'Charlie', 'delta', 'écho', 'foxtrot', 'Golf', 'hotel', 'ınd']

  /** `k` texts of `len` characters: unrelated ones, or one text changed in one character each. */
  function texts(next: () => number, k: number, len: number, near: boolean): string[] {
    const word = () => WORDS[Math.floor(next() * WORDS.length)] as string
    const one = () => {
      let s = ''
      while (s.length < len) s += `${word()} `
      return s.slice(0, len)
    }
    const base = one()
    const out = new Set<string>()
    while (out.size < k) {
      if (!near) out.add(one())
      else {
        // The same length, the same text but for one character (also the case of one, which
        // folds to the same text: an id of its own all the same).
        const p = Math.floor(next() * len)
        const c = next() < 0.2 ? (base[p] as string).toUpperCase() : 'qxz7Ω'[Math.floor(next() * 5)]
        out.add(base.slice(0, p) + c + base.slice(p + 1))
      }
    }
    return [...out]
  }

  /** A string with the content of `s` that is another object (a cons string, or a flat one). */
  const own = (s: string, flat: boolean) =>
    flat
      ? (JSON.parse(JSON.stringify(s)) as string)
      : s.slice(0, s.length >> 1) + s.slice(s.length >> 1)

  function version(next: () => number, n: number) {
    const k = [1, 2, 7, 30, 60][Math.floor(next() * 5)] as number
    const len = [16, 18, 56, 218][Math.floor(next() * 4)] as number
    const pool = texts(next, k, len, next() < 0.6)
    /** 0: every row shares the text's string; 1: a string of its own per row; else both. */
    const share = next() < 0.3 ? 0 : next() < 0.6 ? 1 : next()
    const flat = next() < 0.5
    const cell = (): unknown => {
      const x = next()
      if (x < 0.01) return [null, undefined, 7, ['Zürich', 'x'], Number.NaN][Math.floor(next() * 5)]
      const s = pool[Math.floor(next() * pool.length)] as string
      return next() < share ? own(s, flat) : s
    }
    const data: R[] = Array.from({ length: n }, (_, i) => ({
      id: i,
      n: Math.floor(next() * 100),
      c: cell(),
    }))
    return { data, pool, cell }
  }

  /** A needle that some texts hold: a piece of one, in another case, or a character. */
  const needle = (next: () => number, pool: string[]) => {
    const s = pool[Math.floor(next() * pool.length)] as string
    const x = next()
    if (x < 0.2) return 'qxz7ω'[Math.floor(next() * 5)] as string
    const at = Math.floor(next() * (s.length - 3))
    const piece = s.slice(at, at + 1 + Math.floor(next() * 3))
    return x < 0.6 ? piece.toUpperCase() : piece
  }

  async function run(seed: number, steps: number) {
    const next = rng(seed)
    const n = 5_000 + Math.floor(next() * 4_000)
    let { data, pool, cell } = version(next, n)
    let q: string | undefined
    let max: number | undefined
    const make = () => {
      const t = createTable({ data, rowKey: 'id', features: [columnFilters()], onDiagnostic() {} })
      if (q !== undefined) t.setColumnFilter('c', { type: 'contains', value: q })
      if (max !== undefined) t.setColumnFilter('n', { type: 'range', value: { max } })
      return t
    }
    let t = make()
    let withIds = 0
    for (let k = 0; k < steps; k++) {
      const op = next()
      if (op < 0.45) {
        q = needle(next, pool)
        t.setColumnFilter('c', { type: 'contains', value: q })
      } else if (op < 0.5) {
        q = undefined
        t.setColumnFilter('c', undefined as never)
      } else if (op < 0.62) {
        max = next() < 0.3 ? undefined : Math.floor(next() * 100)
        t.setColumnFilter(
          'n',
          (max === undefined ? undefined : { type: 'range', value: { max } }) as never,
        )
      } else if (op < 0.8) {
        // Rows changed in place (another text of the column, or one new to it), in a new array.
        for (let j = 0; j < 40; j++) {
          const row = data[Math.floor(next() * n)] as R
          row.c = next() < 0.8 ? cell() : `${pool[0]}${j % 3}`
        }
        data = data.slice()
        t.setOptions({ data })
      } else if (op < 0.9) {
        ;({ data, pool, cell } = version(next, n))
        t.setOptions({ data })
      } else {
        t.destroy()
        t = make()
      }
      const expected = data
        .filter(
          (r) =>
            (q === undefined || q === '' || matches(r.c, q)) && (max === undefined || r.n <= max),
        )
        .map((r) => r.id)
      expect(ids(t)).toEqual(expected)
      if (k % 5 === 0) {
        const cold = make()
        expect(ids(cold)).toEqual(expected)
        cold.destroy()
      }
      if (q !== undefined && compiled(data, q)) withIds++
      if (next() < 0.5) await turn(IDLE_MS + 1)
    }
    t.destroy()
    return withIds
  }

  /** Whether a cold `contains` filter over the column starts with ids (few texts in the sample). */
  const compiled = (data: R[], q: string) => {
    const c = compile(
      { type: 'contains', value: q },
      data.map((r) => r.c),
    )
    return !!(c as { keep?: Shape }).keep?.ids
  }

  for (const seed of [1421, 1422, 1423, 1424, 1425, 1426]) {
    it(`seed ${seed}: as specified and as a cold table at every step`, async () => {
      fastClock()
      const withIds = await run(seed, 70)
      // The columns took their ids at once (the path of #142) at most steps.
      expect(withIds).toBeGreaterThan(20)
    })
  }

  it('60 texts of 218 characters that differ in their last character only, a string per row: one id and one fold each', () => {
    const base = 'Lorem ipsum dolor sit amet '.repeat(9).slice(0, 217)
    const pool = Array.from({ length: 60 }, (_, i) => base + String.fromCharCode(48 + i))
    const data: R[] = Array.from({ length: 12_000 }, (_, i) => ({
      id: i,
      n: i % 100,
      c: own(pool[(i * 7919) % 60] as string, i % 2 === 0),
    }))
    const { t, held } = probed(data)
    const count = countFolds()
    t.setColumnFilter('c', { type: 'contains', value: 'AMET 7' })
    expect(ids(t)).toEqual(want(data, 'amet 7'))
    // The needle and the 60 texts.
    expect(count.calls).toBe(61)
    const f = held()[0] as Shape
    expect(f.ids).toBeInstanceOf(Uint8Array)
    expect(f.texts).toHaveLength(61)
    expect(new Set(f.ids as Uint8Array).size).toBe(60)
    for (const last of ['0', 'k', 'amet ;']) {
      t.setColumnFilter('c', { type: 'contains', value: last })
      expect(ids(t)).toEqual(want(data, last))
    }
  })
})

// #143 (2.4.0): the ids of a column go from one byte per row to two at its 256th text and to four
// at its 65,536th, in the keystroke's run or in the background work, wherever the sample put the
// start. A column whose rare texts all sit in its last rows meets those texts last: the answers
// on both sides of each step, during and after it, are those of the specification and of a
// table that never filtered before.
describe('contains: exact across the widths of the ids, rare texts in the last rows (#143)', () => {
  /** 100k rows holding `texts` texts: three of them often, the others once each, last. */
  const tail = (texts: number): R[] => {
    const n = 100_000
    return Array.from({ length: n }, (_, i) => ({
      id: i,
      n: i % 100,
      c: i >= n - (texts - 3) ? `Note ${i} Xy` : `Common ${i % 3} Xy`,
    }))
  }
  const cold = (data: R[], q: string) => {
    const { t } = probed(data)
    t.setColumnFilter('c', { type: 'contains', value: q })
    const got = ids(t)
    t.destroy()
    return got
  }

  for (const [texts, bytes] of [
    [255, 1],
    [256, 2],
    [257, 2],
    [65_535, 2],
    [65_536, 4],
    [65_537, 4],
  ] as const) {
    it(`${texts.toLocaleString('en-US')} texts: every keystroke as a cold table, ids of ${bytes} byte${bytes > 1 ? 's' : ''} or wider`, async () => {
      fastClock()
      const data = tail(texts)
      expect(new Set(data.map((r) => r.c)).size).toBe(texts)
      const { t, held } = probed(data)
      const last = `note ${data.length - 1} x`
      // Before the background work, in the middle of it, and after it.
      for (const [q, wait] of [
        ['e 9', 0],
        ['e 99', 3],
        [last, 0],
        ['XY', 60_000],
        ['e 999', 0],
        [last, 0],
        ['on 2', 0],
        ['zz', 0],
      ] as const) {
        t.setColumnFilter('c', { type: 'contains', value: q })
        const got = ids(t)
        expect(got).toEqual(want(data, q))
        expect(got).toEqual(cold(data, q))
        if (wait) await turn(wait)
      }
      const f = held()[0] as Shape
      // Every text has its id, in an array wide enough for the last of them.
      expect(f.ids).toBeDefined()
      expect(f.texts).toHaveLength(texts + 1)
      expect((f.ids as Uint8Array).BYTES_PER_ELEMENT).toBeGreaterThanOrEqual(bytes)
      const at = (f.ids as Uint8Array)[data.length - 1] as number
      expect(f.texts[at]).toBe(`note ${data.length - 1} xy`)
      t.destroy()
    })
  }

  it('the rows changed in place and handed over in a new array: read again, on both sides of 256 texts', () => {
    const data = tail(255)
    const { t } = probed(data)
    t.setColumnFilter('c', { type: 'contains', value: 'e 9' })
    expect(ids(t)).toEqual(want(data, 'e 9'))
    // Two more texts, in rows that held a frequent one: 257 texts.
    ;(data[10] as R).c = 'Fresh 9 Xy'
    ;(data[11] as R).c = 'Fresh 99 Xy'
    const next = data.slice()
    t.setOptions({ data: next })
    expect(ids(t)).toEqual(want(next, 'e 9'))
    t.setColumnFilter('c', { type: 'contains', value: 'fresh 9' })
    expect(ids(t)).toEqual([10, 11])
    t.destroy()
  })
})

// #142 (2.4.0): ids made at once over a column whose sampled texts are long (more than 15
// characters on average) look a row's text up by its length and five of its characters first:
// the slot (one of 1,024) remembers the last row whose text fell in it, and that row's id is
// taken only when the two texts are equal as a whole (`===`); else the `Map` of 2.3.0 decides.
// These bind the whole-text confirmation and the edges of the characters read.
describe('contains: few long texts looked up by five characters, confirmed by the whole text (#142)', () => {
  /** The slot of match.ts `find`: the length and the characters at 0, ¼, ½, ¾ and the end. */
  const slot = (v: string) => {
    const l = v.length
    const q = l >> 2
    return (
      (((((l * 31 + v.charCodeAt(0)) * 31 + v.charCodeAt(q)) * 31 + v.charCodeAt(l >> 1)) * 31 +
        v.charCodeAt(l - 1 - q)) *
        31 +
        v.charCodeAt(l - 1)) &
      1023
    )
  }
  /** Another string object with the content of `s` (a cons string, or a flat one). */
  const own = (s: string, flat: boolean) =>
    flat
      ? (JSON.parse(JSON.stringify(s)) as string)
      : s.slice(0, s.length >> 1) + s.slice(s.length >> 1)
  const LETTERS = 'abcdefghijklmnopqrstuvwxyz'
  /** Each row's cell: text `pick(i)` of `pool`, a string of its own per row. */
  const rows = (n: number, pool: string[], pick: (i: number) => number): R[] =>
    Array.from({ length: n }, (_, i) => ({
      id: i,
      n: i % 100,
      c: own(pool[pick(i) % pool.length] as string, i % 3 === 0),
    }))
  const check = (data: R[], needles: string[]) => {
    const { t, held } = probed(data)
    for (const q of needles) {
      t.setColumnFilter('c', { type: 'contains', value: q })
      expect(ids(t)).toEqual(want(data, q))
    }
    const f = held()[0] as Shape & { long?: boolean }
    t.destroy()
    return f
  }

  it('40 texts of one length equal at the five characters read, different elsewhere: each row its own text', () => {
    // 40 characters: read at 0, 10, 20, 29 and 39. The texts differ at 3 and 13 only.
    const base = 'Status of the parcel: held at the depot.'
    expect(base).toHaveLength(40)
    const pool = Array.from(
      { length: 40 },
      (_, i) =>
        `${base.slice(0, 3)}${LETTERS[i % 26]}${base.slice(4, 13)}${LETTERS[Math.floor(i / 26)]}${base.slice(14)}`,
    )
    expect(new Set(pool).size).toBe(40)
    expect(new Set(pool.map(slot)).size).toBe(1)
    // Neighbouring rows hold different texts, so the slot always names a row of another text.
    const data = rows(6_000, pool, (i) => i * 7)
    const f = check(data, ['staq', 'tub', 'b', 'STAA', 'parcel', 'zz', 'tus of the parcel'])
    expect(f.long).toBe(true)
    expect(f.ids).toBeInstanceOf(Uint8Array)
    expect(f.texts).toHaveLength(41)
    expect(new Set(f.ids as Uint8Array).size).toBe(40)
  })

  it('texts in one slot that differ at the characters read, interleaved: as specified', () => {
    // Texts of 24 characters whose digits sit at the five characters read (0, 6, 12, 17, 23),
    // grouped by slot: three texts of each of two slots that differ there, ten of slots alone.
    const by = new Map<number, string[]>()
    for (let i = 0; i < 100_000; i++) {
      const d = String(i).padStart(5, '0')
      const s = `${d[0]}note ${d[1]}order${d[2]}item${d[3]}code ${d[4]}`
      const at = by.get(slot(s))
      if (at) at.push(s)
      else by.set(slot(s), [s])
    }
    const groups = [...by.values()]
    const pool = [
      ...groups.slice(0, 2).flatMap((g) => g.slice(0, 3)),
      ...groups.slice(2, 12).map((g) => g[0] as string),
    ]
    expect(pool.every((s) => s.length === 24)).toBe(true)
    expect(new Set(pool).size).toBe(16)
    expect(new Set(pool.map(slot)).size).toBe(12)
    const data = rows(5_000, pool, (i) => ((i * 13) % 7 === 0 ? i % 6 : i))
    const needles = pool.slice(0, 6).map((s) => s.slice(16, 24))
    const f = check(data, [...needles, '0note', 'ITEM4', 'x'])
    expect(f.long).toBe(true)
    expect(f.texts).toHaveLength(pool.length + 1)
  })

  it('texts of 0, 1, 2 and 3 characters among long ones: no character read out of range changes a row', () => {
    const short = ['', 'a', 'B', 'ab', 'Ba', 'abc', 'cab']
    const long = Array.from({ length: 10 }, (_, i) => `A long remark number ${i}, all about it`)
    const pool = [...short, ...long]
    const data = rows(4_000, pool, (i) => i * 11)
    const f = check(data, ['a', 'b', 'ab', 'ba', 'c', 'bc', 'remark number 3', 'x'])
    expect(f.long).toBe(true)
    expect(f.texts).toHaveLength(pool.length + 1)
  })

  it('rows that share one string, then rows with a string of their own, then changed in place in a new array', () => {
    const pool = Array.from(
      { length: 30 },
      (_, i) => `Remark ${i}: ${'the parcel left the depot '.repeat(1 + (i % 4))}`,
    )
    const n = 9_000
    const data: R[] = Array.from({ length: n }, (_, i) => {
      const s = pool[(i * 7) % 30] as string
      // The first third shares the strings of the pool, the second has a string of its own per
      // row, the last third switches between the two from row to row.
      const shared = i < n / 3 || (i >= (2 * n) / 3 && i % 2 === 0)
      return { id: i, n: i % 100, c: shared ? s : own(s, i % 4 === 1) }
    })
    const { t, held } = probed(data)
    for (const q of ['remark 1', 'remark 2:', 'depot the', 'x']) {
      t.setColumnFilter('c', { type: 'contains', value: q })
      expect(ids(t)).toEqual(want(data, q))
    }
    expect((held()[0] as Shape & { long?: boolean }).long).toBe(true)
    // Rows changed in place to another text of the column or a new one, in a new array: the
    // slots of the new column start empty, the rows are read again.
    for (let j = 0; j < 300; j++) {
      const row = data[(j * 29) % n] as R
      row.c = j % 3 ? own(pool[(j * 11) % 30] as string, j % 2 === 0) : `Remark ${j} is new here`
    }
    const next = data.slice()
    t.setOptions({ data: next })
    for (const q of ['remark 1', 'is new', 'remark 2', 'x']) {
      t.setColumnFilter('c', { type: 'contains', value: q })
      expect(ids(t)).toEqual(want(next, q))
      const { t: cold } = probed(next)
      cold.setColumnFilter('c', { type: 'contains', value: q })
      expect(ids(cold)).toEqual(want(next, q))
      cold.destroy()
    }
    t.destroy()
  })

  it('short texts (15 characters or fewer on average) are looked up as in 2.3.0', () => {
    const f = check(spread(5_000, 40), ['city 1', 'xy'])
    expect(f.ids).toBeDefined()
    expect(f.long).toBe(false)
  })

  // FIX1 (R1 F2): the slots and `find` are made only for a column of long texts. A run over a
  // column of short texts makes neither (2.4.0 before this made a 4 KB array and a closure per
  // run there too: six cities, the second keystroke, is the shape the review measured).
  it('a run over short texts makes no slots; a run over long texts does', () => {
    const Real = Uint32Array
    let slots = 0
    class Counting extends Real {
      // biome-ignore lint/suspicious/noExplicitAny: the constructor's overloads, forwarded as they are
      constructor(...a: any[]) {
        // @ts-expect-error the overloads of the typed-array constructor, forwarded
        super(...a)
        if (a[0] === 1024) slots++
      }
      static override [Symbol.hasInstance](x: unknown) {
        return x instanceof Real
      }
    }
    const runs = (data: R[], needles: string[]) => {
      const { t, held } = probed(data)
      vi.stubGlobal('Uint32Array', Counting)
      const made: number[] = []
      for (const q of needles) {
        const before = slots
        t.setColumnFilter('c', { type: 'contains', value: q })
        made.push(slots - before)
        expect(ids(t)).toEqual(want(data, q))
      }
      vi.stubGlobal('Uint32Array', Real)
      const f = held()[0] as Shape & { long?: boolean }
      t.destroy()
      return { made, long: f.long }
    }
    const short = runs(spread(5_000, 6), ['c', 'ci', 'city 1'])
    expect(short.long).toBe(false)
    expect(short.made).toEqual([0, 0, 0])
    const pool = Array.from({ length: 6 }, (_, i) => `A long remark number ${i}, all about it`)
    const long = runs(
      Array.from({ length: 5_000 }, (_, i) => ({ id: i, n: i % 100, c: `${pool[i % 6]}` })),
      ['a', 'al', 'remark number 3'],
    )
    expect(long.long).toBe(true)
    expect(long.made[0]).toBe(1)
  })
})
