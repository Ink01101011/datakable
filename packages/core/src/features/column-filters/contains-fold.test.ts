import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTable } from '../../table/create-table'
import { columnFilters } from './index'

// #135: a `contains` filter keeps the folded text of each cell (lower case, NFC) so that typing
// folds each cell once. Equal cell texts share one folded string (it was one per row: 2.3 MB at
// 100k rows of six cities); the matches are the same.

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

/** Counts String#toLowerCase calls (one per folded text). */
function countFolds() {
  const real = String.prototype.toLowerCase
  const count = { calls: 0 }
  vi.spyOn(String.prototype, 'toLowerCase').mockImplementation(function (this: string) {
    count.calls++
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
// 1,025 texts kept one folded string per row). Whether a column repeats is read from 1,024 evenly
// spaced cells, whatever the row order; up to 16,384 texts are remembered per run, and past that
// the remembered ones stay shared.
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

  it('past 16,384 remembered texts the remembered ones stay shared; matches unchanged', () => {
    // 20,000 texts over 60,000 rows in a seeded random order (3 rows per text on average).
    const next = rng(4)
    const data = Array.from({ length: 60_000 }, (_, i) => ({
      id: i,
      c: `City ${Math.floor(next() * 20_000)} Xy`,
    }))
    const want = data.filter((r) => matches(r.c, 'ty 19')).map((r) => r.id)
    // The first 16,384 distinct texts in row order are folded once, every other row once.
    const kept = new Set<unknown>()
    let folds = 1
    for (const r of data) {
      if (kept.has(r.c)) continue
      if (kept.size < 16_384) kept.add(r.c)
      folds++
    }
    const t = table(data)
    const count = countFolds()
    t.setColumnFilter('c', { type: 'contains', value: 'ty 19' })
    const got = ids(t)
    expect(count.calls).toBe(folds)
    expect(folds).toBeLessThan(40_000)
    expect(got).toEqual(want)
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
// plus one folded string per distinct text). A run drops the folded cells of every column no
// active `contains` filter reads; applying the filter again folds the cells again, same rows.
describe('contains: a cleared or replaced filter drops its folded cells (R2 N5)', () => {
  const data = Array.from({ length: 6_000 }, (_, i) => ({
    id: i,
    c: `${['Bangkok', 'São Paulo', 'Zürich'][i % 3]} ${i}`,
  }))

  it('set -> clear -> set folds again and matches the same rows', () => {
    const want = data.filter((r) => matches(r.c, 'ban')).map((r) => r.id)
    const t = table(data)
    const count = countFolds()
    t.setColumnFilter('c', { type: 'contains', value: 'ban' })
    expect(ids(t)).toEqual(want)
    expect(count.calls).toBe(6_000 + 1)
    t.setColumnFilter('c', undefined as never)
    expect(ids(t)).toHaveLength(6_000)
    count.calls = 0
    t.setColumnFilter('c', { type: 'contains', value: 'ban' })
    expect(ids(t)).toEqual(want)
    expect(count.calls).toBe(6_000 + 1)
  })

  it('a contains filter replaced by another kind drops the folded cells; a keystroke keeps them', () => {
    const want = data.filter((r) => matches(r.c, 'zü')).map((r) => r.id)
    const t = table(data)
    const count = countFolds()
    t.setColumnFilter('c', { type: 'contains', value: 'z' })
    t.setColumnFilter('c', { type: 'contains', value: 'zü' })
    expect(ids(t)).toEqual(want)
    // The second keystroke read the folded cells.
    expect(count.calls).toBe(6_000 + 2)
    t.setColumnFilter('c', { type: 'equals', value: 'Zürich 2' })
    expect(ids(t)).toEqual([2])
    count.calls = 0
    t.setColumnFilter('c', { type: 'contains', value: 'zü' })
    expect(ids(t)).toEqual(want)
    expect(count.calls).toBe(6_000 + 1)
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
