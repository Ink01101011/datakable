import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTable } from '../../table/create-table'
import * as compare from './compare'
import { sorting } from './sorting'
import * as strategy from './strategy'

// R2 N3 (2.3.0): collation ranks are kept at the narrowest width (#135), but the sort reads them as
// one kind of array, `Float64Array` with `NaN` for a missing value, like an all-number column. A
// read site that met one kind of typed array was deoptimized by the next kind: the first sort of
// a second column, or a re-sort over cached ranks, ran up to a third slower.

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
type R = { id: number; few: string | null; mid: string; many: string }
const data: R[] = Array.from({ length: N }, (_, i) => ({
  id: i,
  few: i % 50 === 0 ? null : `c${(i * 7) % 6}`,
  mid: `m${(i * 7919) % 300}`,
  many: `n${(i * 2654435761) % 70_000}`,
}))

describe('ranked sorts read one kind of key array (R2 N3)', () => {
  it('integer keys and comparators get a Float64Array whatever the rank width', () => {
    const t = createTable({ data, rowKey: 'id', features: [sorting()], onDiagnostic() {} })
    const kinds = new Set<string>()
    for (const by of [
      [{ id: 'few', desc: false }],
      [{ id: 'mid', desc: true }],
      [{ id: 'many', desc: false }],
      [
        { id: 'few', desc: true },
        { id: 'mid', desc: false },
      ],
    ] as const) {
      t.setSorting(by)
      const ids = t.getRowModel().rows.map((r) => r.original.id)
      expect(ids).toHaveLength(N)
    }
    for (const call of vi.mocked(strategy.intKeys).mock.calls) kinds.add(call[0].constructor.name)
    for (const call of vi.mocked(compare.defaultIndexComparator).mock.calls) {
      kinds.add(call[0].constructor.name)
    }
    expect(vi.mocked(strategy.intKeys)).toHaveBeenCalled()
    expect(vi.mocked(compare.defaultIndexComparator)).toHaveBeenCalled()
    expect([...kinds]).toEqual(['Float64Array'])
  })
})
