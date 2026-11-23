import { afterEach, describe, expect, it, vi } from 'vitest'
import { PROBE, type Releasable } from '../../pipeline/release'
import { createTable } from '../../table/create-table'
import { columnFilters } from './index'

// #135: a `contains` filter keeps the folded text of each cell (lower case, NFC) so that typing
// folds each cell once. Equal cell texts share one folded string (it was one per row: 2.3 MB at
// 100k rows of six cities); the matches are the same.
//
// R3 (2.3.0): a column whose texts repeat keeps an id per row (1, 2 or 4 bytes by the number of
// distinct texts) into its distinct folded strings, instead of a pointer per row; a keystroke
// matches each distinct string once. A column of mostly distinct texts keeps one string per row
// as before.

afterEach(() => {
  vi.restoreAllMocks()
})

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

type R = { id: number; c: unknown }

/** `contains` as specified (§6.1): case-insensitive, NFC, a substring of the cell. */
const fold = (s: string) => s.toLowerCase().normalize('NFC')
const matches = (cell: unknown, needle: string): boolean =>
  typeof cell === 'string'
    ? fold(cell).includes(fold(needle))
    : Array.isArray(cell) && cell.some((e) => matches(e, needle))

const ids = (t: { getRowModel(): { rows: readonly { original: unknown }[] } }) =>
  t.getRowModel().rows.map((r) => (r.original as R).id)

const table = (data: R[]) =>
  createTable({ data, rowKey: 'id', features: [columnFilters()], onDiagnostic() {} })

/**
 * Counts String#toLowerCase calls (one per folded text). Not those on a diagnostic's code: a run
 * that takes over 50 ms on a busy machine reports DK_PERF_HINT, and its docs link lower-cases the
 * code (seen once in a full parallel run: one call more over 131k rows).
 */
function countFolds() {
  const real = String.prototype.toLowerCase
  const count = { calls: 0 }
  vi.spyOn(String.prototype, 'toLowerCase').mockImplementation(function (this: string) {
    if (!String(this).startsWith('DK_')) count.calls++
    return real.call(this)
  })
  return count
}

// Case, accents (NFC / NFD), Greek final sigma, Turkish dotted / dotless i, ß, Thai combining
// marks, emoji, whitespace.
const POOL = [
  'Bangkok',
  'BANGKOK',
  'bangkok',
  'São Paulo',
  'São Paulo',
  'Zürich',
  'Zürich',
  'ΟΔΟΣ',
  'οδος',
  'Οδός',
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
]
const NEEDLES = [
  'a',
  'A',
  'ok',
  'São',
  'são',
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
]

describe('contains: equal cell texts share one folded string (#135)', () => {
  it('a repeating column folds each distinct text once, not each row', () => {
    // Each cell a separate string object (built per row), as parsed JSON gives.
    const data = Array.from({ length: 12_000 }, (_, i) => ({
      id: i,
      c: `${['Bang', 'Chiang ', 'São ', 'Zü', 'ΟΔ', 'กรุง'][i % 6]}${['kok', 'Mai', 'Paulo', 'rich', 'ΟΣ', 'เทพ'][i % 6]}`,
    }))
    const want = (q: string) => data.filter((r) => matches(r.c, q)).map((r) => r.id)
    const [a, an] = [want('a'), want('an')]
    const t = table(data)
    const count = countFolds()
    t.setColumnFilter('c', { type: 'contains', value: 'a' })
    const got = ids(t)
    expect(count.calls).toBeLessThanOrEqual(6 + 1)
    // The next keystroke reads the folded cells: no cell is folded again.
    count.calls = 0
    t.setColumnFilter('c', { type: 'contains', value: 'an' })
    const next = ids(t)
    expect(count.calls).toBe(1)
    expect(got).toEqual(a)
    expect(next).toEqual(an)
  })

  it('an all-distinct column folds each row once, and a keystroke later none', () => {
    const data = Array.from({ length: 12_000 }, (_, i) => ({ id: i, c: `User ${i} Name` }))
    const want = (q: string) => data.filter((r) => matches(r.c, q)).map((r) => r.id)
    const [r1, r12] = [want('r 1'), want('r 12')]
    const t = table(data)
    const count = countFolds()
    t.setColumnFilter('c', { type: 'contains', value: 'r 1' })
    const got = ids(t)
    expect(count.calls).toBe(12_000 + 1)
    count.calls = 0
    t.setColumnFilter('c', { type: 'contains', value: 'r 12' })
    const next = ids(t)
    expect(count.calls).toBe(1)
    expect(got).toEqual(r1)
    expect(next).toEqual(r12)
  })

  it('randomised: the same rows as the specified match, across edits, against a cold table', () => {
    const next = rng(1351)
    const pick = <X>(xs: readonly X[]) => xs[Math.floor(next() * xs.length)] as X
    const cell = (): unknown => {
      const x = next()
      if (x < 0.05) return null
      if (x < 0.08) return 7
      if (x < 0.14) return [pick(POOL), pick(POOL)]
      if (x < 0.6) return `${pick(POOL)}`
      return `${pick(POOL)} ${Math.floor(next() * 3000)}`
    }
    let checks = 0
    for (let run = 0; run < 8; run++) {
      let data: R[] = Array.from({ length: 200 + Math.floor(next() * 3000) }, (_, i) => ({
        id: i,
        c: cell(),
      }))
      const t = table(data)
      for (let step = 0; step < 12; step++) {
        const op = next()
        if (op < 0.5) {
          t.setColumnFilter('c', { type: 'contains', value: pick(NEEDLES) })
        } else if (op < 0.6) {
          t.setColumnFilter('c', undefined as never)
        } else {
          // Rows mutated in place and passed in a new array, inserted, or removed.
          data = data.slice()
          for (let e = 0; e < 4; e++) {
            const at = Math.floor(next() * data.length)
            const k = next()
            if (k < 0.5) (data[at] as R).c = cell()
            else if (k < 0.75)
              data.splice(at, 0, { id: 1e6 + run * 1000 + step * 10 + e, c: cell() })
            else data.splice(at, 1)
          }
          t.setOptions({ data })
        }
        const filter = (t.getState() as { columnFilters: Record<string, { value: string }> })
          .columnFilters.c
        const want = filter ? data.filter((r) => matches(r.c, filter.value)) : data
        expect(ids(t)).toEqual(want.map((r) => r.id))
        const cold = table(data)
        if (filter) cold.setColumnFilter('c', filter as never)
        expect(ids(cold)).toEqual(ids(t))
        checks++
      }
    }
    expect(checks).toBe(96)
  })
})

// R2 N4 (2.3.0): the sharing stopped completely after the 1,024th distinct text (a column of
// 1,025 texts kept one folded string per row). Whether a column repeats is read from 1,024 cells
// at pseudo-random rows, whatever the row order; R3: a repeating column then gives every text an
// id (it remembered 16,384 texts per run).
describe('contains: sharing past 1,024 distinct texts (R2 N4)', () => {
  /** `rows` rows over `d` distinct texts, each cell a separate string, the texts interleaved. */
  const spread = (rows: number, d: number): R[] =>
    Array.from({ length: rows }, (_, i) => ({ id: i, c: `City ${(i * 7919) % d} Xy` }))

  for (const d of [1_024, 1_025, 5_000]) {
    it(`${d.toLocaleString('en')} distinct texts over 20,000 rows: one fold per text`, () => {
      const data = spread(20_000, d)
      const want = data.filter((r) => matches(r.c, 'y 1')).map((r) => r.id)
      const t = table(data)
      const count = countFolds()
      t.setColumnFilter('c', { type: 'contains', value: 'y 1' })
      const got = ids(t)
      expect(count.calls).toBe(d + 1)
      expect(got).toEqual(want)
    })
  }

  it('20,000 texts over 60,000 rows in a random order: one fold per text (was 16,384 shared)', () => {
    // 3 rows per text on average, seeded.
    const next = rng(4)
    const data = Array.from({ length: 60_000 }, (_, i) => ({
      id: i,
      c: `City ${Math.floor(next() * 20_000)} Xy`,
    }))
    const want = data.filter((r) => matches(r.c, 'ty 19')).map((r) => r.id)
    const distinct = new Set(data.map((r) => r.c)).size
    const t = table(data)
    const count = countFolds()
    t.setColumnFilter('c', { type: 'contains', value: 'ty 19' })
    const got = ids(t)
    expect(distinct).toBeGreaterThan(16_384)
    expect(count.calls).toBe(distinct + 1)
    expect(got).toEqual(want)
  })

  it('ids from one byte to two at the 256th text, in the middle of a run: matches unchanged', () => {
    for (const d of [255, 256, 257, 300]) {
      const data = spread(12_000, d)
      const needles = ['y 1', 'city 25', 'xy', 'zz']
      const want = needles.map((q) => data.filter((r) => matches(r.c, q)).map((r) => r.id))
      const t = table(data)
      const count = countFolds()
      needles.forEach((q, k) => {
        t.setColumnFilter('c', { type: 'contains', value: q })
        expect(ids(t)).toEqual(want[k])
      })
      expect(count.calls).toBe(d + 4)
      vi.restoreAllMocks()
    }
  })

  it('more than 65,535 texts in a repeating column: ids of four bytes, still one fold per text', () => {
    // Half the rows hold one text (the sample sees repeats), the others 70,000 distinct ones.
    const data = Array.from({ length: 140_000 }, (_, i) => ({
      id: i,
      c: i % 2 ? `Mail${i}@Example.com` : 'Same Text',
    }))
    const needles = ['l1', 'l13', 'same', 'E T', '@example', 'zz']
    const want = needles.map((q) => data.filter((r) => matches(r.c, q)).map((r) => r.id))
    const t = table(data)
    const count = countFolds()
    t.setColumnFilter('c', { type: 'contains', value: 'l1' })
    expect(ids(t)).toEqual(want[0])
    expect(count.calls).toBe(70_001 + 1)
    // The next keystrokes (the first one again too) read the ids: the needle is folded, no cell.
    count.calls = 0
    needles.forEach((q, k) => {
      t.setColumnFilter('c', { type: 'contains', value: q })
      expect(ids(t)).toEqual(want[k])
    })
    expect(count.calls).toBe(needles.length)
  })

  it('the id widths, each crossed in the middle of a run: 255 / 256 and 65,535 / 65,536 texts', () => {
    for (const d of [65_534, 65_535, 65_536, 65_537]) {
      // Every other row one text (the sample sees repeats), the rest `d - 1` texts twice over:
      // the 256th and the 65,536th text arrive in the middle of the first run.
      const data = Array.from({ length: 4 * (d - 1) }, (_, i) => ({
        id: i,
        c: i % 2 ? `City ${(i >> 1) % (d - 1)} Xy` : 'Same City Xy',
      }))
      const needles = ['y 1', 'city 6553', 'xy', 'zz']
      const want = needles.map((q) => data.filter((r) => matches(r.c, q)).map((r) => r.id))
      const t = table(data)
      const count = countFolds()
      needles.forEach((q, k) => {
        t.setColumnFilter('c', { type: 'contains', value: q })
        expect(ids(t)).toEqual(want[k])
      })
      expect(count.calls).toBe(d + 4)
      vi.restoreAllMocks()
    }
  })

  it('rows a filter in front hid are folded when they arrive: the same rows either way', () => {
    type Q = { id: number; n: number; c: unknown }
    const data: Q[] = Array.from({ length: 12_000 }, (_, i) => ({
      id: i,
      n: i % 10,
      c: i % 97 === 0 ? null : i % 89 === 0 ? 5 : `City ${(i * 7919) % 400} Xy`,
    }))
    const want = (q: string, max: number) =>
      data.filter((r) => r.n <= max && matches(r.c, q)).map((r) => r.id)
    const w = [want('y 3', 2), want('y 3', 7), want('y 39', 7), want('y 39', 9)]
    const t = createTable({ data, rowKey: 'id', features: [columnFilters()], onDiagnostic() {} })
    const count = countFolds()
    t.setColumnFilter('n', { type: 'range', value: { max: 2 } })
    t.setColumnFilter('c', { type: 'contains', value: 'y 3' })
    expect(ids(t)).toEqual(w[0])
    expect(count.calls).toBeLessThanOrEqual(400 + 1)
    t.setColumnFilter('n', { type: 'range', value: { max: 7 } })
    expect(ids(t)).toEqual(w[1])
    t.setColumnFilter('c', { type: 'contains', value: 'y 39' })
    expect(ids(t)).toEqual(w[2])
    t.setColumnFilter('n', undefined as never)
    expect(ids(t)).toEqual(w[3])
    // A run gives ids to the texts of the rows it meets for the first time: at most one fold per
    // text per run (plus each needle), never one per row.
    expect(count.calls).toBeLessThanOrEqual(3 * 400 + 4)
  })

  it('a column of distinct texts (no repeats among the sampled cells) folds each row once', () => {
    const data = Array.from({ length: 20_000 }, (_, i) => ({ id: i, c: `Mail${i}@Example.com` }))
    const want = data.filter((r) => matches(r.c, 'l1')).map((r) => r.id)
    const t = table(data)
    const count = countFolds()
    const get = vi.spyOn(Map.prototype, 'get')
    const before = get.mock.calls.length
    t.setColumnFilter('c', { type: 'contains', value: 'l1' })
    const got = ids(t)
    expect(count.calls).toBe(20_000 + 1)
    // The 1,024 sampled cells, no lookup per row (the table's own Map reads are a few).
    expect(get.mock.calls.length - before).toBeLessThan(1_024 + 100)
    expect(got).toEqual(want)
  })
})

// R2 N5 (2.3.0): a cleared `contains` filter kept its column's folded cells (0.8 MB per 100k rows
// plus one folded string per distinct text), and FIX2 dropped them in the run that found the
// filter gone. R3 M4: applying the filter again then folded every cell again (7.5 ms for 100k
// distinct texts, 2.6 ms for six cities, instead of 1.2 and 1.8). Now a filter that is off holds
// its folded cells weakly: a full garbage collection frees them (contains.gc.test.ts), and until
// one runs the filter typed back finds them. Within one task they are always found (a WeakRef
// keeps its target to the end of the task that made it), which is what these tests rely on.
describe('contains: a cleared or replaced filter finds its folded cells again (R2 N5, R3 M4)', () => {
  const data = Array.from({ length: 6_000 }, (_, i) => ({
    id: i,
    c: `${['Bangkok', 'São Paulo', 'Zürich'][i % 3]} ${i}`,
  }))
  const cities = Array.from({ length: 6_000 }, (_, i) => ({
    id: i,
    c: `${['Bang', 'São ', 'Zü'][i % 3]}${['kok', 'Paulo', 'rich'][i % 3]}`,
  }))

  for (const [name, rows, folds] of [
    ['distinct texts (a string per row)', data, 6_000],
    ['three cities (ids)', cities, 3],
  ] as const) {
    it(`set -> clear -> set, ${name}: nothing is folded again, the same rows`, () => {
      const want = rows.filter((r) => matches(r.c, 'ban')).map((r) => r.id)
      const t = table(rows as R[])
      const count = countFolds()
      t.setColumnFilter('c', { type: 'contains', value: 'ban' })
      expect(ids(t)).toEqual(want)
      expect(count.calls).toBe(folds + 1)
      t.setColumnFilter('c', undefined as never)
      expect(ids(t)).toHaveLength(6_000)
      count.calls = 0
      t.setColumnFilter('c', { type: 'contains', value: 'ban' })
      expect(ids(t)).toEqual(want)
      // The needle only (FIX2: every cell again).
      expect(count.calls).toBe(1)
    })

    it(`set -> '' -> set, and replaced by another kind and back, ${name}: no fold, same rows`, () => {
      const want = rows.filter((r) => matches(r.c, 'zü')).map((r) => r.id)
      const t = table(rows as R[])
      const count = countFolds()
      t.setColumnFilter('c', { type: 'contains', value: 'z' })
      t.setColumnFilter('c', { type: 'contains', value: 'zü' })
      expect(ids(t)).toEqual(want)
      // The second keystroke read the folded cells.
      expect(count.calls).toBe(folds + 2)
      count.calls = 0
      t.setColumnFilter('c', { type: 'contains', value: '' })
      // (`toHaveLength` lower-cases a string of its own.)
      expect(ids(t).length).toBe(6_000)
      t.setColumnFilter('c', { type: 'contains', value: 'zü' })
      expect(ids(t)).toEqual(want)
      t.setColumnFilter('c', { type: 'equals', value: rows[2]?.c })
      expect(ids(t)).toEqual(rows.filter((r) => r.c === rows[2]?.c).map((r) => r.id))
      t.setColumnFilter('c', { type: 'contains', value: 'zü' })
      expect(ids(t)).toEqual(want)
      t.setColumnFilter('c', { type: 'contains', value: null as never })
      t.setColumnFilter('c', { type: 'contains', value: 'zü' })
      expect(ids(t)).toEqual(want)
      expect(count.calls).toBe(3)
    })
  }

  it('a new data array is folded for itself: an edited row matches by its new text', () => {
    let rows = cities.map((r) => ({ ...r }))
    const t = table(rows as R[])
    t.setColumnFilter('c', { type: 'contains', value: 'ban' })
    expect(ids(t)).toHaveLength(2_000)
    t.setColumnFilter('c', undefined as never)
    ids(t)
    // Mutated in place, passed in a new array.
    rows = rows.slice()
    ;(rows[1] as { c: string }).c = 'Urban'
    ;(rows[0] as { c: string }).c = 'Hanoi'
    t.setOptions({ data: rows as R[] })
    t.setColumnFilter('c', { type: 'contains', value: 'ban' })
    expect(ids(t)).toEqual(rows.filter((r) => matches(r.c, 'ban')).map((r) => r.id))
    expect(ids(t).slice(0, 2)).toEqual([1, 3])
  })

  it('cells that are not strings: the same matches and the same report, with ids or per row', () => {
    type Q = { id: number; c: unknown }
    // A number, a boolean, an array of texts, an array with a number, null, undefined, NaN.
    const odd = (i: number): unknown =>
      [7, true, ['x', 'Ban'], ['zz', 3], null, undefined, Number.NaN][i % 7]
    const repeating: Q[] = Array.from({ length: 6_000 }, (_, i) => ({
      id: i,
      c:
        i % 10 === 0
          ? odd(i / 10)
          : `${['Bang', 'São ', 'Zü'][i % 3]}${['kok', 'Paulo', 'rich'][i % 3]}`,
    }))
    const distinct: Q[] = repeating.map((r) => ({
      id: r.id,
      c: typeof r.c === 'string' ? `${r.c} ${r.id}` : r.c,
    }))
    for (const rows of [repeating, distinct]) {
      // Cells of a wrong type, in row order: a whole cell that is no string (null, undefined and
      // NaN are absent, not wrong), or an array with such an element and no matching one.
      const wrong = rows.filter((r) =>
        Array.isArray(r.c)
          ? r.c.some((e) => typeof e !== 'string')
          : typeof r.c === 'number'
            ? !Number.isNaN(r.c)
            : r.c === true,
      )
      const seen: { code: string; details: unknown }[] = []
      const t = createTable({
        data: rows,
        rowKey: 'id',
        features: [columnFilters()],
        onDiagnostic: (d) => seen.push(d),
      })
      // Three keystrokes: every run counts the wrong cells again, folded or not (the table
      // reports a column once per data array, with the latest count).
      for (const q of ['b', 'ba', 'ban']) {
        t.setColumnFilter('c', { type: 'contains', value: q })
        expect(ids(t)).toEqual(rows.filter((r) => matches(r.c, q)).map((r) => r.id))
        // A cold table reports this run alone.
        const cold: { code: string; details: unknown }[] = []
        const c = createTable({
          data: rows,
          rowKey: 'id',
          features: [columnFilters()],
          onDiagnostic: (d) => cold.push(d),
        })
        c.setColumnFilter('c', { type: 'contains', value: q })
        expect(ids(c)).toEqual(ids(t))
        expect(cold).toHaveLength(1)
        expect(cold[0]?.details).toMatchObject({
          column: 'c',
          filter: 'contains',
          source: 'cell',
          expected: 'string',
          received: 'number',
          count: wrong.length,
        })
        const sample = (cold[0] as { details: { rows: number[] } }).details.rows
        expect(sample).toEqual(wrong.slice(0, sample.length).map((r) => r.id))
      }
      // The warm table: one report, aggregated over its three runs.
      expect(seen).toHaveLength(1)
      expect(seen[0]?.details).toMatchObject({ received: 'number', count: wrong.length })
      expect(t.getDiagnostics()[0]?.context.occurrences.count).toBe(3)
    }
  })

  it('the feature holds the folded cells of its last run only; a destroyed table none (#98)', () => {
    const f = columnFilters()
    const held = () =>
      ((f as Releasable)[PROBE] as () => { held: unknown[] })().held.filter(Boolean)
    const t = createTable({ data: cities, rowKey: 'id', features: [f], onDiagnostic() {} })
    t.setColumnFilter('c', { type: 'contains', value: 'ban' })
    expect(ids(t).length).toBe(2_000)
    expect(held()).toHaveLength(1)
    const folds = held()[0]
    // An empty value keeps the ids; a keystroke the same object; another kind or no filter none.
    t.setColumnFilter('c', { type: 'contains', value: '' })
    t.getRowModel()
    expect(held()).toEqual([folds])
    t.setColumnFilter('c', { type: 'contains', value: 'zü' })
    t.getRowModel()
    expect(held()[0]).toBe(folds)
    t.setColumnFilter('c', { type: 'equals', value: 'Bangkok' })
    t.getRowModel()
    expect(held()).toEqual([])
    t.setColumnFilter('c', { type: 'contains', value: 'zü' })
    t.getRowModel()
    expect(held()).toHaveLength(1)
    t.destroy()
    expect(held()).toEqual([])
  })

  it('randomised set / clear / replace sequences on two columns: as a cold table', () => {
    const next = rng(2305)
    const pick = <X>(xs: readonly X[]) => xs[Math.floor(next() * xs.length)] as X
    type Q = { id: number; c: unknown; d: unknown }
    const cell = (): unknown => {
      const x = next()
      if (x < 0.05) return null
      if (x < 0.1) return [pick(POOL), pick(POOL)]
      return x < 0.6 ? pick(POOL) : `${pick(POOL)} ${Math.floor(next() * 500)}`
    }
    const both = (rows: Q[]) =>
      createTable({ data: rows, rowKey: 'id', features: [columnFilters()], onDiagnostic() {} })
    let checks = 0
    for (let run = 0; run < 6; run++) {
      let rows: Q[] = Array.from({ length: 300 + Math.floor(next() * 2000) }, (_, i) => ({
        id: i,
        c: cell(),
        d: cell(),
      }))
      const t = both(rows)
      for (let step = 0; step < 16; step++) {
        const col = next() < 0.5 ? 'c' : 'd'
        const op = next()
        if (op < 0.45) t.setColumnFilter(col, { type: 'contains', value: pick(NEEDLES) })
        else if (op < 0.7) t.setColumnFilter(col, undefined as never)
        else if (op < 0.8) t.setColumnFilter(col, { type: 'equals', value: pick(POOL) })
        else if (op < 0.9) t.setColumnFilter(col, { type: 'contains', value: '' })
        else {
          rows = rows.slice()
          const at = Math.floor(next() * rows.length)
          ;(rows[at] as Q).c = cell()
          t.setOptions({ data: rows })
        }
        const state = (t.getState() as { columnFilters: Record<string, unknown> }).columnFilters
        const cold = both(rows)
        for (const [k, f] of Object.entries(state)) cold.setColumnFilter(k as 'c', f as never)
        expect(ids(t)).toEqual(ids(cold))
        checks++
      }
    }
    expect(checks).toBe(96)
  })
})
