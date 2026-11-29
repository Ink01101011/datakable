import { createDefaultFeatures, createTable } from '@datakable/core'
import { expect, it } from 'vitest'
import { MB, settledHeap } from './measure'
import { mixedUsers } from './mixed-users'

// R3 M3 (2.3.0): what the first table of a process leaves behind once it is destroyed. The
// memory budgets (memory.budget.test.ts) read each scenario after warm-up tables, so that the
// library's one-time cost is not counted as the table's; state of a fixed size that every new
// table replaces would then be in each baseline and in no reading. Here nothing has run before
// (each budget file has its own process): a small table of the 10-column zero-config shape with
// a filter, a sort and a query is built and destroyed, and what stays is the library's one-time
// cost (compiled code, module state): 0.51 MB in 11 runs. One 100k-entry array more (0.76 MB) fails.

/** What the first table of a process may leave behind, in MB. */
const FIRST_TABLE_MB = 0.75

it(`the first table of a process, 64 rows, built and destroyed: ≤ ${FIRST_TABLE_MB} MB`, async () => {
  const data = mixedUsers(64)
  const before = await settledHeap()
  await (async () => {
    const t = createTable({
      data,
      rowKey: 'id',
      features: createDefaultFeatures(),
      onDiagnostic() {},
    })
    t.getRowModel()
    t.setColumnFilter('age', { type: 'range', value: { min: 20 } })
    t.setColumnFilter('city', { type: 'contains', value: 'a' })
    t.toggleSort('name')
    await expect(t.setSearch('usr')).resolves.toEqual({ status: 'applied' })
    expect(t.getRowModel().filteredCount).toBeGreaterThan(0)
    t.destroy()
  })()
  const mb = ((await settledHeap()) - before) / MB
  console.info(`[§9.3 memory] the first table of a process, destroyed: ${mb.toFixed(2)} MB`)
  expect(mb).toBeLessThanOrEqual(FIRST_TABLE_MB)
})

// R4 P3 (2.3.0): state sized to the largest data a process has seen, built on first use and
// never freed (a module-level array of `data.length` entries, replaced only by a longer one).
// The 64 rows above do not show it, and in the memory budgets it is part of the first 100k
// scenario's warm residual alone, under that cap. So the same table at 100k rows, then at 200k,
// each with data of its own that is released with it:
// - after the 100k rows stays the code that a large run compiles and nothing sized to the rows:
//   0.32 to 0.34 MB in 11 runs (R5 Q4: it read -0.04 to 0.36, in two groups, until a reading was
//   confirmed after a pause, budgets/measure.ts `fullGc`; a mutant that keeps 0.19 MB per table,
//   which the lower group let pass, now fails in 11 runs of 11, at 0.52-0.53 MB);
// - the 200k rows, twice as many as any table before, leave nothing more: 0.06-0.10 MB in 11
//   runs.
// An array of one entry per row of the largest data fails both (0.76 MB for 100k rows, 0.76 MB
// more for 200k), one built for the first large table and kept fails the first.

/** What the first 100k-row table of a process may leave behind, after the small one, in MB. */
const LARGE_TABLE_MB = 0.5

/** What a destroyed table twice as large as any before it may leave behind, in MB. */
const LARGER_TABLE_MB = 0.25

/** The scenario above on `rows` rows of its own, table and data released. */
async function builtAndDestroyed(rows: number) {
  const data = mixedUsers(rows)
  const t = createTable({
    data,
    rowKey: 'id',
    features: createDefaultFeatures(),
    onDiagnostic() {},
  })
  t.getRowModel()
  t.setColumnFilter('age', { type: 'range', value: { min: 20 } })
  t.setColumnFilter('city', { type: 'contains', value: 'a' })
  t.toggleSort('name')
  // The collation ranks of the names are built in slices.
  for (let k = 0; k < 400 && t.getRowModel().status === 'pending'; k++) {
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  expect(t.getRowModel().status).not.toBe('pending')
  await expect(t.setSearch('usr')).resolves.toEqual({ status: 'applied' })
  expect(t.getRowModel().filteredCount).toBeGreaterThan(0)
  t.destroy()
}

it(`a 100k-row table, then a 200k-row one, built and destroyed: ≤ ${LARGE_TABLE_MB} and ≤ ${LARGER_TABLE_MB} MB`, async () => {
  const first = await settledHeap()
  await builtAndDestroyed(100_000)
  const before = await settledHeap()
  const large = (before - first) / MB
  console.info(`[§9.3 memory] a 100k-row table after the first, destroyed: ${large.toFixed(2)} MB`)
  await builtAndDestroyed(200_000)
  const larger = ((await settledHeap()) - before) / MB
  console.info(`[§9.3 memory] a 200k-row table after it, destroyed: ${larger.toFixed(2)} MB`)
  expect(large).toBeLessThanOrEqual(LARGE_TABLE_MB)
  expect(larger).toBeLessThanOrEqual(LARGER_TABLE_MB)
})
