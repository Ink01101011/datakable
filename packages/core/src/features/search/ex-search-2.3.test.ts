import { ExSearch } from 'ex-search'
import fc from 'fast-check'
import { afterEach, describe, expect, it } from 'vitest'
import { createTable } from '../../table/create-table'
import { columnFilters } from '../column-filters'
import reference from './ex-search-2.2.0.ref.json'
import { type SearchOptions, search } from './search'
import { rankHits, WORD_INDEX } from './search-index'

// ex-search 2.2.0 → 2.3.0 (datakable 2.4.0, X230). 2.3.0 judges a key's dictionary by the rows
// PRESENT in an engine's data, not by `data.length` (ex-search #30: none when fewer than one slot
// in eight holds a row; the 1,024-row minimum and the limit of one distinct text per 16 rows count
// the rows present), and has `immutableData` (ex-search #29), which the kept block engines use
// (search-index.ts). DataKable hands ex-search array-likes that hold only the rows of one call: a
// kept block is read in full on its first search and holds few rows (or none) on later ones, a
// block over the word-index allowance holds only the rows matched, a whole-value query has an
// engine over its rows alone. None of it may show: the rows and their order for the same data,
// options and keystrokes are those recorded with ex-search 2.2.0 (`ex-search-2.2.0.ref.json`,
// written by this file run against datakable 2.3.0's search on ex-search 2.2.0 with
// `DK_WRITE_EX_SEARCH_REF=<path>`; data, never regenerated against 2.3). A step's hits are stored
// as their count, the first ids and a hash of the whole ordered list. Same method as
// ex-search-2.2.test.ts (2.1.1 → 2.2.0), whose reference still holds too.
//
// What #30 can change here, and the data for it: four searched string columns, so a block is
// 2,048 rows and the limit is 128 distinct texts per full block. `tag` has exactly 128 texts in a
// full block (at the limit), `over` 129 (one past it), `name` and `city` repeat, `code` never
// does; sizes below, at and above 1,024 rows and around the block edges (a last block of 1,023,
// 1,024 or 1,025 rows); filters that leave a quarter of the rows and one row in twenty (under one
// in eight); the allowance at its default, lowered so only the first blocks are kept, and at zero
// (every call an engine of its own over a block with holes).

type R = {
  id: number
  name: string
  city: string
  tag: string
  over: string
  code: string
  n: number
}

/** mulberry32: the same rows on every run. */
function prng(seed: number) {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const FIRST = ['Ada', 'ada', 'Lovelace', 'Lopez', 'lopes', 'Garcia', 'ΟΔΟΣ', 'naïve', 'naïve']
const CITIES = ['Bangkok', 'Chiang Mai', 'São Paulo', 'İstanbul', 'กรุงเทพ', 'Zürich']
const KINDS = ['hotel', 'hostel', 'motel', 'lodge']

function rows(count: number, seed: number): R[] {
  const rnd = prng(seed)
  const pick = <V>(xs: readonly V[]) => xs[Math.floor(rnd() * xs.length)] as V
  return Array.from({ length: count }, (_, id) => ({
    id,
    name: rnd() < 0.8 ? `${pick(FIRST)} ${pick(FIRST)}` : pick(FIRST),
    city: pick(CITIES),
    // 128 distinct texts per 2,048 rows: at ex-search's limit of one per 16 rows, in every full
    // block and in the whole data; a short last block has more per row.
    tag: `${KINDS[((id % 128) >> 1) % 4]} zq${id % 128}`,
    // 129: one past it.
    over: `${KINDS[(id % 129) % 4]} zv${id % 129}`,
    code: `c${id} ${pick(FIRST)}`,
    // 0–3, and 9 for one row in twenty (a filter that leaves under one row in eight).
    n: id % 20 === 7 ? 9 : Math.floor(rnd() * 4),
  }))
}

const SIZES = [1000, 1023, 1024, 1025, 2048, 2049, 3071, 3072, 3073, 9000]

/** Typed one after another on one table; `@…` steps change the filter or the data. */
const STEPS = [
  'hotell',
  'l',
  'lo',
  'lop',
  'lope',
  'lopez',
  'lopex',
  '@filter-quarter',
  'ada',
  'adx',
  'zq12',
  'zq127',
  'hostel zq1',
  '@filter-rare',
  'hostel',
  'hostle',
  'zv128',
  'lodge zv7',
  'chiang mai',
  '@filter-off',
  'chiamg',
  'zv12',
  'zq1',
  '@edit-new-array',
  'lovelace',
  'lovelase',
  'actve',
  '@filter-rare',
  'İstanbul',
  'กรุงเทพ',
  '@filter-quarter',
  'οδοσ',
  'c12',
  'c123 ada',
  '@filter-off',
  'garcia',
  'zq64',
]

const columns = [
  { key: 'name' as const, search: 1 },
  { key: 'city' as const, search: 0.5 },
  { key: 'tag' as const, search: 0.8 },
  { key: 'over' as const, search: 0.8 },
  { key: 'code' as const, search: 0.6 },
  { key: 'n' as const, search: 0 },
]
/** Four searched columns: blocks of 2,048 rows. */
const COLUMNS: Record<string, readonly object[]> = {
  tag: columns.filter((c) => c.key !== 'over'),
  over: columns.filter((c) => c.key !== 'tag'),
}

const OPTIONS: Record<string, SearchOptions> = {
  default: {},
  fuzzy0: { fuzzyMaxDistance: 0 },
  fuzzy1: { fuzzyMaxDistance: 1 },
  loose: { threshold: 0, fuzzyMaxDistance: 2 },
}

/** Word-index allowances: the default, one that keeps the first blocks only, none. */
const CAPS: Record<string, number> = { cap: WORD_INDEX.cap, small: 200_000, none: 0 }

type T = {
  setSearch(q: string): Promise<unknown>
  setOptions(o: { data: readonly R[] }): void
  setColumnFilter(id: string, filter: unknown): void
  getRowModel(): { rows: readonly { index: number }[] }
}

/** cyrb53 of a string (hex). */
function hash(s: string) {
  let a = 0xdeadbeef
  let b = 0x41c6ce57
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    a = Math.imul(a ^ c, 2654435761)
    b = Math.imul(b ^ c, 1597334677)
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909)
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909)
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(16)
}

const summary = (t: T) => {
  const ids = t.getRowModel().rows.map((r) => r.index)
  return `${ids.length}:${ids.slice(0, 8).join()}:${hash(ids.join())}`
}

/** One case: the summary of each step. */
async function typed(size: number, cols: readonly object[], opts: SearchOptions) {
  let data = rows(size, size)
  const t = createTable({
    data,
    columns: cols as never,
    // Every row on one page: the summary covers every hit.
    features: [columnFilters(), search(opts)],
    onDiagnostic() {},
  }) as never as T
  const out: string[] = []
  let q = ''
  for (const step of STEPS) {
    if (step === '@filter-quarter') t.setColumnFilter('n', { type: 'range', value: { max: 0 } })
    else if (step === '@filter-rare') t.setColumnFilter('n', { type: 'range', value: { min: 9 } })
    else if (step === '@filter-off') t.setColumnFilter('n', undefined)
    else if (step === '@edit-new-array') {
      // Row objects changed in place and passed in a new array: a text of the block's dictionary
      // swapped for another, one that is new to it, a tag that takes the key past its limit.
      for (const at of [0, 7, Math.floor(size / 2), size - 1]) {
        Object.assign(data[at] as R, { name: `Lovelace Lopez ${at}`, tag: `actve zq${at + 500}` })
      }
      const r = data[3] as R
      r.name = r.name === 'Ada' ? 'ada' : 'Ada'
      data = data.slice()
      t.setOptions({ data })
    } else q = step
    await t.setSearch(q)
    out.push(summary(t))
  }
  return out
}

async function run() {
  const out: Record<string, string[]> = {}
  for (const size of SIZES) {
    for (const [c, cols] of Object.entries(COLUMNS)) {
      for (const [o, opts] of Object.entries(OPTIONS)) {
        for (const [k, cap] of Object.entries(CAPS)) {
          // A lowered allowance only matters where there are several blocks.
          if (k === 'small' && size < 9000) continue
          WORD_INDEX.cap = cap
          out[`${size}/${c}/${o}/${k}`] = await typed(size, cols, opts)
        }
      }
    }
  }
  return out
}

const CAP = WORD_INDEX.cap
afterEach(() => {
  WORD_INDEX.cap = CAP
})

describe('ex-search 2.3.0 upgrade: the same rows in the same order as 2.2.0 (X230)', () => {
  it('every case matches the 2.2.0 reference', async () => {
    const got = await run()
    // No @types/node here: declare just what is used (as feature/minified-bundle.test.ts).
    const env = (globalThis as unknown as { process: { env: Record<string, string | undefined> } })
      .process.env
    const file = env.DK_WRITE_EX_SEARCH_REF
    if (file) {
      const fs = (await import('node:fs' as string)) as {
        writeFileSync(path: string, text: string): void
      }
      fs.writeFileSync(file, `${JSON.stringify({ steps: STEPS, hits: got }, null, 2)}\n`)
    }
    expect(reference.steps).toEqual(STEPS)
    expect(Object.keys(got)).toEqual(Object.keys(reference.hits))
    for (const [k, hits] of Object.entries(got)) {
      const ref = (reference.hits as Record<string, string[]>)[k] as string[]
      for (let j = 0; j < STEPS.length; j++) {
        expect(hits[j], `${k} step ${j} "${STEPS[j]}"`).toBe(ref[j])
      }
    }
    // Not vacuous: most steps hit something, and the cases differ from one another.
    const all = Object.values(got).flat()
    expect(all.filter((h) => !h.startsWith('0:')).length).toBeGreaterThan(all.length / 2)
    expect(new Set(Object.values(got).map((h) => h.join('|'))).size).toBeGreaterThan(40)
  }, 240_000)
})

describe('ex-search 2.3.0: dictionaries are judged by the rows present (ex-search #30)', () => {
  type I = { tag: string; code: string }
  const keys = [
    { name: 'tag' as const, weight: 1 },
    { name: 'code' as const, weight: 1 },
  ]
  const item = (i: number, texts: number): I => ({ tag: `t${i % texts}`, code: `c${i}` })
  const dicts = (data: ArrayLike<I | null | undefined>) => {
    const e = new ExSearch<I>({ keys, fuzzyMode: 'word' }).setData(data as I[])
    e.search('t1')
    return (e as unknown as { _dicts: (object | null)[] | null })._dicts?.map(Boolean) ?? null
  }

  // The facts the comments in search-index.ts state (`match`, `engine`): pinned so a bump that
  // changes the rule fails here.
  it('dense data: 1,024 rows and one distinct text per 16 rows at most', () => {
    expect(dicts(Array.from({ length: 1023 }, (_, i) => item(i, 4)))).toBeNull()
    expect(dicts(Array.from({ length: 1024 }, (_, i) => item(i, 64)))).toEqual([true, false])
    expect(dicts(Array.from({ length: 1024 }, (_, i) => item(i, 65)))).toBeNull()
    expect(dicts(Array.from({ length: 2048 }, (_, i) => item(i, 128)))).toEqual([true, false])
    expect(dicts(Array.from({ length: 2048 }, (_, i) => item(i, 129)))).toBeNull()
  })

  it('an array-like with holes: the rows present are counted, not its length', () => {
    const sparse = (length: number, step: number, texts: number) => {
      const data = { length } as { length: number; [j: number]: I }
      for (let j = 0; j < length; j += step) data[j] = item(j / step, texts)
      return data
    }
    // 2,048 slots, 1,024 rows: 64 texts fit (2.2.0 allowed 128 here), 65 do not.
    expect(dicts(sparse(2048, 2, 64))).toEqual([true, false])
    expect(dicts(sparse(2048, 2, 65))).toBeNull()
    // 2,048 slots, 512 rows: under 1,024 rows present.
    expect(dicts(sparse(2048, 4, 4))).toBeNull()
    // 16,384 slots, 1,820 rows: under one slot in eight; 2,048 rows: one in eight.
    expect(dicts(sparse(16_384, 9, 4))).toBeNull()
    expect(dicts(sparse(16_384, 8, 4))).toEqual([true, false])
  })
})

describe('search: a kept block is an `immutableData` engine (X230, ex-search #29)', () => {
  // Three searched columns: 2,730 rows per block (search-index.ts). `status` and `city` repeat
  // (a dictionary in every block of 1,024 rows or more), `name` never does.
  type Q = { id: number; name: string; status: string; city: string; n: number }
  const BLOCK = 2730
  const cols = [
    { key: 'name' as const, search: 1 },
    { key: 'status' as const, search: 0.8 },
    { key: 'city' as const, search: 0.5 },
    { key: 'n' as const, search: 0 },
  ]
  const STATUS = ['active', 'Active', 'pending review', 'closed', 'on hold']
  const NAMES = ['garcia', 'lopez', 'Lopes', 'ada', 'Lovelace', 'São', 'naïve', 'naïve']
  const rowsOf = (count: number, seed: number): Q[] =>
    Array.from({ length: count }, (_, id) => {
      const x = (Math.imul(id + 1, 2654435761) ^ Math.imul(seed + 1, 40503)) >>> 0
      const w = (k: number) => NAMES[(x >>> k) % NAMES.length] as string
      return {
        id,
        name: `${w(1)} ${w(5)} r${id}`,
        status: STATUS[(x >>> 9) % STATUS.length] as string,
        // 96 texts: under one per 16 rows of a full block.
        city: `${w(13)} city${(x >>> 17) % 12}`,
        n: x % 4,
      }
    })
  type Opts = { threshold: number; fuzzyMaxDistance: number; caseSensitive: boolean }
  const make = (data: readonly Q[], opts: Opts) =>
    createTable({
      data,
      columns: cols,
      features: [columnFilters(), search(opts)],
      onDiagnostic() {},
    }) as never as T & { setOptions(o: { data: readonly Q[] }): void }
  const ids = (t: T) => t.getRowModel().rows.map((r) => r.index)

  it('a later one-word keystroke reads no cell of a column that repeats', async () => {
    const reads = { name: 0, status: 0, city: 0 }
    // Two full blocks.
    const rows = rowsOf(2 * BLOCK, 1).map((r) => {
      const o = { id: r.id, n: r.n } as Q
      for (const k of ['name', 'status', 'city'] as const) {
        Object.defineProperty(o, k, {
          enumerable: true,
          get: () => {
            reads[k]++
            return r[k]
          },
        })
      }
      return o
    })
    const opts = { threshold: 0.3, fuzzyMaxDistance: 2, caseSensitive: false }
    const t = make(rows, opts)
    await t.setSearch('lopex')
    for (const q of ['pendng', 'activ', 'city7', 'garcia']) {
      reads.name = reads.status = reads.city = 0
      await t.setSearch(q)
      // `name` has no dictionary: read once per row. The others are scored from their ids.
      expect(reads, q).toEqual({ name: rows.length, status: 0, city: 0 })
      const cold = make(rows, opts)
      await cold.setSearch(q)
      expect(ids(t), q).toEqual(ids(cold))
      expect(ids(t).length, q).toBeGreaterThan(0)
    }
    // A query with spaces matches whole values with an engine of its own: every cell, once.
    reads.name = reads.status = reads.city = 0
    await t.setSearch('on hold')
    expect(reads).toEqual({ name: rows.length, status: rows.length, city: rows.length })
  })

  /** The hits of a cold ex-search over every row that passes the filter (no blocks, no option). */
  function oracle(data: readonly Q[], opts: Opts, query: string, max: number | undefined) {
    const fold = (v: string) => {
      const n = v.normalize('NFC')
      return opts.caseSensitive ? n : n.toLowerCase()
    }
    const q = fold(query.trim())
    const items = data.flatMap((r, i) =>
      max === undefined || r.n <= max
        ? [{ i, c0: fold(r.name), c1: fold(r.status), c2: fold(r.city) }]
        : [],
    )
    const ref = new ExSearch({
      keys: [
        { name: 'c0', weight: 1 },
        { name: 'c1', weight: 0.8 },
        { name: 'c2', weight: 0.5 },
      ],
      threshold: opts.threshold,
      fuzzyMaxDistance: opts.fuzzyMaxDistance,
      caseSensitive: true,
      sortAlgorithm: 'tim',
      fuzzyMode: opts.fuzzyMaxDistance > 0 && !/\s/.test(q) ? 'word' : 'value',
    }).setData(items)
    return [...rankHits(ref.search(q) as never)]
  }

  // An index (and its kept engines) belongs to one data array: a new array gets a new one, so a
  // kept engine never sees a supported change of the values it was built from. Rows edited in
  // place and passed in a new array, replaced, inserted, deleted and moved must match like a cold
  // search; a row edited in place in the SAME array is not supported (DK_DATA_MUTATED): nothing
  // is compared until a new array follows, and then everything is.
  it('randomised: edits, inserts, deletes and moves match a cold search and a plain ex-search', async () => {
    const word = fc.constantFrom(
      'lopex',
      'lopes',
      'activ',
      'actve',
      'pendng',
      'closed',
      'city7',
      'city1',
      'naïve',
      'São',
      'r12',
      'zzz',
    )
    const spaced = fc.constantFrom('on hold', 'pending review', 'lopez city3', 'ada lovelace r5')
    const at = fc.oneof(
      fc.constantFrom(0, BLOCK - 1, BLOCK, 2 * BLOCK - 1, 2 * BLOCK, 5999),
      fc.nat({ max: 5999 }),
    )
    const step = fc.oneof(
      { weight: 4, arbitrary: fc.record({ op: fc.constant('query' as const), q: word }) },
      { weight: 1, arbitrary: fc.record({ op: fc.constant('query' as const), q: spaced }) },
      {
        weight: 1,
        arbitrary: fc.record({
          op: fc.constant('extend' as const),
          add: fc.constantFrom('a', 'z'),
        }),
      },
      {
        weight: 4,
        arbitrary: fc.record({
          op: fc.constant('edit' as const),
          at,
          // A text of the dictionary, one that is new to it, or the name alone.
          status: fc.constantFrom('closed', 'on hold', 'actve', undefined),
          how: fc.constantFrom('replace' as const, 'in-place' as const, 'same-array' as const),
        }),
      },
      { weight: 1, arbitrary: fc.record({ op: fc.constant('insert' as const), at }) },
      { weight: 1, arbitrary: fc.record({ op: fc.constant('delete' as const), at }) },
      { weight: 1, arbitrary: fc.record({ op: fc.constant('move' as const), at, to: at }) },
      { weight: 1, arbitrary: fc.record({ op: fc.constant('reverse' as const) }) },
      { weight: 1, arbitrary: fc.record({ op: fc.constant('filter' as const), max: fc.nat(3) }) },
    )
    await fc.assert(
      fc.asyncProperty(
        fc.nat(),
        word,
        fc.array(step, { minLength: 1, maxLength: 8 }),
        fc.record({
          threshold: fc.constantFrom(0.3, 0.5),
          fuzzyMaxDistance: fc.constantFrom(0, 1, 3),
          caseSensitive: fc.boolean(),
        }),
        // The default allowance, and one that keeps the first block only.
        fc.constantFrom(CAP, 120_000),
        async (seed, q0, steps, opts, cap) => {
          WORD_INDEX.cap = cap
          // Three blocks: 2,730, 2,730 and 540 rows (the last one too short for a dictionary).
          let data = rowsOf(6000, seed)
          let q: string = q0
          let max: number | undefined
          let uid = 0
          /** A row was changed in place and no new array followed yet. */
          let stale = false
          const t = make(data, opts)
          await t.setSearch(q)
          expect(ids(t), `first "${q}"`).toEqual(oracle(data, opts, q, max))
          for (const e of steps) {
            if (e.op === 'query') q = e.q
            else if (e.op === 'extend') q += e.add
            else if (e.op === 'filter') {
              max = e.max === 3 ? undefined : e.max
              t.setColumnFilter(
                'n',
                max === undefined ? undefined : { type: 'range', value: { max } },
              )
            } else {
              const i = Math.min('at' in e ? e.at : 0, data.length - 1)
              if (e.op === 'edit') {
                // Never a text the row held before (a hash of the kept scores is by text).
                const patch = {
                  name: `lopez actve u${uid++}`,
                  ...(e.status === undefined
                    ? {}
                    : { status: e.how === 'same-array' ? `${e.status} u${uid++}` : e.status }),
                }
                if (e.how === 'replace') {
                  data = data.slice()
                  data[i] = { ...(data[i] as Q), ...patch }
                } else {
                  Object.assign(data[i] as Q, patch)
                  if (e.how === 'in-place') data = data.slice()
                  else stale = true
                }
              } else {
                data = data.slice()
                if (e.op === 'insert') {
                  data.splice(i, 0, {
                    id: -1 - uid,
                    name: `ada u${uid++}`,
                    status: 'closed',
                    city: 'x',
                    n: 1,
                  })
                } else if (e.op === 'delete') data.splice(i, 1)
                else if (e.op === 'move') {
                  const [row] = data.splice(i, 1)
                  data.splice(Math.min(e.to, data.length), 0, row as Q)
                } else data.reverse()
              }
              if (e.op !== 'edit' || e.how !== 'same-array') {
                stale = false
                t.setOptions({ data })
              }
            }
            await t.setSearch(q)
            if (stale) continue
            const label = `${e.op} "${q}" cap ${cap}`
            expect(ids(t), label).toEqual(oracle(data, opts, q, max))
            WORD_INDEX.cap = CAP
            const c = make(data, opts)
            if (max !== undefined) c.setColumnFilter('n', { type: 'range', value: { max } })
            await c.setSearch(q)
            WORD_INDEX.cap = cap
            expect(ids(t), label).toEqual(ids(c))
          }
        },
      ),
      { numRuns: 12 },
    )
  }, 120_000)
})
