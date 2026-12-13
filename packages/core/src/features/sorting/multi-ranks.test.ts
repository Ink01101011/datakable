import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTable } from '../../table/create-table'
import { columnFilters } from '../column-filters/column-filters'
import * as compare from './compare'
import { sorting } from './sorting'
import * as strategy from './strategy'

// #139: a sort by several string columns compared their collation ranks through one comparator
// per column, inside a native sort. The call from the sort's comparator to a column's is compiled
// for the comparators it has met: once a sort that also held a number column had run, a sort by
// two string columns of 500,000 rows took 104 ms on Node 26 (84 ms in 2.2.0, where ranks and
// numbers shared one comparator).
//
// Now a sort whose columns all have ranks makes one stable pass of integer keys per column, the
// last column first (each pass keeps the order of the one before among equal keys): no comparator.
// A sort with a number or a `sortFn` column still compares, ranks and numbers through the same
// comparator again.

vi.mock('./strategy', async (load) => {
  const real = await load<typeof import('./strategy')>()
  return { ...real, intKeys: vi.fn(real.intKeys), sortIntKeys: vi.fn(real.sortIntKeys) }
})
vi.mock('./compare', async (load) => {
  const real = await load<typeof import('./compare')>()
  return { ...real, defaultIndexComparator: vi.fn(real.defaultIndexComparator) }
})

afterEach(() => {
  vi.clearAllMocks()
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

type Col = 'few' | 'mid' | 'many' | 'n' | 'f'
type R = {
  id: number
  few: string | null | undefined
  mid: string | null
  many: string | null
  n: number | null
  f: string
}
type By = readonly { id: Col; desc: boolean }[]

const collator = new Intl.Collator('en', { numeric: true })
const isMissing = (v: unknown) =>
  v === null || v === undefined || (typeof v === 'number' && Number.isNaN(v))

/** The default comparator's order, stable by an explicit index tie-break, missing last both ways. */
function reference(rows: readonly R[], by: By, kept: (r: R) => boolean = () => true): number[] {
  return rows
    .map((_, i) => i)
    .filter((i) => kept(rows[i] as R))
    .sort((x, y) => {
      for (const e of by) {
        const p = (rows[x] as R)[e.id]
        const q = (rows[y] as R)[e.id]
        const mp = isMissing(p)
        const mq = isMissing(q)
        if (mp || mq) {
          if (mp !== mq) return mp ? 1 : -1
          continue
        }
        const c = compare.compareValues(p, q, collator)
        if (c !== 0) return e.desc ? -c : c
      }
      return x - y
    })
    .map((i) => (rows[i] as R).id)
}

/**
 * `few`: 5 strings, the empty one, `null` and `undefined` (1 byte per rank); `mid`: 300 strings,
 * some equal for the collator (`m07` = `m7` under `numeric`) and `null` (2 bytes); `many`: `many`
 * distinct strings and `null` (2 bytes, or 4 above 65,535); `n`: integers and `null`; `f`: a
 * string compared by a `sortFn` (its length).
 */
function rows(n: number, many: number, next: () => number): R[] {
  return Array.from({ length: n }, (_, i) => {
    const x = next()
    const m = Math.floor(next() * 300)
    return {
      id: i,
      few: x < 0.05 ? null : x < 0.08 ? undefined : x < 0.2 ? '' : `c${Math.floor(next() * 5)}`,
      mid: next() < 0.03 ? null : next() < 0.1 ? `m0${m}` : `m${m}`,
      many: i >= many && next() < 0.02 ? null : `n${i < many ? i : Math.floor(next() * many)}`,
      n: next() < 0.05 ? null : Math.floor(next() * 40),
      f: 'x'.repeat(Math.floor(next() * 4)),
    }
  })
}

const columns = [
  { key: 'few' },
  { key: 'mid' },
  { key: 'many' },
  { key: 'n' },
  { key: 'f', sortFn: (a: unknown, b: unknown) => (a as string).length - (b as string).length },
] as const

const ids = (t: { getRowModel(): { rows: readonly { original: unknown }[] } }) =>
  t.getRowModel().rows.map((r) => (r.original as R).id)

/** The algorithm of each pass of the last sort, in the order of the passes. */
const passes = () => vi.mocked(strategy.sortIntKeys).mock.calls.map((call) => call[1])

describe('a sort by several string columns: one pass of integer keys per column (#139)', () => {
  it('no comparator and no copy of the ranks, whatever their widths; not the native sort', () => {
    const data = rows(70_000, 66_000, rng(139))
    const t = createTable({
      data,
      rowKey: 'id',
      columns: columns as never,
      features: [sorting()],
      onDiagnostic() {},
    })
    // Each column's ranks first (a sort by one column), then the sorts by several.
    for (const id of ['few', 'mid', 'many'] as const) {
      t.setSorting([{ id, desc: false }])
      expect(ids(t)).toEqual(reference(data, [{ id, desc: false }]))
    }
    const F64 = Float64Array
    let copies = 0
    vi.stubGlobal(
      'Float64Array',
      new Proxy(F64, {
        construct(target, args) {
          if (ArrayBuffer.isView(args[0])) copies++
          return Reflect.construct(target, args)
        },
      }),
    )
    try {
      for (const by of [
        [
          { id: 'many', desc: false },
          { id: 'few', desc: false },
        ],
        [
          { id: 'few', desc: true },
          { id: 'many', desc: false },
        ],
        [
          { id: 'few', desc: false },
          { id: 'mid', desc: true },
          { id: 'many', desc: true },
        ],
        [
          { id: 'mid', desc: true },
          { id: 'few', desc: true },
        ],
      ] as const) {
        vi.clearAllMocks()
        t.setSorting(by)
        expect(ids(t)).toEqual(reference(data, by))
        expect(vi.mocked(compare.defaultIndexComparator)).not.toHaveBeenCalled()
        // One pass per column, the last column first, each reading that column's ranks.
        const keyed = vi.mocked(strategy.intKeys).mock.calls
        expect(keyed.map((call) => call[3]?.constructor.name)).toEqual(
          by
            .map((e) => ({ few: 'Uint8Array', mid: 'Uint16Array', many: 'Uint32Array' })[e.id])
            .reverse(),
        )
        expect(keyed.map((call) => call[2])).toEqual(by.map((e) => e.desc).reverse())
        // Each pass counts: the key range of every column is within 4 × the rows.
        expect(passes()).toEqual(by.map(() => 'counting'))
      }
      expect(copies).toBe(0)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('a pass by radix (a filter leaves few rows of many ranks) or by tim (rows in order already)', () => {
    const data = rows(70_000, 66_000, rng(1391))
    const t = createTable({
      data,
      rowKey: 'id',
      columns: columns as never,
      features: [columnFilters(), sorting()],
      onDiagnostic() {},
    })
    // About 11,600 rows kept: the key range of `many` (66,000 ranks) is above 4 × that, so `auto`
    // does not count them; from 10,000 rows it sorts them with radix.
    const kept = (r: R) => r.n !== null && r.n >= 33
    t.setColumnFilter('n' as never, { type: 'range', value: { min: 33 } } as never)
    for (const by of [
      [
        { id: 'many', desc: false },
        { id: 'few', desc: true },
      ],
      [
        { id: 'many', desc: true },
        { id: 'mid', desc: false },
      ],
      [
        { id: 'few', desc: false },
        { id: 'many', desc: true },
      ],
    ] as const) {
      vi.clearAllMocks()
      t.setSorting(by)
      expect(ids(t)).toEqual(reference(data, by, kept))
      expect(vi.mocked(compare.defaultIndexComparator)).not.toHaveBeenCalled()
      // The passes run from the last column to the first; `few` and `mid` are counted.
      expect(passes()).toEqual(by.map((e) => (e.id === 'many' ? 'radix' : 'counting')).reverse())
    }
    // Every row its own `many`, in order in the data: the first pass meets no descent (tim).
    const ordered = rows(12_000, 12_000, rng(1392))
    const o = createTable({
      data: ordered,
      rowKey: 'id',
      columns: columns as never,
      features: [sorting()],
      onDiagnostic() {},
    })
    const by = [
      { id: 'few', desc: true },
      { id: 'many', desc: false },
    ] as const
    vi.clearAllMocks()
    o.setSorting(by)
    expect(ids(o)).toEqual(reference(ordered, by))
    expect(passes()).toEqual(['tim', 'counting'])
  })

  it('a number or a sortFn column in the sort: compared, ranks and numbers alike', () => {
    const data = rows(12_000, 9000, rng(1390))
    const t = createTable({
      data,
      rowKey: 'id',
      columns: columns as never,
      features: [sorting()],
      onDiagnostic() {},
    })
    for (const by of [
      [
        { id: 'n', desc: false },
        { id: 'many', desc: false },
      ],
      [
        { id: 'few', desc: true },
        { id: 'n', desc: true },
        { id: 'mid', desc: false },
      ],
      [
        { id: 'f', desc: false },
        { id: 'few', desc: false },
      ],
    ] as const) {
      vi.clearAllMocks()
      t.setSorting(by)
      expect(ids(t)).toEqual(reference(data, by))
      expect(vi.mocked(strategy.intKeys)).not.toHaveBeenCalled()
      expect(passes()).toEqual([])
      // Ranks reach the comparator as an all-number column does: a Float64Array, NaN missing, and
      // nothing that tells the comparator they are ranks (one comparator for both, as in 2.2.0).
      const built = vi.mocked(compare.defaultIndexComparator).mock.calls
      expect(built).toHaveLength(by.filter((e) => e.id !== 'f').length)
      for (const call of built) {
        expect(call[0]).toBeInstanceOf(Float64Array)
        expect(call).toHaveLength(3)
      }
    }
    // `few` has missing values: its copy holds NaN there, and no 0.
    t.setSorting([
      { id: 'few', desc: false },
      { id: 'n', desc: false },
    ])
    vi.clearAllMocks()
    t.setSorting([
      { id: 'few', desc: true },
      { id: 'n', desc: false },
    ])
    expect(ids(t)).toEqual(
      reference(data, [
        { id: 'few', desc: true },
        { id: 'n', desc: false },
      ]),
    )
    const few = vi.mocked(compare.defaultIndexComparator).mock.calls[0]?.[0] as Float64Array
    expect(few.some(Number.isNaN)).toBe(true)
    expect(few.includes(0)).toBe(false)
  })

  it('randomised: 2 to 4 columns, both directions, filters and data versions: the comparator order', () => {
    const next = rng(13_900)
    const pick = <X>(xs: readonly X[]) => xs[Math.floor(next() * xs.length)] as X
    let keyed = 0
    let compared = 0
    for (let run = 0; run < 4; run++) {
      let data = rows(11_000 + Math.floor(next() * 2000), pick([200, 9000]), next)
      const t = createTable({
        data,
        rowKey: 'id',
        columns: columns as never,
        features: [columnFilters(), sorting()],
        onDiagnostic() {},
      })
      let kept: (r: R) => boolean = () => true
      for (let step = 0; step < 16; step++) {
        const op = next()
        if (op < 0.15) {
          const min = pick([undefined, 5, 20])
          t.setColumnFilter(
            'n',
            (min === undefined ? undefined : { type: 'range', value: { min } }) as never,
          )
          kept = min === undefined ? () => true : (r) => r.n !== null && r.n >= min
        } else if (op < 0.3) {
          // A new data version: cells edited in place (ties, missing and new strings), rows removed.
          data = data.slice()
          for (let e = 0; e < 40; e++) {
            const row = data[Math.floor(next() * data.length)] as R
            row.few = pick([null, '', 'c1', 'c9', undefined])
            row.mid = pick([null, 'm1', 'm01', 'm299', 'm300'])
            row.many = pick([null, 'n1', `n${Math.floor(next() * 20_000)}`])
          }
          if (next() < 0.5) data.splice(Math.floor(next() * data.length), 30)
          t.setOptions({ data })
        }
        // Mostly string columns only (the passes); sometimes a number or a sortFn column too.
        const pool: Col[] =
          next() < 0.75 ? ['few', 'mid', 'many'] : ['few', 'mid', 'many', 'n', 'f']
        const by: { id: Col; desc: boolean }[] = []
        const want = 2 + Math.floor(next() * Math.min(3, pool.length - 1))
        while (by.length < want) {
          const id = pick(pool)
          if (!by.some((e) => e.id === id)) by.push({ id, desc: next() < 0.5 })
        }
        vi.clearAllMocks()
        t.setSorting(by)
        expect(ids(t)).toEqual(reference(data, by, kept))
        if (vi.mocked(compare.defaultIndexComparator).mock.calls.length) compared++
        else keyed++
      }
    }
    // Both paths were taken, the passes more often.
    expect(keyed + compared).toBe(64)
    expect(keyed).toBeGreaterThan(20)
    expect(compared).toBeGreaterThan(5)
  }, 60_000)
})
