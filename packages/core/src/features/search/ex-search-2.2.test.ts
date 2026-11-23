import { ExSearch } from 'ex-search'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTable } from '../../table/create-table'
import reference from './ex-search-2.1.1.ref.json'
import { type SearchOptions, search } from './search'
import { WORD_INDEX } from './search-index'

// #136: ex-search 2.1.1 → 2.2.0. 2.2.0 scores a key whose texts repeat once per distinct text (a
// dictionary of the key, found on the first search of an engine whose data has 1,024 rows or more;
// such a key has no word index), reads each row once and has a faster fuzzy distance. DataKable
// hands it one engine per block of rows (search-index.ts), so a block of 1,024 rows or more can get
// dictionaries and a shorter one never does. None of it may show: the rows and their order for the
// same data, options and keystrokes are those recorded with ex-search 2.1.1
// (`ex-search-2.1.1.ref.json`, written by this file run against 2.1.1 with
// `DK_WRITE_EX_SEARCH_REF=<path>`; data, never regenerated against 2.2). A step's hits are stored as
// their count, the first ids and a hash of the whole ordered list.
//
// The data: keys that repeat (dictionaries), a key that repeats in the first rows only (a
// dictionary in one block, none in the next), distinct keys, NFC / NFD, Greek, Thai and a dotted
// capital I; below and above 1,024 rows, and across several blocks. The keystrokes: one-word
// queries with typos (word index), queries with spaces (whole values), extensions (narrowing), a
// row changed in place and passed in a new array, a row changed in place in the SAME array (not
// supported, DK_DATA_MUTATED: compared only once a new array follows), and data that crosses
// `fuzzyMaxRows`.

type R = { id: number; name: string; city: string; status: string; code: string; n: number }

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
const CITIES = ['Bangkok', 'Chiang Mai', 'São Paulo', 'São Paulo', 'İstanbul', 'กรุงเทพ', 'Zürich']
const STATUS = ['active', 'Active', 'pending review', 'closed', 'on hold']

function rows(count: number, seed: number): R[] {
  const rnd = prng(seed)
  const pick = <V>(xs: readonly V[]) => xs[Math.floor(rnd() * xs.length)] as V
  return Array.from({ length: count }, (_, id) => ({
    id,
    // Repeats: 81 two-word names and 9 one-word ones.
    name: rnd() < 0.8 ? `${pick(FIRST)} ${pick(FIRST)}` : pick(FIRST),
    city: pick(CITIES),
    // Repeats in the first 1,600 rows only (a dictionary in the first block, none after).
    status: id < 1600 ? pick(STATUS) : `${pick(STATUS)} ${id}`,
    // Distinct: never a dictionary.
    code: `c${id} ${pick(FIRST)}`,
    n: Math.floor(rnd() * 4),
  }))
}

const DATA: Record<string, number> = { small: 600, mid: 3000, big: 9000 }

/** Typed one after another on one table; `@…` steps change the data. */
const STEPS = [
  'ada',
  'adx',
  'lopez',
  'lopes',
  'lop',
  '@edit-new-array',
  'lovelace',
  'lovelase',
  'chiang mai',
  'chaing',
  '@edit-same-array',
  'zurich',
  '@new-array',
  'zürich',
  'ΟΔΟΣ',
  'οδοσ',
  'naïve',
  'istanbul',
  'İstanbul',
  'กรุงเทพ',
  'active',
  'actve',
  'pending revie',
  'c12',
  'c123',
  'c1234 ada',
  '@shrink',
  'lopex',
  'garcia',
]

const COLUMNS: Record<string, readonly object[]> = {
  zero: [
    { key: 'name' as const },
    { key: 'city' as const },
    { key: 'status' as const },
    { key: 'code' as const },
    { key: 'n' as const },
  ],
  weighted: [
    { key: 'name' as const, search: 1 },
    { key: 'city' as const, search: 0.5 },
    { key: 'status' as const, search: 0.8 },
    { key: 'code' as const, search: 0.3 },
    { key: 'n' as const },
  ],
}

const OPTIONS: Record<string, SearchOptions> = {
  default: {},
  fuzzy0: { fuzzyMaxDistance: 0 },
  fuzzy1: { fuzzyMaxDistance: 1 },
  caseSensitive: { caseSensitive: true },
  strict: { threshold: 0.7 },
  loose: { threshold: 0, fuzzyMaxDistance: 2 },
  // 3,000 and 9,000 rows are above it until `@shrink` (1,000 rows): typos match again.
  fuzzyMaxRows: { fuzzyMaxRows: 2000 },
}

/** Word-index allowances: the default, and one that keeps some blocks and drops the others. */
const CAPS: Record<string, number> = { cap: WORD_INDEX.cap, small: 40_000 }

type T = {
  setSearch(q: string): Promise<unknown>
  setOptions(o: { data: readonly R[] }): void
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

/** One case: the summary of each step (`-` for a step that changes the data). */
async function typed(size: number, columns: readonly object[], opts: SearchOptions) {
  let data = rows(size, size)
  const t = createTable({
    data,
    columns: columns as never,
    // Every row on one page: the summary covers every hit.
    features: [search(opts)],
    onDiagnostic() {},
  }) as never as T
  const out: string[] = []
  let q = ''
  for (const step of STEPS) {
    if (step === '@edit-new-array' || step === '@edit-same-array') {
      // A row object changed in place: a name that repeats, one that does not, a new status.
      for (const at of [0, 7, Math.floor(size / 2), size - 1]) {
        Object.assign(data[at] as R, { name: `Lovelace Lopez ${at}`, status: 'actve' })
      }
      const r = data[3] as R
      r.name = r.name === 'Ada' ? 'ada' : 'Ada'
      if (step === '@edit-new-array') {
        data = data.slice()
        t.setOptions({ data })
      }
    } else if (step === '@new-array') {
      data = data.slice()
      t.setOptions({ data })
    } else if (step === '@shrink') {
      data = data.slice(0, 1000)
      t.setOptions({ data })
    } else q = step
    await t.setSearch(q)
    out.push(step === '@edit-same-array' ? '-' : summary(t))
  }
  return out
}

async function run() {
  const out: Record<string, string[]> = {}
  for (const [d, size] of Object.entries(DATA)) {
    for (const [c, columns] of Object.entries(COLUMNS)) {
      for (const [o, opts] of Object.entries(OPTIONS)) {
        for (const [k, cap] of Object.entries(CAPS)) {
          // The small allowance only matters where there are several blocks.
          if (k !== 'cap' && d !== 'big') continue
          WORD_INDEX.cap = cap
          out[`${d}/${c}/${o}/${k}`] = await typed(size, columns, opts)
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

describe('ex-search 2.2.0 upgrade: the same rows in the same order as 2.1.1 (#136)', () => {
  it('every case matches the 2.1.1 reference', async () => {
    // The engines ex-search built dictionaries for, by the length of their data (`_dictionaries`,
    // private: test only; missing in 2.1.1, which writes the reference).
    const engines = { dicts: [] as number[], none: [] as number[] }
    const proto = ExSearch.prototype as unknown as Record<string, () => unknown>
    const own = proto._dictionaries
    if (own) {
      vi.spyOn(proto, '_dictionaries').mockImplementation(function (this: { _data: unknown[] }) {
        const d = own.call(this)
        ;(d ? engines.dicts : engines.none).push(this._data.length)
        return d
      })
    }
    const got = await run()
    vi.restoreAllMocks()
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
    if (own) {
      // Blocks of 1,024 rows or more got dictionaries; shorter data never does.
      expect(engines.dicts.length).toBeGreaterThan(0)
      expect(Math.min(...engines.dicts)).toBeGreaterThanOrEqual(1024)
      expect(engines.none.some((n) => n < 1024)).toBe(true)
    }
    // Not vacuous: most steps hit something, and the cases differ from one another.
    const all = Object.values(got).flat()
    expect(all.filter((h) => !h.startsWith('0:') && h !== '-').length).toBeGreaterThan(
      all.length / 2,
    )
    expect(new Set(Object.values(got).map((h) => h.join('|'))).size).toBeGreaterThan(20)
  }, 120_000)
})
