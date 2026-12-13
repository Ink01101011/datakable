import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTable } from '../../table/create-table'
import * as compare from './compare'
import { sorting } from './sorting'
import * as strategy from './strategy'

// R2 N3 (2.3.0): collation ranks are kept at the narrowest width (#135). A read site that met one
// kind of typed array was deoptimized by the next kind: the first sort of a second column, or a
// re-sort over cached ranks, ran up to a third slower. FIX2 made every sort read a `Float64Array`
// copy of the ranks; R3 N3: that copy cost each re-sort 16 %.
//
// Now: a comparator (a multi-column sort with a number or a `sortFn` column; since #139 a sort by
// string columns only makes a pass of integer keys per column, multi-ranks.test.ts) still gets a
// `Float64Array` copy, like an all-number column; the integer-key sorts get the ranks themselves,
// as a separate argument that `intKeys` reads at a read of its own, so the reads of column values
// never meet a rank array, and no single-column sort copies the ranks.

vi.mock('./strategy', async (load) => {
  const real = await load<typeof import('./strategy')>()
  return { ...real, intKeys: vi.fn(real.intKeys) }
})
vi.mock('./compare', async (load) => {
  const real = await load<typeof import('./compare')>()
  return { ...real, defaultIndexComparator: vi.fn(real.defaultIndexComparator) }
})

afterEach(() => {
  vi.clearAllMocks()
})

const N = 12_000
type R = { id: number; few: string | null; mid: string; many: string; sorted: string }
const data: R[] = Array.from({ length: N }, (_, i) => ({
  id: i,
  few: i % 50 === 0 ? null : `c${(i * 7) % 6}`,
  mid: `m${(i * 7919) % 300}`,
  many: `n${(i * 2654435761) % 70_000}`,
  // In order already: `auto` reads these ranks with tim (nearly sorted), through `intKeys`.
  sorted: `s${Math.floor(i / 4)}`,
}))

describe('ranked sorts: who reads which kind of array (R2 N3, R3 N3)', () => {
  it('comparators get a Float64Array whatever the rank width; intKeys the ranks apart', () => {
    const t = createTable({ data, rowKey: 'id', features: [sorting()], onDiagnostic() {} })
    for (const by of [
      [{ id: 'few', desc: false }],
      [{ id: 'mid', desc: true }],
      [{ id: 'many', desc: false }],
      [{ id: 'sorted', desc: false }],
      // With a number column (#139: string columns alone are not compared any more).
      [
        { id: 'few', desc: true },
        { id: 'mid', desc: false },
        { id: 'id', desc: false },
      ],
      [
        { id: 'id', desc: true },
        { id: 'many', desc: false },
      ],
    ] as const) {
      t.setSorting(by)
      const ids = t.getRowModel().rows.map((r) => r.original.id)
      expect(ids).toHaveLength(N)
    }
    const compared = new Set<string>()
    for (const call of vi.mocked(compare.defaultIndexComparator).mock.calls) {
      compared.add(call[0].constructor.name)
    }
    expect(vi.mocked(compare.defaultIndexComparator)).toHaveBeenCalled()
    expect([...compared]).toEqual(['Float64Array'])
    // The four single-column sorts: the column's strings as values (not read), its ranks apart.
    const keyed = vi.mocked(strategy.intKeys).mock.calls
    expect(keyed.map((call) => call[0].constructor.name)).toEqual(Array(4).fill('Array'))
    expect(keyed.map((call) => call[3]?.constructor.name)).toEqual([
      'Uint8Array',
      'Uint16Array',
      'Uint16Array',
      'Uint16Array',
    ])
  })

  it('a single-column sort makes no copy of the ranks (R3 N3)', () => {
    const t = createTable({ data, rowKey: 'id', features: [sorting()], onDiagnostic() {} })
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
      for (const id of ['few', 'mid', 'many', 'sorted'] as const) {
        for (const desc of [false, true, false]) {
          vi.clearAllMocks()
          t.setSorting([{ id, desc }])
          expect(t.getRowModel().rows).toHaveLength(N)
          expect(vi.mocked(strategy.intKeys)).toHaveBeenCalledTimes(1)
          expect(vi.mocked(compare.defaultIndexComparator)).not.toHaveBeenCalled()
        }
      }
      expect(copies).toBe(0)
      // The control: a multi-column sort that compares (a number column in it, #139) copies each
      // string column's ranks for its comparator.
      t.setSorting([
        { id: 'few', desc: false },
        { id: 'mid', desc: false },
        { id: 'id', desc: false },
      ])
      expect(t.getRowModel().rows).toHaveLength(N)
      expect(copies).toBe(2)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
