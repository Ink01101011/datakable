// The "See it work" script of the READMEs. Run it with Node 22 in a project with datakable
// installed: `node see-it-work.mjs` (no NODE_ENV, so development: diagnostics print in full).
// The output shown in the READMEs is copied from such a run.
import { createTable } from 'datakable'

const users = [
  { id: 1, name: 'Mali', age: 31, city: 'Bangkok' },
  { id: 2, name: 'Anan', age: 25, city: 'Chiang Mai' },
  { id: 3, name: 'Ploy', age: 40, city: 'Bangkok' },
  { id: 3, name: 'Niran', age: 28, city: 'Bangkok' }, // a second id 3
]

const table = createTable({ data: users, rowKey: 'id' })
table.setColumnFilter('city', { type: 'equals', value: 'Bangkok' })
table.toggleSort('age')

console.log(table.getRowModel().rows.map((r) => r.original.name))
console.log(String(table.explainRow(2)))
