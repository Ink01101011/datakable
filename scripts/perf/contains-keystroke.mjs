// Three keystrokes of a `contains` filter over one column of 100k rows, in ONE fresh process (#142):
//   node scripts/perf/contains-keystroke.mjs <dir> <shape> [f] [settle ms, default 200]
// <dir>: a directory `@datakable/core` resolves from (this repo's `packages/datakable` after
// `pnpm build`, or a scratch directory with a published `datakable` installed). `f`: the rows are
// parsed from JSON first (every cell a flat string of its own). Prints one JSON line: the first,
// second and third keystroke in ms (the table waits `settle` ms between them, so background work
// is done), and per keystroke the hit count and a hash of the ordered row ids (two versions must
// agree on them). No forced gc before a timed interaction. (A keystroke after a long wait is
// slower on a busy host, about threefold after 200 ms on the one #143 was measured on: the
// shapes that get their ids in the first keystroke leave no background work, a settle of 5 will do.)
// Compare versions with scripts/perf/compare.mjs (interleaved fresh processes, medians):
//   node scripts/perf/compare.mjs scripts/perf/contains-keystroke.mjs 11 v220=<dir> \
//     head=packages/datakable -- l50
import { createRequire } from 'node:module'
import { resolve } from 'node:path'

const [dir, shape, ...rest] = process.argv.slice(2)
const json = rest.includes('f')
const settle = Number(rest.find((a) => a !== 'f') ?? 200)
const require = createRequire(resolve(dir, 'x.js'))
const { createTable } = require('@datakable/core')
const { columnFilters } = require('@datakable/core/column-filters')

const N = 100_000
const WORDS = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel', 'india']
const CITIES = ['Bangkok', 'Chiang Mai', 'Phuket', 'Khon Kaen', 'Hat Yai', 'Pattaya']
const STATUS = ['Active', 'Pending approval', 'Closed']
const mix = (x) => {
  let h = Math.imul(x + 1, 2654435761)
  h = Math.imul(h ^ (h >>> 15), 2246822507)
  return (h ^ (h >>> 13)) >>> 0
}
/** Text number `t`, `len` characters: its number, then words in an order of its own. */
const text = (t, len) => {
  let s = `t${t} `
  for (let j = 0; s.length < len; j++) s += `${WORDS[mix(t * 131 + j) % WORDS.length]} `
  return s.slice(0, len)
}
/** `k` texts of `len` characters; a cell is `[head, tail]`, joined per row or once. */
const pool = (k, len, upper) =>
  Array.from({ length: k }, (_, t) => {
    const s = upper ? text(t, len).replace(/ ./g, (m) => m.toUpperCase()) : text(t, len)
    const cut = s.length >> 1
    return [s.slice(0, cut), s.slice(cut), s]
  })
/** A string of its own per row (a cons string from 13 characters, else a flat copy). */
const own = (p) => p[0] + p[1]
const few = (k, len, shared) => {
  const p = pool(k, len)
  return (i) => (shared ? p[mix(i) % k][2] : own(p[mix(i) % k]))
}

/** The three keystrokes: texts start with `t<number> `, so one text in ten matches the first. */
const TYPED = ['7', 't7', 't7 ']
const NEEDLES = { d6: ['k', 'ko', 'kok'], c6: ['k', 'ko', 'kok'], x0: ['7', '77', '777'] }

/** Per shape: the cell of row `i`. Texts are drawn at pseudo-random, not in a cycle. */
const SHAPES = {
  // The four shapes of #142 (with `f` for the fourth): 50 texts, a string of its own per row.
  k50: () => few(50, 18),
  m50: () => few(50, 56),
  l50: () => few(50, 218),
  // The same with a capital at the head of each word: folding makes a new string.
  u50: () => {
    const p = pool(50, 218, true)
    return (i) => own(p[mix(i) % 50])
  },
  // 50 texts of 14 characters, a string of its own per row.
  s50: () => few(50, 14),
  // 50 texts, the rows of a text share ONE string object (218 and 18 characters).
  j50: () => few(50, 218, true),
  j50k: () => few(50, 18, true),
  // Six city names: built per row (`d6`, with `f`: six values from JSON), or shared (`c6`).
  d6: () => {
    const p = CITIES.map((c) => [c.slice(0, 3), c.slice(3)])
    return (i) => own(p[mix(i) % 6])
  },
  c6: () => (i) => CITIES[mix(i) % 6],
  // 50 long texts, half of the rows sharing strings and half with a string of their own.
  l50mix: () => {
    const p = pool(50, 218)
    return (i) => (mix(i + 7) & 1 ? p[mix(i) % 50][2] : own(p[mix(i) % 50]))
  },
  // Many distinct texts: every row its own (`x0`), 2,000 long ones (`l2000`), and `y<k>` below.
  x0: () => (i) => `user${i}.${WORDS[i % 9]}@example.com`,
  l2000: () => few(2000, 218),
}
/**
 * Three shared statuses and `k` rows with a text of their own (#143), `<where><k>`: the last
 * rows (`e3000`, `e280`), the first (`b280`), the middle ones (`m280`), spread evenly (`v280`).
 */
const RARE = {
  e: (k) => (i) => i >= N - k,
  b: (k) => (i) => i < k,
  m: (k) => (i) => i >= (N - k) >> 1 && i < (N + k) >> 1,
  v: (k) => (i) => Math.floor(((i + 1) * k) / N) > Math.floor((i * k) / N),
}
const rare = /^([ebmv])(\d+)(?:_(\d))?(i)?$/.exec(shape)
if (rare) {
  const is = RARE[rare[1]](Number(rare[2]))
  const often = [...STATUS, ...CITIES].slice(0, Number(rare[3] ?? 3))
  // `i` (as in `e280i`): row 50 holds a text of its own too and the needles match a status, so
  // the loop has met a new text and a match before V8 compiles it. What is left to throw the
  // compiled loop away in the first keystroke is the ids getting wider.
  const early = rare[4] ? 50 : -1
  SHAPES[shape] = () => (i) =>
    is(i) || i === early ? `note ${i} ${WORDS[i % 9]}` : often[mix(i) % often.length]
  NEEDLES[shape] = rare[4] ? ['p', 'pe', 'pen'] : ['7', '77', '777']
}
// `y<k>`: `k` texts of 24 characters drawn at random, a string of its own per row.
const drawn = /^y(\d+)$/.exec(shape)
if (drawn) SHAPES[shape] = () => few(Number(drawn[1]), 24)

const make = SHAPES[shape]
if (!make) throw new Error(`shape: one of ${Object.keys(SHAPES).join(', ')}, [ebmv]<k>, y<k>`)
const cell = make()
let data = Array.from({ length: N }, (_, i) => ({ id: i, c: cell(i) }))
if (json) data = JSON.parse(JSON.stringify(data))

const t = createTable({
  data,
  columns: [{ key: 'id' }, { key: 'c' }],
  features: [columnFilters()],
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
function type(q) {
  const t0 = performance.now()
  t.setColumnFilter('c', { type: 'contains', value: q })
  const m = t.getRowModel()
  const ms = performance.now() - t0
  hits[q] = `${m.rows.length}:${hash(m.rows.map((r) => r.index))}`
  return ms
}
const wait = () => new Promise((done) => setTimeout(done, settle))

await wait()
const [q1, q2, q3] = NEEDLES[shape] ?? TYPED
const first = type(q1)
await wait()
const second = type(q2)
await wait()
const third = type(q3)
console.log(JSON.stringify({ first, second, third, hits, node: process.version }))
// The table (and the data) stays alive up to here.
t.getRowModel()
