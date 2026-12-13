import { describe, expect, it } from 'vitest'
import { PROBE, type Releasable } from '../../pipeline/release'
import { createTable } from '../../table/create-table'
import { columnFilters } from './index'

// R2 N4 / N5 (2.3.0): what a `contains` filter keeps, measured at 100k rows (core-memory project:
// its own forked worker with --expose-gc). N4: one folded string per distinct cell text did not
// degrade gradually (0.94 MB at 1,024 distinct texts, 3.39 MB at 1,025). N5: a cleared filter kept
// its folded cells (+1.55 MB at the end of the #135 (a) scenario).
//
// R3 M4: FIX2 freed a cleared filter's folded cells at once, and typing the filter back folded
// 100k cells again (7.5 ms). They are now held weakly while the filter is off: a full collection
// frees them, and until then the filter finds them. A WeakRef keeps its target to the end of the
// task that made it, so every reading here is taken in a later task than the scenario (`kept`
// waits for a timer; it read in the same task before). In a browser the two are always apart: a
// filter is set in one event and cleared in another.
//
// R5: a column that is not of few texts answers its first keystroke from a string per row and
// gets its ids as background work of the table. A reading waits for that work to end (`made`):
// it is what the table keeps once it has settled.
type Mem = { heapUsed: number; arrayBuffers: number }
const { process, gc } = globalThis as unknown as {
  process: { memoryUsage(): Mem }
  gc?: () => void
}
if (typeof gc !== 'function') throw new Error('contains.gc.test.ts needs --expose-gc (core-memory)')

const sleeper = new Int32Array(new SharedArrayBuffer(4))

/**
 * JS heap + typed-array backing stores, after GCs until the array buffers stop changing, then
 * confirmed after a 25 ms pause (budgets/measure.ts `fullGc`, R5 Q5: on a busy machine V8
 * releases a dead backing store late, through six to eight collections in a row; with the whole
 * suite running alongside, a dead `Uint16Array` of a warm table was in a baseline here once in
 * about ten runs, and 1,024 texts read 1.68 MB instead of 1.87).
 */
function used(): number {
  let last: Mem | undefined
  let confirming = false
  for (let i = 1; i <= 14; i++) {
    gc?.()
    const m = process.memoryUsage()
    if (i >= 4 && last && m.arrayBuffers === last.arrayBuffers) {
      if (confirming) return m.heapUsed + m.arrayBuffers
      Atomics.wait(sleeper, 0, 0, 25)
      confirming = true
    } else confirming = false
    last = m
  }
  const m = last as Mem
  return m.heapUsed + m.arrayBuffers
}

const MB = 1024 * 1024
const N = 100_000
type R = { id: number; c: string }

/**
 * 100k rows over `d` mixed-case texts (folding makes a new string), in a spread order. The texts
 * are internalized first (a property key): folding a concatenated string flattens it, 8 bytes more
 * per text that would be read as the table's. (A `Map` key did that on Node 26 only: V8 12.4, in
 * Node 22, hashes a concatenated key as it is, and a cleared filter over 100k texts read 0.78 MB
 * more there, the data's growth. A property key internalizes the text from Node 20 on.)
 */
function rows(d: number): R[] {
  const texts = Array.from({ length: d }, (_, i) => `City ${i} XyXyXyXyXy`)
  const flat: Record<string, number> = {}
  for (const s of texts) flat[s] = 1
  return Array.from({ length: N }, (_, i) => ({ id: i, c: texts[(i * 7919) % d] as string }))
}

const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

/** The folded cells a feature holds: with ids, or a string per row for good (`to: 0`). */
type Held = { ids?: unknown; to?: unknown } | undefined
const filters = new WeakMap<object, Releasable>()

const table = (data: R[]) => {
  const f = columnFilters()
  const t = createTable({
    data,
    rowKey: 'id',
    columns: [{ key: 'id' }, { key: 'c' }],
    features: [f],
    onDiagnostic() {},
  })
  filters.set(t, f as Releasable)
  return t
}

/** Waits until the ids of the table's `contains` columns are made, or given up (R5). */
async function made(t: object): Promise<void> {
  const held = () => ((filters.get(t) as Releasable)[PROBE] as () => { held: Held[] })().held
  for (let turns = 0; held().some((h) => h && !h.ids && h.to !== 0); turns++) {
    if (turns > 2_000) throw new Error('the ids were not made')
    await nextTask()
  }
}

/**
 * MB kept by a table of `data` after `act` (the table alive), with the table's hits and the
 * table. `act` runs once first on a throwaway table of `warm` (code compiled, lazily built state
 * such as a first diagnostic's catalog): the reading is what the table keeps (owner decision on
 * R2 N2). Read in the task after the one that ran `act` (R3 M4, above).
 */
async function kept(
  data: R[],
  warm: R[],
  act: (t: ReturnType<typeof table>) => void | Promise<void>,
): Promise<{ mb: number; hits: number; t: ReturnType<typeof table> }> {
  for (let k = 0; k < 2; k++) {
    const t = table(warm)
    t.getRowModel()
    await act(t)
    t.getRowModel()
    // R5: its background work has run too, and none is left (a job keeps its table's data).
    await made(t)
    t.destroy()
  }
  await nextTask()
  const before = used()
  const t = table(data)
  t.getRowModel()
  await act(t)
  const hits = t.getRowModel().filteredCount
  await made(t)
  await nextTask()
  const mb = (used() - before) / MB
  expect(t.getData()).toBe(data)
  return { mb, hits, t }
}

/** A diagnostic code, as its docs link lower-cases it. */
const CODE = /^DK_[A-Z0-9_]+$/

/**
 * Counts String#toLowerCase calls (one per folded text) while `run` runs; not those on a
 * diagnostic's code (a slow run reports DK_PERF_HINT, whose docs link lower-cases the code). A
 * code only (R4 P5): a cell text that starts with "DK_" is counted.
 */
function folds(run: () => void): number {
  const real = String.prototype.toLowerCase
  let calls = 0
  String.prototype.toLowerCase = function (this: string) {
    if (!CODE.test(String(this))) calls++
    return real.call(this)
  }
  try {
    run()
  } finally {
    String.prototype.toLowerCase = real
  }
  return calls
}

describe('contains memory at 100k rows (R2 N4, N5)', () => {
  it('the folded strings are shared past 1,024 distinct texts (no cliff)', async () => {
    const mb: Record<number, number> = {}
    // (1,024 first: the first reading of a file carries 0.38 MB that a later one does not.)
    for (const d of [1_024, 6, 1_025, 5_000, 25_000, 50_000, N]) {
      const data = rows(d)
      const r = await kept(data, rows(d), (t) =>
        t.setColumnFilter('c', { type: 'contains', value: 'y 1' }),
      )
      mb[d] = r.mb
      expect(r.hits).toBe(data.filter((x) => x.c.toLowerCase().includes('y 1')).length)
      console.info(`[R2 N4] contains, ${d} distinct texts: ${r.mb.toFixed(2)} MB`)
    }
    // The distinct column keeps a folded string per row: the control that the reading sees them.
    expect(mb[N] as number).toBeGreaterThan((mb[1_024] as number) + 1.5)
    expect(mb[1_025] as number).toBeLessThan((mb[1_024] as number) + 0.1)
    expect(mb[5_000] as number).toBeLessThan((mb[1_024] as number) + 0.5)
    // R3: an id per row, not a pointer per row: one byte up to 255 texts, two beyond, and ids up
    // to 65,535 texts (a column of 25,000 kept a string per row, as the distinct one does).
    expect(mb[6] as number).toBeLessThan((mb[1_025] as number) - 0.05)
    expect(mb[25_000] as number).toBeLessThan((mb[N] as number) - 1.5)
    // R4 P2: 50,000 texts, each in two rows, had ids here ("less than the distinct column -
    // 1.5"), then kept a string per row: with ids made within the first keystroke, that
    // keystroke took 15.4 ms against 9.9 (owner rule: speed is not traded for memory). R5: the
    // ids are made after the first keystroke, up to three quarters of the rows distinct, so the
    // column has them again and this line reads as it first did.
    expect(mb[50_000] as number).toBeLessThan((mb[N] as number) - 1.5)
  })

  it('a cleared contains filter keeps no more than a cleared equals filter', async () => {
    const data = rows(N)
    const containsCleared = (t: ReturnType<typeof table>) => {
      t.setColumnFilter('c', { type: 'contains', value: 'y 1' })
      t.getRowModel()
      t.setColumnFilter('c', undefined as never)
    }
    // `equals` reads the same column values (kept by the column cache) and folds nothing.
    const equalsCleared = (t: ReturnType<typeof table>) => {
      t.setColumnFilter('c', { type: 'equals', value: 'City 1 XyXyXyXyXy' })
      t.getRowModel()
      t.setColumnFilter('c', undefined as never)
    }
    // equals, contains, equals: the first reading of a file carries 0.38 MB that a later one does
    // not, whichever scenario it is (an order effect of the harness, not a table's state).
    const e1 = await kept(data, rows(N), equalsCleared)
    const c = await kept(data, rows(N), containsCleared)
    const e2 = await kept(data, rows(N), equalsCleared)
    console.info(
      `[R2 N5] cleared equals ${e1.mb.toFixed(2)} MB, cleared contains ${c.mb.toFixed(2)} MB, ` +
        `cleared equals ${e2.mb.toFixed(2)} MB`,
    )
    expect(c.hits).toBe(N)
    expect(c.mb).toBeLessThan(Math.min(e1.mb, e2.mb) + 0.1)
    // They were collected, not merely uncounted: the filter typed back folds every cell again,
    // and matches the same rows.
    const again = folds(() => {
      c.t.setColumnFilter('c', { type: 'contains', value: 'y 1' })
      expect(c.t.getRowModel().filteredCount).toBe(
        data.filter((x) => x.c.toLowerCase().includes('y 1')).length,
      )
    })
    expect(again).toBeGreaterThanOrEqual(N + 1)
  })

  it('cleared, replaced or emptied, a repeating column: ids kept only for an empty value (R3 M4)', async () => {
    // 5,000 texts: two bytes per row and 5,000 folded strings while the filter is on.
    const data = rows(5_000)
    const want = data.filter((x) => x.c.toLowerCase().includes('y 1')).length
    const on = { type: 'contains', value: 'y 1' } as const
    const set = (t: ReturnType<typeof table>, f: unknown) => {
      t.setColumnFilter('c', f as never)
      t.getRowModel()
    }
    const equalsCleared = (t: ReturnType<typeof table>) => {
      set(t, { type: 'equals', value: 'City 1 XyXyXyXyXy' })
      set(t, undefined)
    }
    // Twice: the first reading of a file carries 0.38 MB that a later one does not (every row's
    // index, one array per data array, shared by its tables). #135: it is held weakly, by the
    // tables that show every row, so the first table stays alive to the end: collected, it would
    // take the array with it, and `base` would carry a new one.
    const first = await kept(data, rows(5_000), equalsCleared)
    const base = await kept(data, rows(5_000), equalsCleared)
    // R5: each once the ids are made (a filter emptied before that lets go of its strings per
    // row, as the next test has it).
    const cleared = await kept(data, rows(5_000), async (t) => {
      set(t, on)
      await made(t)
      set(t, undefined)
    })
    const replaced = await kept(data, rows(5_000), async (t) => {
      set(t, on)
      await made(t)
      set(t, { type: 'equals', value: 'City 1 XyXyXyXyXy' })
      set(t, undefined)
    })
    const emptied = await kept(data, rows(5_000), async (t) => {
      set(t, on)
      await made(t)
      set(t, { type: 'contains', value: '' })
    })
    console.info(
      `[R3 M4] 5,000 texts: cleared equals ${base.mb.toFixed(2)} MB, cleared contains ` +
        `${cleared.mb.toFixed(2)} MB, replaced ${replaced.mb.toFixed(2)} MB, ` +
        `emptied ${emptied.mb.toFixed(2)} MB`,
    )
    expect(cleared.mb).toBeLessThan(base.mb + 0.1)
    expect(replaced.mb).toBeLessThan(base.mb + 0.1)
    // An empty value keeps the ids (0.19 MB) and their strings: typing back folds nothing, even
    // after the collections of the reading above.
    expect(emptied.mb).toBeLessThan(base.mb + 0.7)
    expect(emptied.mb).toBeGreaterThan(base.mb + 0.15)
    for (const [r, least] of [
      [emptied, 1],
      [cleared, 5_000 + 1],
      [replaced, 5_000 + 1],
    ] as const) {
      const again = folds(() => {
        set(r.t, on)
        expect(r.t.getRowModel().filteredCount).toBe(want)
      })
      if (least === 1) expect(again).toBe(1)
      else expect(again).toBeGreaterThanOrEqual(least)
    }
    expect(first.t.getData()).toBe(data)
    // Typed back, `cleared` and `replaced` have a string per row again and background work to
    // make their ids, which keeps each table and its data until it ends. Not left to the next
    // test: their 10 MB were let go during its readings (40 ms into it here; on a slow CI runner
    // during its baseline reading, which then read -10.21 MB).
    for (const r of [base, cleared, replaced, emptied]) r.t.destroy()
  })

  it('cleared before its ids are made, or its table destroyed: nothing keeps the strings, at once (R5)', async () => {
    // 5,000 texts: a string per row first, the ids 32 ms later at the earliest. The readings
    // are taken one timer turn after the filter is cleared or the table destroyed, while the
    // timer of the background work is still to fire.
    const equalsCleared = (t: ReturnType<typeof table>) => {
      t.setColumnFilter('c', { type: 'equals', value: 'City 1 XyXyXyXyXy' })
      t.getRowModel()
      t.setColumnFilter('c', undefined as never)
    }
    const once = async (act: (t: ReturnType<typeof table>) => void) => {
      const data = rows(5_000)
      await nextTask()
      const before = used()
      const t = table(data)
      t.getRowModel()
      act(t)
      t.getRowModel()
      await nextTask()
      const mb = (used() - before) / MB
      expect(t.getData()).toBe(data)
      // (Nothing of this table is left for the next reading's baseline.)
      t.destroy()
      return mb
    }
    const on = (t: ReturnType<typeof table>) => {
      t.setColumnFilter('c', { type: 'contains', value: 'y 1' })
      t.getRowModel()
    }
    await once(equalsCleared)
    const base = await once(equalsCleared)
    const kept = await once(on)
    const cleared = await once((t) => {
      on(t)
      t.setColumnFilter('c', undefined as never)
    })
    const replaced = await once((t) => {
      on(t)
      t.setColumnFilter('c', { type: 'equals', value: 'City 1 XyXyXyXyXy' })
      t.getRowModel()
      t.setColumnFilter('c', undefined as never)
    })
    const emptied = await once((t) => {
      on(t)
      t.setColumnFilter('c', { type: 'contains', value: '' })
    })
    const destroyed = await once((t) => {
      on(t)
      t.destroy()
    })
    console.info(
      `[R5] 5,000 texts, before the ids are made: kept ${kept.toFixed(2)} MB, cleared equals ` +
        `${base.toFixed(2)} MB, cleared ${cleared.toFixed(2)} MB, replaced ${replaced.toFixed(2)} MB, ` +
        `emptied ${emptied.toFixed(2)} MB, destroyed ${destroyed.toFixed(2)} MB`,
    )
    // The control: with the filter on, the strings per row are there (the ids are not made yet).
    expect(kept).toBeGreaterThan(base + 3)
    for (const mb of [cleared, replaced, emptied]) expect(mb).toBeLessThan(base + 0.1)
    // A destroyed table keeps no column values either.
    expect(destroyed).toBeLessThan(base + 0.1)
  })

  it('a table destroyed before its ids are made is collected with its data, at once (R5)', async () => {
    // The background work waits on a timer; nothing reachable from that timer keeps the table.
    const made = () => {
      const data = rows(5_000)
      const t = table(data)
      t.setColumnFilter('c', { type: 'contains', value: 'y 1' })
      expect(t.getRowModel().filteredCount).toBeGreaterThan(0)
      t.destroy()
      return [new WeakRef(data), new WeakRef(t)] as const
    }
    const [data, t] = made()
    // One timer turn (a WeakRef keeps its target to the end of its task): the 32 ms of the
    // work's timer have not passed.
    await nextTask()
    used()
    expect(data.deref()).toBeUndefined()
    expect(t.deref()).toBeUndefined()
  })

  it('an empty value lets go of strings kept per row (a column of distinct texts)', async () => {
    const data = rows(N)
    const equalsCleared = (t: ReturnType<typeof table>) => {
      t.setColumnFilter('c', { type: 'equals', value: 'City 1 XyXyXyXyXy' })
      t.getRowModel()
      t.setColumnFilter('c', undefined as never)
    }
    await kept(data, rows(N), equalsCleared)
    const base = await kept(data, rows(N), equalsCleared)
    const emptied = await kept(data, rows(N), (t) => {
      t.setColumnFilter('c', { type: 'contains', value: 'y 1' })
      t.getRowModel()
      t.setColumnFilter('c', { type: 'contains', value: '' })
    })
    console.info(
      `[R3 M4] distinct texts: cleared equals ${base.mb.toFixed(2)} MB, emptied contains ` +
        `${emptied.mb.toFixed(2)} MB`,
    )
    expect(emptied.hits).toBe(N)
    expect(emptied.mb).toBeLessThan(base.mb + 0.1)
  })

  it('randomised set / clear / empty / replace with collections in between: as a cold table', async () => {
    // Folded cells that were collected are folded again, those that were not are found: either
    // way the rows of a table that never saw the earlier steps.
    let seed = 2308
    const next = () => {
      seed = (seed + 0x6d2b79f5) >>> 0
      let t = seed
      t = Math.imul(t ^ (t >>> 15), t | 1)
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
    const pick = <X>(xs: readonly X[]) => xs[Math.floor(next() * xs.length)] as X
    type Q = { id: number; c: unknown; d: unknown }
    const POOL = [
      'Bangkok',
      'BANGKOK',
      'São Paulo',
      'São Paulo',
      'Zürich',
      'İstanbul',
      'Straße',
      'น้ำ',
    ]
    const both = (rows: Q[]) =>
      createTable({ data: rows, rowKey: 'id', features: [columnFilters()], onDiagnostic() {} })
    const ids = (t: ReturnType<typeof both>) => t.getRowModel().rows.map((r) => r.original.id)
    let checks = 0
    let collected = 0
    for (let run = 0; run < 4; run++) {
      // `c`: a few texts (ids); `d`: a text per row (a string per row).
      let rows: Q[] = Array.from({ length: 3_000 + Math.floor(next() * 3_000) }, (_, i) => ({
        id: i,
        c: next() < 0.05 ? null : pick(POOL),
        d: next() < 0.05 ? [pick(POOL), 7] : `${pick(POOL)} ${i}`,
      }))
      const t = both(rows)
      for (let step = 0; step < 24; step++) {
        const col = next() < 0.5 ? 'c' : 'd'
        const op = next()
        if (op < 0.4) {
          t.setColumnFilter(col, {
            type: 'contains',
            value: pick(['a', 'ban', 'são', 'ß', 'i̇', 'น้', '1']),
          })
        } else if (op < 0.6) t.setColumnFilter(col, undefined as never)
        else if (op < 0.7) t.setColumnFilter(col, { type: 'equals', value: pick(POOL) })
        else if (op < 0.85) t.setColumnFilter(col, { type: 'contains', value: '' })
        else {
          // Rows mutated in place, in a new array.
          rows = rows.slice()
          ;(rows[Math.floor(next() * rows.length)] as Q)[col] = pick(POOL)
          t.setOptions({ data: rows })
        }
        const got = ids(t)
        // R5: now and then the background work has time to give `c` or `d` its ids.
        if (next() < 0.25) await new Promise((resolve) => setTimeout(resolve, 40))
        if (next() < 0.5) {
          await nextTask()
          gc?.()
          collected++
        }
        const state = (t.getState() as { columnFilters: Record<string, unknown> }).columnFilters
        const cold = both(rows)
        for (const [k, f] of Object.entries(state)) cold.setColumnFilter(k as 'c', f as never)
        expect(got).toEqual(ids(cold))
        expect(ids(t)).toEqual(got)
        checks++
      }
    }
    expect(checks).toBe(96)
    expect(collected).toBeGreaterThan(30)
  })
})
