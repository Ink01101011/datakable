// One reading of a sort by two string columns, in ONE fresh process (#139, datakable 2.4.0):
//   node scripts/perf/sort-two-columns.mjs <dir> <rows> [second] [mixed | cold | mixed-cold]
// <dir>: a directory `@datakable/core` resolves from (this repo's `packages/datakable` after
// `pnpm build`, or a scratch directory with a published `datakable` installed). <rows>: 100000,
// 500000. [second]: the distinct texts of the second column, `city`: 6 (default; 1 byte per rank),
// 300 (2 bytes) or 0 (every row its own: 4 bytes above 65,535 rows). `name` is every row's own.
// [mixed]: `mixed` sorts by a number column and a string column first (`numTwo`). That is what
// made 2.3.0 slower than 2.2.0 on Node 26 in #139: its sort by two string columns then called a
// comparator per column through a call that had met two kinds of them. `cold`: the new data
// array arrives with no sort on, and the sort by `name` after it ranks every string again.
// The table runs as in a page (a `document`, so it time-slices, and a `scheduler.yield` that ends
// a task). Prints one JSON line. Per interaction, the longest task and the sum of its tasks in ms
// (a task: from the input, or a resumed slice, to the next yield or to the commit):
//   sort      sort by `name`: collation ranks (sliced), then the sort
//   numTwo    (mixed) sort by `age`, then `name`: one task
//   two       add `city` to the sort by `name`: one task, the two-column sort
//   twoDesc   sort by `city` descending, then `name`: every comparison a tie on the first column
//   resort    with the sort by `name` on, a new data array with 3 rows edited (`cold`: the
//             array first, with no sort on, then the sort by `name`)
// and per interaction the row count and a hash of the ordered row ids (two versions must agree
// on them). No forced gc before a timed interaction; 5 ms between two.
// Compare versions with scripts/perf/compare.mjs (interleaved fresh processes, medians).
import { createRequire } from 'node:module'
import { resolve } from 'node:path'

const [dir, rows, second = '6', mode = ''] = process.argv.slice(2)
const require = createRequire(resolve(dir, 'x.js'))
const N = Number(rows)
const K = Number(second) || N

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

const CITIES = ['Bangkok', 'กรุงเทพมหานคร', 'Chiang Mai', 'São Paulo', 'Zürich', '東京']
const row = (i) => ({
  id: i,
  name: `user ${(i * 2654435761) % N}`,
  city: K === 6 ? CITIES[(i * 7) % 6] : `city ${((i * 40503) % N) % K}`,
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
const settle = () => new Promise((done) => setTimeout(done, 5))

/** Runs one interaction until the row model is idle; `label`: reported (else not). */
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
  act()
  const status = t.getRowModel().status
  end()
  acting = false
  if (status !== 'idle') await idle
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

const asc = (id) => ({ id, desc: false })
t.setPageSize(2000)
await interact('sort', () => t.toggleSort('name'))
if (mode.includes('mixed')) {
  await interact('numTwo', () => t.setSorting([asc('age'), asc('name')]))
  await interact('', () => t.setSorting([asc('name')]))
}
await interact('two', () => t.toggleSort('city', { multi: true }))
await interact('twoDesc', () => t.setSorting([{ id: 'city', desc: true }, asc('name')]))
await interact('', () => t.setSorting([asc('name')]))
const edit = () => {
  const next = data.slice()
  for (const i of [1000, N >> 1, N - 1000]) next[i] = { ...next[i], name: `user ${N + i}` }
  data = next
  t.setOptions({ data })
}
if (mode.includes('cold')) {
  await interact('', () => t.clearSorting())
  await interact('', edit)
  await interact('resort', () => t.toggleSort('name'))
} else await interact('resort', edit)
console.log(JSON.stringify({ ...out, order }))
// The table (and the data) stays alive up to here.
t.getRowModel()
