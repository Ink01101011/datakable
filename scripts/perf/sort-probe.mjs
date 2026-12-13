// One reading of sorting by string columns, in ONE fresh process (#135, #139, datakable 2.4.0):
//   node scripts/perf/sort-probe.mjs <dir> <rows> [settle ms]
// <dir>: a directory `@datakable/core` resolves from (this repo's `packages/datakable` after
// `pnpm build`, or a scratch directory with a published `datakable` installed). <rows>: 100000,
// 500000. The table runs as in a page (a `document`, so it time-slices, and a `scheduler.yield`
// that ends a task). Prints one JSON line. Per interaction, the longest task and the sum of its
// tasks in ms (a task: from the input, or a resumed slice, to the next yield or to the commit):
//   sort      sort by `name` (every row its own text): collation ranks, then the sort
//   two       add `city` (six texts) to that sort: `two` is its longest task, the two-column sort
//   resort    a new data array (1 row in 100 with a new name, in place and in a new array)
//   key       a one-word keystroke with that sort on, after two others
//   filter    a range filter's new bound with the sort and the query on, after two others
// and per interaction the row count and a hash of the ordered row ids (two versions must agree
// on them). No forced gc before a timed interaction; <settle> ms (default 5) between two.
// Compare versions with scripts/perf/compare.mjs (interleaved fresh processes, medians).
import { createRequire } from 'node:module'
import { resolve } from 'node:path'

const [dir, rows, wait = '5'] = process.argv.slice(2)
const require = createRequire(resolve(dir, 'x.js'))
const N = Number(rows)

// A page: the table slices its long work, and each slice is a task.
globalThis.document ??= {}
let tasks = []
let open
const start = () => {
  open = performance.now()
}
const end = () => {
  if (open === undefined) return
  tasks.push(performance.now() - open)
  open = undefined
}
globalThis.scheduler = {
  yield() {
    end()
    return new Promise((done) =>
      setTimeout(() => {
        start()
        done()
      }, 0),
    )
  },
}

const { createTable, createDefaultFeatures } = require('@datakable/core')

const CITIES = ['Bangkok', 'Chiang Mai', 'São Paulo', 'Zürich', 'Oslo', 'Lima']
const row = (i) => ({
  id: i,
  name: `user ${(i * 2654435761) % N}`,
  city: CITIES[(i * 7) % 6],
  age: 18 + ((i * 7919) % 62),
})
let data = Array.from({ length: N }, (_, i) => row(i))
const t = createTable({ data, rowKey: 'id', features: createDefaultFeatures(), onDiagnostic() {} })
t.getRowModel() // the first row model is never sliced

/** cyrb53 of the ordered row ids. */
function hash(ids) {
  let a = 0xdeadbeef
  let b = 0x41c6ce57
  for (const i of ids) {
    a = Math.imul(a ^ i, 2654435761)
    b = Math.imul(b ^ (i >>> 3), 1597334677)
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909)
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909)
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(16)
}

const out = { node: process.version }
const order = {}
const settle = () => new Promise((done) => setTimeout(done, Number(wait)))

/** Runs one interaction until the row model is idle; `label`: reported (else a warm-up). */
async function interact(label, act) {
  await settle()
  tasks = []
  let acting = true
  let done = () => {}
  const idle = new Promise((ok) => {
    done = ok
  })
  const unsubscribe = t.subscribe(() => {
    if (acting) return // notified inside the input's own task
    const m = t.getRowModel() // the commit, as React reads it
    end()
    if (m.status === 'idle') done()
  })
  start()
  const pending = act()
  const status = t.getRowModel().status
  end()
  acting = false
  if (status !== 'idle') await idle
  await pending
  unsubscribe()
  if (!label) return
  const m = t.getRowModel()
  out[label] = Math.max(...tasks)
  out[`${label}Sum`] = tasks.reduce((a, b) => a + b, 0)
  // Every row's index would be a megabyte of JSON: the first 2,000 rows and the count.
  const ids = []
  for (let i = 0; i < Math.min(m.rows.length, 2000); i++) ids.push(m.rows[i].index)
  order[label] = `${m.filteredCount}:${hash(ids)}`
}

t.setPageSize(2000)
await interact('sort', () => t.toggleSort('name'))
await interact('two', () => t.toggleSort('city', { multi: true }))
await interact('', () => t.setSorting([{ id: 'name', desc: false }]))
await interact('resort', () => {
  const next = data.slice()
  for (let i = 0; i < N; i += 100) {
    if (i % 200) next[i].name = `user ${N + i}`
    else next[i] = { ...next[i], name: `user ${N + i}` }
  }
  data = next
  t.setOptions({ data })
})
await interact('', () => t.setSearch('us'))
await interact('', () => t.setSearch('usr'))
await interact('key', () => t.setSearch('user'))
await interact('', () => t.setColumnFilter('age', { type: 'range', value: { min: 20 } }))
await interact('', () => t.setColumnFilter('age', { type: 'range', value: { min: 30 } }))
await interact('filter', () => t.setColumnFilter('age', { type: 'range', value: { min: 40 } }))
console.log(JSON.stringify({ ...out, order }))
// The table (and the data) stays alive up to here.
t.getRowModel()
