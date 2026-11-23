import { describe, expect, it } from 'vitest'
import { createTable } from '../../table/create-table'
import { columnFilters } from './index'

// R2 N4 / N5 (2.3.0): what a `contains` filter keeps, measured at 100k rows (core-memory project:
// its own forked worker with --expose-gc). N4: one folded string per distinct cell text did not
// degrade gradually (0.94 MB at 1,024 distinct texts, 3.39 MB at 1,025). N5: a cleared filter kept
// its folded cells (+1.55 MB at the end of the #135 (a) scenario).
type Mem = { heapUsed: number; arrayBuffers: number }
const { process, gc } = globalThis as unknown as {
  process: { memoryUsage(): Mem }
  gc?: () => void
}
if (typeof gc !== 'function') throw new Error('contains.gc.test.ts needs --expose-gc (core-memory)')

/** JS heap + typed-array backing stores, after GCs until the array buffers stop changing. */
function used(): number {
  let last: Mem | undefined
  for (let i = 1; i <= 12; i++) {
    gc?.()
    const m = process.memoryUsage()
    if (i >= 4 && last && m.arrayBuffers === last.arrayBuffers) return m.heapUsed + m.arrayBuffers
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
 * are flattened first (a `Map` key): folding a concatenated string flattens it, and that growth of
 * the data would be read as the table's.
 */
function rows(d: number): R[] {
  const texts = Array.from({ length: d }, (_, i) => `City ${i} XyXyXyXyXy`)
  const flat = new Map<string, number>()
  for (const s of texts) flat.set(s, 1)
  return Array.from({ length: N }, (_, i) => ({ id: i, c: texts[(i * 7919) % d] as string }))
}

const table = (data: R[]) =>
  createTable({
    data,
    rowKey: 'id',
    columns: [{ key: 'id' }, { key: 'c' }],
    features: [columnFilters()],
    onDiagnostic() {},
  })

/**
 * MB kept by a table of `data` after `act` (the table alive), with the table's hits. `act` runs
 * once first on a throwaway table of `warm` (code compiled, lazily built state such as a first
 * diagnostic's catalog): the reading is what the table keeps (owner decision on R2 N2).
 */
function kept(
  data: R[],
  warm: R[],
  act: (t: ReturnType<typeof table>) => void,
): { mb: number; hits: number } {
  for (let k = 0; k < 2; k++) {
    const t = table(warm)
    t.getRowModel()
    act(t)
    t.getRowModel()
  }
  const before = used()
  const t = table(data)
  t.getRowModel()
  act(t)
  const hits = t.getRowModel().filteredCount
  const mb = (used() - before) / MB
  expect(t.getData()).toBe(data)
  return { mb, hits }
}

describe('contains memory at 100k rows (R2 N4, N5)', () => {
  it('the folded strings are shared past 1,024 distinct texts (no cliff)', () => {
    const mb: Record<number, number> = {}
    for (const d of [1_024, 1_025, 5_000, N]) {
      const data = rows(d)
      const r = kept(data, rows(d), (t) =>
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
  })

  it('a cleared contains filter keeps no more than a cleared equals filter', () => {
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
    const e1 = kept(data, rows(N), equalsCleared)
    const c = kept(data, rows(N), containsCleared)
    const e2 = kept(data, rows(N), equalsCleared)
    console.info(
      `[R2 N5] cleared equals ${e1.mb.toFixed(2)} MB, cleared contains ${c.mb.toFixed(2)} MB, ` +
        `cleared equals ${e2.mb.toFixed(2)} MB`,
    )
    expect(c.hits).toBe(N)
    expect(c.mb).toBeLessThan(Math.min(e1.mb, e2.mb) + 0.1)
  })
})
