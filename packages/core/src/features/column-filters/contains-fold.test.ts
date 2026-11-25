import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
//
// R5 (2.3.0): only a column of few texts (at most 64 among 1,024 sampled cells) gets its ids
// within its first keystroke. Any other column answers that keystroke from one folded string per
// row and gets its ids afterwards, as background work of the table (contains-ids.test.ts); past
// three quarters of its rows distinct it keeps its strings. The tests below that pinned ids
// within the first keystroke for columns of 255 to 70,000 texts now pin either that path on a
// column the sample reads as few texts, or the ids once the background work has ended
// (`settle()`). The timers are fake in every test, so that work runs only where a test lets it.

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** Lets the background work end: the ids of a column are made. */
const settle = () => vi.advanceTimersByTimeAsync(60_000)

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

type Shape = { ids: unknown; texts: unknown[] }
/** A table and the folded cells that its filters hold. */
const probed = (data: (R & { n?: number })[]) => {
  const f = columnFilters()
  const t = createTable({ data, rowKey: 'id', features: [f], onDiagnostic() {} })
  const held = (): Shape[] =>
    ((f as Releasable)[PROBE] as () => { held: Shape[] })().held.filter(Boolean)
  return { t, held }
}
/** The rows the sample reads (match.ts `sample`: MINSTD from 1, 1,024 draws). */
const sampled = (n: number) => {
  const rows = new Set<number>()
  let x = 1
  for (let i = 0; i < 1024; i++) {
    x = (x * 48_271) % 2_147_483_647
    rows.add(x % n)
  }
  return rows
}

/** A diagnostic code, as its docs link lower-cases it. */
const CODE = /^DK_[A-Z0-9_]+$/

/**
 * Counts String#toLowerCase calls (one per folded text). Not those on a diagnostic's code: a run
 * that takes over 50 ms on a busy machine reports DK_PERF_HINT, and its docs link lower-cases the
 * code (seen once in a full parallel run: one call more over 131k rows). A code only (R4 P5): a
 * cell text such as "DK_ 1" or "DK_low" is counted.
 */
function countFolds() {
  const real = String.prototype.toLowerCase
  const count = { calls: 0 }
  vi.spyOn(String.prototype, 'toLowerCase').mockImplementation(function (this: string) {
    if (!CODE.test(String(this))) count.calls++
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
  it('the fold counter counts a cell that starts with DK_ and skips a diagnostic code (R4 P5)', () => {
    const count = countFolds()
    for (const s of ['DK_ 1', 'DK_low', 'dk_PERF', 'DK_', 'DK_PERF_HINT x']) s.toLowerCase()
    expect(count.calls).toBe(5)
    for (const s of ['DK_PERF_HINT', 'DK_FILTER_TYPE_MISMATCH', 'DK_E2']) s.toLowerCase()
    expect(count.calls).toBe(5)
    vi.restoreAllMocks()
    // Cells that start with DK_: each row folded once, as any distinct text.
    const data = Array.from({ length: 3_000 }, (_, i) => ({ id: i, c: `DK_Cell ${i}` }))
    const want = data.filter((r) => matches(r.c, 'l 1')).map((r) => r.id)
    const t = table(data)
    const folds = countFolds()
    t.setColumnFilter('c', { type: 'contains', value: 'l 1' })
    const got = ids(t)
    expect(folds.calls).toBe(3_000 + 1)
    expect(got).toEqual(want)
  })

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

  // R5: these columns had their ids, and one fold per text, within the first keystroke; that
  // keystroke now folds a string per row (a lookup per row made it slower than in 2.2.0) and
  // the strings are shared once the ids are made: the same strings kept, no text folded twice.
  for (const d of [1_024, 1_025, 5_000]) {
    it(`${d.toLocaleString('en')} distinct texts over 20,000 rows: one folded string per text once the ids are made`, async () => {
      const data = spread(20_000, d)
      const want = data.filter((r) => matches(r.c, 'y 1')).map((r) => r.id)
      const { t, held } = probed(data)
      const count = countFolds()
      t.setColumnFilter('c', { type: 'contains', value: 'y 1' })
      const got = ids(t)
      const first = count.calls
      await settle()
      const all = count.calls
      expect(first).toBeLessThanOrEqual(20_000 + 2)
      expect(all).toBe(first)
      expect(held()[0]?.ids).toBeInstanceOf(Uint16Array)
      expect(held()[0]?.texts).toHaveLength(d + 1)
      expect(new Set(held()[0]?.texts).size).toBe(d + 1)
      expect(got).toEqual(want)
    })
  }

  it('20,000 texts over 60,000 rows in a random order: one folded string per text once the ids are made (was 16,384 shared)', async () => {
    // 3 rows per text on average, seeded.
    const next = rng(4)
    const data = Array.from({ length: 60_000 }, (_, i) => ({
      id: i,
      c: `City ${Math.floor(next() * 20_000)} Xy`,
    }))
    const want = data.filter((r) => matches(r.c, 'ty 19')).map((r) => r.id)
    const distinct = new Set(data.map((r) => r.c)).size
    const { t, held } = probed(data)
    const count = countFolds()
    t.setColumnFilter('c', { type: 'contains', value: 'ty 19' })
    const got = ids(t)
    const first = count.calls
    await settle()
    const all = count.calls
    expect(distinct).toBeGreaterThan(16_384)
    // R5: a string per row first (it was one fold per text, with a lookup per row).
    expect(first).toBeLessThanOrEqual(60_000 + 2)
    expect(all).toBe(first)
    expect(held()[0]?.texts).toHaveLength(distinct + 1)
    expect(new Set(held()[0]?.texts).size).toBe(distinct + 1)
    expect(got).toEqual(want)
  })

  it('ids from one byte to two at the 256th text, in the middle of a run: matches unchanged', () => {
    for (const d of [255, 256, 257, 300]) {
      // R5: one row in 40 holds one of `d - 1` texts, the others one text: the sample reads
      // about 27 texts, so the ids are still made within the first keystroke (`spread(12_000,
      // d)`, as this test had it, now gets them afterwards: contains-ids.test.ts).
      const data = Array.from({ length: 12_000 }, (_, i) => ({
        id: i,
        c: i % 40 ? 'Same City Xy' : `City ${(i / 40) % (d - 1)} Xy`,
      }))
      expect(new Set(data.map((r) => r.c)).size).toBe(d)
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

  it('more than 65,535 texts in a repeating column: ids of four bytes, still one fold per text', async () => {
    // Two rows in three hold one text (the sample reads a third of the rows as distinct), the
    // others 70,000 distinct ones. R4 P2: with half the rows distinct, as this test had it, the
    // column now keeps a string per row (the 50 % case of the P2 tests below).
    const data = Array.from({ length: 210_000 }, (_, i) => ({
      id: i,
      c: i % 3 ? 'Same Text' : `Mail${i}@Example.com`,
    }))
    const needles = ['l1', 'l13', 'same', 'E T', '@example', 'zz']
    const want = needles.map((q) => data.filter((r) => matches(r.c, q)).map((r) => r.id))
    const { t, held } = probed(data)
    const count = countFolds()
    t.setColumnFilter('c', { type: 'contains', value: 'l1' })
    expect(ids(t)).toEqual(want[0])
    // (The rows of 'Same Text' share its fold in the string per row of the first keystroke.)
    expect(count.calls).toBe(70_001 + 1)
    // R5: the ids are made afterwards, of the strings already folded.
    await settle()
    expect(count.calls).toBe(70_001 + 1)
    const made = held()[0]
    expect(made?.ids).toBeInstanceOf(Uint32Array)
    expect(made?.texts).toHaveLength(70_001 + 1)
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
      // One text in every row the sample reads and in eight of nine other rows, a text of its
      // own in the ninth: the 256th and the 65,536th text arrive in the middle of the first run.
      // R5: the ids are made within the first keystroke only for a column the sample reads as
      // few texts (it was three rows in four one text, which now gets them afterwards; those
      // widths are crossed there too, contains-ids.test.ts). R6 S1: and only while the texts of
      // the run are new in at most one row in eight (it was `d - 1` texts twice over in the rows
      // the sample does not read, each new in its row: that run now gives up its ids, see "a
      // column the sample misreads" below).
      const n = 9 * (d - 1) + 1_024
      const read = sampled(n)
      let j = 0
      const data = Array.from({ length: n }, (_, i) => ({
        id: i,
        c: read.has(i) || j++ % 9 || j > 9 * (d - 1) ? 'Same City Xy' : `City ${(j - 1) / 9} Xy`,
      }))
      expect(new Set(data.map((r) => r.c)).size).toBe(d)
      const needles = ['y 1', 'city 6553', 'xy', 'zz']
      const want = needles.map((q) => data.filter((r) => matches(r.c, q)).map((r) => r.id))
      const { t, held } = probed(data)
      const count = countFolds()
      needles.forEach((q, k) => {
        t.setColumnFilter('c', { type: 'contains', value: q })
        expect(ids(t)).toEqual(want[k])
      })
      expect(count.calls).toBe(d + 4)
      expect(held()[0]?.ids).toBeInstanceOf(d > 65_535 ? Uint32Array : Uint16Array)
      vi.restoreAllMocks()
    }
    // (Four tables of 590,000 rows: 2.7 s alone.)
  }, 60_000)

  it('rows a filter in front hid are folded when they arrive: the same rows either way', () => {
    type Q = { id: number; n: number; c: unknown }
    const data: Q[] = Array.from({ length: 12_000 }, (_, i) => ({
      id: i,
      n: i % 10,
      // (R5: 40 texts, a column that gets its ids within the first keystroke; it was 400,
      // which now gets them afterwards, hidden rows included: contains-ids.test.ts.)
      c: i % 97 === 0 ? null : i % 89 === 0 ? 5 : `City ${(i * 7919) % 40} Xy`,
    }))
    const want = (q: string, max: number) =>
      data.filter((r) => r.n <= max && matches(r.c, q)).map((r) => r.id)
    const w = [want('y 3', 2), want('y 3', 7), want('y 39', 7), want('y 39', 9)]
    const t = createTable({ data, rowKey: 'id', features: [columnFilters()], onDiagnostic() {} })
    const count = countFolds()
    t.setColumnFilter('n', { type: 'range', value: { max: 2 } })
    t.setColumnFilter('c', { type: 'contains', value: 'y 3' })
    expect(ids(t)).toEqual(w[0])
    expect(count.calls).toBeLessThanOrEqual(40 + 1)
    t.setColumnFilter('n', { type: 'range', value: { max: 7 } })
    expect(ids(t)).toEqual(w[1])
    t.setColumnFilter('c', { type: 'contains', value: 'y 39' })
    expect(ids(t)).toEqual(w[2])
    t.setColumnFilter('n', undefined as never)
    expect(ids(t)).toEqual(w[3])
    // A run gives ids to the texts of the rows it meets for the first time: at most one fold per
    // text per run (plus each needle), never one per row.
    expect(count.calls).toBeLessThanOrEqual(3 * 40 + 4)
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

// R4 P2 (2.3.0): the ids pass looks every cell up in a Map. On a column of mostly distinct texts
// (1 % of 100k rows holding one text) that doubled the first keystroke, 18.1 ms against 10.1, and
// eight repeats among the sampled cells were enough to take it. The shape now follows an estimate
// of how many texts are distinct, made once per data array; in a column that keeps a string per
// row, the rows of the text the sample read most often share one string.
describe('contains: the shape follows how many texts are distinct (R4 P2)', () => {
  type Q = { id: number; n: number; c: unknown }

  for (const p of [0, 1, 2, 5, 20, 50]) {
    it(`${p} % of the rows one text, the others distinct: a string per row, no lookup per row`, () => {
      // One fold per distinct text all the same where 'N/A', the text the sample read most
      // often, holds an eighth of the sampled cells or more: its rows share its folded string.
      // R5: below that (1, 2 and 5 %) each row is folded for itself. Finding the rows of a rare
      // text was a pass over the column that cost the first keystroke more than the folds it
      // saved (100k rows, 1 % of them one text: 7.3 ms against 6.9 without that text).
      const data = Array.from({ length: 20_000 }, (_, i) => ({
        id: i,
        n: 0,
        c: (i * 7919) % 100 < p ? 'N/A' : `Mail${i}@Example.com`,
      }))
      const want = (q: string) => data.filter((r) => matches(r.c, q)).map((r) => r.id)
      const [l1, na] = [want('l1'), want('/a')]
      const distinct = new Set(data.map((r) => r.c)).size
      const { t, held } = probed(data)
      const count = countFolds()
      const get = vi.spyOn(Map.prototype, 'get')
      const before = get.mock.calls.length
      t.setColumnFilter('c', { type: 'contains', value: 'l1' })
      const got = ids(t)
      expect(count.calls).toBe((p < 12.5 ? 20_000 : distinct) + 1)
      expect(get.mock.calls.length - before).toBeLessThan(1_024 + 100)
      expect(held()[0]?.ids).toBeUndefined()
      expect(held()[0]?.texts).toHaveLength(20_000)
      count.calls = 0
      t.setColumnFilter('c', { type: 'contains', value: '/a' })
      const next = ids(t)
      expect(count.calls).toBe(1)
      expect(got).toEqual(l1)
      expect(next).toEqual(na)
    })
  }

  it('three rows in four one text, and texts drawn from a third as many as the rows: ids once they are made', async () => {
    const next = rng(11)
    for (const data of [
      Array.from({ length: 20_000 }, (_, i) => ({
        id: i,
        n: 0,
        c: (i * 7919) % 100 < 75 ? 'N/A' : `Mail${i}@Example.com`,
      })),
      Array.from({ length: 30_000 }, (_, i) => ({
        id: i,
        n: 0,
        c: `Mail${Math.floor(next() * 10_000)}@Example.com`,
      })),
    ]) {
      const distinct = new Set(data.map((r) => r.c)).size
      const want = data.filter((r) => matches(r.c, 'l1')).map((r) => r.id)
      const { t, held } = probed(data)
      const count = countFolds()
      t.setColumnFilter('c', { type: 'contains', value: 'l1' })
      const got = ids(t)
      const first = count.calls
      await settle()
      const all = count.calls
      // R5: a string per row first (the rows of 'N/A' share one), then the ids, of the
      // strings already folded. It was the ids at once, one fold per text.
      expect(first).toBeLessThanOrEqual(data.length + 2)
      expect(all).toBe(first)
      expect(held()[0]?.ids).toBeDefined()
      expect(held()[0]?.texts).toHaveLength(distinct + 1)
      expect(got).toEqual(want)
      vi.restoreAllMocks()
    }
  })

  it('randomised: the rows of the most frequent text share its fold, matched as specified', () => {
    const next = rng(881)
    const pick = <X>(xs: readonly X[]) => xs[Math.floor(next() * xs.length)] as X
    let checks = 0
    let perRow = 0
    for (let run = 0; run < 12; run++) {
      // A placeholder in 2-50 % of the rows (any text of the pool: case, accents, NFD, Thai),
      // sometimes in another case or inside an array cell; the other cells distinct.
      const top = pick(POOL)
      const share = 0.02 + next() * 0.48
      const cell = (i: number): unknown => {
        const x = next()
        if (x < share) return top
        if (x < share + 0.02) return top.toUpperCase()
        if (x < share + 0.04) return [top, `${pick(POOL)} ${i}`]
        if (x < share + 0.05) return null
        return `${pick(POOL)} ${i}`
      }
      let data: Q[] = Array.from({ length: 1_500 + Math.floor(next() * 2_000) }, (_, i) => ({
        id: i,
        n: 0,
        c: cell(i),
      }))
      const { t, held } = probed(data)
      for (let step = 0; step < 10; step++) {
        const op = next()
        let q: string | undefined = pick(NEEDLES)
        if (op < 0.7) t.setColumnFilter('c', { type: 'contains', value: q })
        else if (op < 0.8) {
          q = undefined
          t.setColumnFilter('c', undefined as never)
        } else {
          // A row mutated in place, in a new array.
          const at = Math.floor(next() * data.length)
          ;(data[at] as Q).c = cell(at)
          data = data.slice()
          t.setOptions({ data })
          t.setColumnFilter('c', { type: 'contains', value: q })
        }
        const needle = q
        const rows = data
        expect(ids(t)).toEqual(
          rows.filter((r) => needle === undefined || matches(r.c, needle)).map((r) => r.id),
        )
        checks++
        const f = held()[0]
        if (f && f.ids === undefined) perRow++
      }
    }
    expect(checks).toBe(120)
    // With a string per row in most of them (the shape that shares the placeholder's fold).
    expect(perRow).toBeGreaterThan(40)
  })

  /**
   * A column the sample reads as one text (every sampled row holds it) that is distinct
   * everywhere else. Some cells are not strings.
   */
  const misread = (n: number): Q[] => {
    const rows = sampled(n)
    return Array.from({ length: n }, (_, i) => ({
      id: i,
      n: i % 10,
      c: rows.has(i)
        ? 'Same Text'
        : i % 97 === 0
          ? null
          : i % 89 === 0
            ? 5
            : i % 83 === 0
              ? [`Mail${i}`, 'Same Text']
              : `Mail${i}@Example.com`,
    }))
  }

  // R6 S1 (2.3.0): this column took its ids all the same, one for nearly every row, and paid a
  // lookup per row for them: 16.5 ms for the first keystroke at 100k rows against 9.2 in 2.2.0.
  // The test pinned that ("ids for nearly every row": one fold per distinct text, a Uint16Array
  // of ids after the first keystroke). The run now counts the ids it makes and gives them up
  // past 512 that are new in more than one row in eight of those it has read: the column goes
  // on with a string per row, as a column read as distinct does, and keeps the folds it made.
  it('a column the sample misreads as one text: the run gives up its ids, a string per row, no text folded twice, the same rows', async () => {
    const data = misread(30_000)
    const needles = ['l1', 'l12', 'same', 'E T', '@example', 'zz', 'l29']
    const want = new Map(
      needles.map((q) => [q, data.filter((r) => matches(r.c, q)).map((r) => r.id)]),
    )
    const arrays = data.filter((r) => Array.isArray(r.c)).length
    const strings = data.filter((r) => typeof r.c === 'string').length
    const distinct = new Set(data.map((r) => r.c).filter((c) => typeof c === 'string')).size
    expect(distinct).toBeGreaterThan(0.9 * 30_000)
    const { t, held } = probed(data)
    const count = countFolds()
    const get = vi.spyOn(Map.prototype, 'get')
    const before = get.mock.calls.length
    t.setColumnFilter('c', { type: 'contains', value: 'l1' })
    const got = ids(t)
    const first = count.calls
    const lookups = get.mock.calls.length - before
    // At most one fold per row that holds a string (the rows of 'Same Text' read before the run
    // gave up share one), and the elements of the array cells (until one matches).
    expect(first).toBeGreaterThan(distinct)
    expect(first).toBeLessThanOrEqual(strings + 2 * arrays + 1)
    // The 1,024 sampled cells and the rows read until the 513th id: no lookup per row.
    expect(lookups).toBeLessThan(1_024 + 700)
    expect(held()[0]?.ids).toBeUndefined()
    expect(held()[0]?.texts).toHaveLength(30_000)
    expect(got).toEqual(want.get('l1'))
    for (const q of needles) {
      count.calls = 0
      t.setColumnFilter('c', { type: 'contains', value: q })
      const rows = ids(t)
      // The needle and the array cells: no row is folded again, those read before the run gave
      // up included.
      expect(count.calls).toBeLessThanOrEqual(1 + 2 * arrays)
      expect(rows).toEqual(want.get(q))
    }
    // The background work counts the texts and leaves the strings (nine rows in ten distinct).
    count.calls = 0
    await settle()
    expect(count.calls).toBe(0)
    expect(held()[0]?.ids).toBeUndefined()
    expect((held()[0] as { to?: unknown }).to).toBe(0)
    // Cleared and typed back, emptied and typed back: the same rows.
    t.setColumnFilter('c', undefined as never)
    expect(ids(t)).toHaveLength(30_000)
    t.setColumnFilter('c', { type: 'contains', value: 'same' })
    expect(ids(t)).toEqual(want.get('same'))
    t.setColumnFilter('c', { type: 'contains', value: '' })
    expect(ids(t)).toHaveLength(30_000)
    t.setColumnFilter('c', { type: 'contains', value: 'l29' })
    expect(ids(t)).toEqual(want.get('l29'))
  })

  it('randomised: data versions on both sides of the estimate, behind a filter that moves', async () => {
    // R5: a column that repeats gets its ids as background work, which ends after about every
    // other step (it was the ids at once, by the estimate).
    const next = rng(4107)
    const pick = <X>(xs: readonly X[]) => xs[Math.floor(next() * xs.length)] as X
    const needles = ['l1', 'L12', 'same', 'E T', '@example', 'zz', 'ıl', 'MAIL9', '']
    /** `share` of the rows one text, the others distinct or (`pairs`) each text in two rows. */
    const version = (n: number, share: number, pairs: boolean): Q[] =>
      Array.from({ length: n }, (_, i) => ({
        id: i,
        n: i % 10,
        c:
          next() < share
            ? 'Same Text'
            : i % 97 === 0
              ? null
              : i % 83 === 0
                ? [`Mail${i}`, 'Same Text']
                : `Mail${pairs ? i >> 1 : i}@Example.com`,
      }))
    let checks = 0
    const shapes = { ids: 0, perRow: 0 }
    for (let run = 0; run < 8; run++) {
      const n = 2_000 + Math.floor(next() * 6_000)
      // From 30 % to all of the rows distinct: on both sides of the 45 % where the shape changes.
      let data = run < 2 ? misread(n) : version(n, next() * 0.7, next() < 0.5)
      const { t, held } = probed(data)
      let max = 9
      let q: string | undefined
      for (let step = 0; step < 14; step++) {
        const op = next()
        if (op < 0.4) {
          q = pick(needles)
          t.setColumnFilter('c', { type: 'contains', value: q })
        } else if (op < 0.6) {
          max = Math.floor(next() * 10)
          t.setColumnFilter('n', { type: 'range', value: { max } })
        } else if (op < 0.7) {
          q = undefined
          t.setColumnFilter('c', undefined as never)
        } else if (op < 0.8) {
          max = 9
          t.setColumnFilter('n', undefined as never)
        } else if (op < 0.9) {
          // An edited row in a new array: the new array is sampled and folded for itself.
          data = data.slice()
          const at = Math.floor(next() * n)
          data[at] = { ...(data[at] as Q), c: `Edited ${step} Mail` }
          t.setOptions({ data })
        } else {
          // Another data version, with another share of repeated rows: perhaps the other shape.
          data = version(n, next() * 0.7, next() < 0.5)
          t.setOptions({ data })
        }
        const rows = data
        const cut = max
        const needle = q
        expect(ids(t)).toEqual(
          rows
            .filter(
              (r) => r.n <= cut && (needle === undefined || needle === '' || matches(r.c, needle)),
            )
            .map((r) => r.id),
        )
        checks++
        for (const h of held()) {
          if (h.texts) shapes[h.ids ? 'ids' : 'perRow']++
        }
        if (next() < 0.5) await settle()
      }
    }
    expect(checks).toBe(112)
    // Both shapes were met (not a test of one alone); the runs are seeded.
    expect(shapes.ids).toBeGreaterThan(20)
    expect(shapes.perRow).toBeGreaterThan(20)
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
