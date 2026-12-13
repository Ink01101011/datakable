// One reading of client search over 100k rows, in ONE fresh process (X230, datakable 2.4.0):
//   node scripts/perf/search-keystroke.mjs <dir> <shape>
// <dir>: a directory `@datakable/core` resolves from (this repo's `packages/datakable` after
// `pnpm build`, or a scratch directory with a published `datakable` installed). Prints one JSON
// line: the first query (the search projection and the first match), one steady one-word keystroke
// with few hits and one with many (after eleven other keystrokes, so the code is warm and every
// kept block is built), both once more, a query with a space (whole values), the heap the table
// added, and per query the hit count and a hash of the ordered row ids (two versions must agree
// on them). No forced gc before a timed interaction.
// Compare versions with scripts/perf/compare.mjs (interleaved fresh processes, medians).
import { createRequire } from 'node:module'
import { resolve } from 'node:path'

const [dir, shape] = process.argv.slice(2)
const require = createRequire(resolve(dir, 'x.js'))
const { createTable } = require('@datakable/core')
const { search } = require('@datakable/core/search')

const N = 100_000
const WORDS = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel', 'india']
const SYL = ['ma', 'ri', 'lo', 'pez', 'ka', 'to', 'sa', 'na', 'ki', 'mo']
const SYL2 = ['ru', 'te', 'shi', 'ra', 'no', 'be', 'gu', 'da', 'yo', 'el']
/** 400 words. */
const VOCAB = SYL.flatMap((a) => SYL2.flatMap((b) => [a + b, b + a, a + a + b, b + b + a]))
const mix = (x) => {
  let h = Math.imul(x + 1, 2654435761)
  h = Math.imul(h ^ (h >>> 15), 2246822507)
  return (h ^ (h >>> 13)) >>> 0
}
const STATUS = ['active', 'pending', 'closed', 'archived', 'on hold']

/** Per shape: the rows, the searched columns, eleven warm-up queries, then the two timed ones. */
const SHAPES = {
  // 4 columns of 2-3 words, 18 distinct texts per column (the memory budget's shape): every
  // column repeats in every block of rows.
  'words4-few': {
    row: (i) => {
      const o = { id: i }
      for (let c = 0; c < 4; c++) {
        o[`t${c}`] = Array.from(
          { length: 2 + (i % 2) },
          (_, j) => WORDS[(i * 31 + j * 7 + c * 3) % WORDS.length],
        ).join(' ')
      }
      return o
    },
    keys: ['t0', 't1', 't2', 't3'],
    few: 'indai',
    many: 'hotelx',
    value: 'hotel foxtro',
  },
  // 4 columns of 2-3 words, about 3,300 distinct texts per column (ex-search's own benchmark
  // shape): no column repeats within a block of 2,048 rows.
  'words4-many': {
    row: (i) => {
      const o = { id: i }
      for (let c = 0; c < 4; c++) {
        const t = mix(i * 4 + c) % 3300
        o[`t${c}`] = Array.from(
          { length: 2 + (t % 2) },
          (_, j) => VOCAB[mix(t * 7 + j + c * 31) % VOCAB.length],
        ).join(' ')
      }
      return o
    },
    keys: ['t0', 't1', 't2', 't3'],
    few: 'pezrux',
    many: 'ma',
    value: 'maru rite',
  },
  // A column of distinct text and two that repeat (5 statuses, 40 cities).
  repeat: {
    row: (i) => ({
      id: i,
      name: `${WORDS[(i * 7) % 9]} ${WORDS[(i * 13) % 9]} ${i}`,
      city: `City ${mix(i) % 40}`,
      status: STATUS[i % 5],
    }),
    keys: ['name', 'city', 'status'],
    few: 'pendng',
    many: 'citi',
    value: 'city 12',
  },
  // One column of one short word out of 300.
  short: {
    row: (i) => ({ id: i, word: VOCAB[mix(i) % 300] }),
    keys: ['word'],
    few: 'pezrux',
    many: 'ma',
    value: 'ma ru',
  },
}
const WARM = ['alpha', 'kato', 'closd', 'bravo', 'rimaa', 'echo', 'city', 'golf', 'sana', 'delta']

const s = SHAPES[shape]
if (!s) throw new Error(`shape: one of ${Object.keys(SHAPES).join(', ')}`)
const data = Array.from({ length: N }, (_, i) => s.row(i))
const heap = () => {
  const m = process.memoryUsage()
  return m.heapUsed + m.arrayBuffers
}
if (globalThis.gc) for (let i = 0; i < 6; i++) globalThis.gc()
const before = heap()

const t = createTable({
  data,
  columns: [{ key: 'id' }, ...s.keys.map((key) => ({ key, search: 1 }))],
  features: [search()],
  onDiagnostic() {},
})
t.getRowModel()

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
const hits = {}
async function type(q) {
  const t0 = performance.now()
  await t.setSearch(q)
  const m = t.getRowModel()
  const ms = performance.now() - t0
  hits[q] = `${m.filteredCount}:${hash(m.rows.map((r) => r.index))}`
  return ms
}

const first = await type('hotell')
for (const q of WARM) await type(q)
const few = await type(s.few)
const many = await type(s.many)
// A second pass of the two, for the reading of a block that is already built and warm.
await type('alpha')
const few2 = await type(s.few)
const many2 = await type(s.many)
await type('alpha beta')
const value = await type(s.value)
let mb
if (globalThis.gc) {
  for (let i = 0; i < 8; i++) globalThis.gc()
  mb = (heap() - before) / 1048576
}
console.log(
  JSON.stringify({ shape, first, few, many, few2, many2, value, mb, hits, node: process.version }),
)
// The table (and the data) stays alive up to here.
t.getRowModel()
