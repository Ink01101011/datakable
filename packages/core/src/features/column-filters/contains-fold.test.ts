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
