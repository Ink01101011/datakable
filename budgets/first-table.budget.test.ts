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
// cost (compiled code, module state): 0.50 MB in 3 runs. One 100k-entry array more (0.76 MB) fails.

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
