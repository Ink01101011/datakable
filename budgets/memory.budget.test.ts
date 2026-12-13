import {
  columnFilters,
  createDefaultFeatures,
  createTable,
  pagination,
  search,
  sorting,
  validity,
} from '@datakable/core'
import { describe, expect, it } from 'vitest'
import { measureWarm } from './measure'
import { mixedUsers } from './mixed-users'

// §9.3 "Pipeline memory at 100k rows (excluding source data) ≤ 5 MB" with the REAL default preset
// (columnFilters, validity, search, sorting, pagination) from the built `@datakable/core`, in
// production mode (T37). Memory = JS heap + typed-array backing stores after full GCs, taken
// after the source data exists and while the table is alive: what the table adds on top of `data`.
// Warm code (owner decision on R2 N2, 2026-11-23): each scenario runs five times first on its own
// data of the same shape and size, then once on 64 rows (measureWarm), so a reading is the table's
// state, not one-time code cost, and does not depend on which tests ran before it.
//
// When the reading is taken (owner decision on #135, 2026-12-13): ONE TASK AFTER the scenario's
// last step (measureWarm awaits `settledHeap()`: three timer turns, then the full collections),
// as a page is between two interactions, not in the task that ran the scenario. Since 2.4.0 the
// index of every row (4 bytes per row, 0.38 MB at 100k) is held by a WeakRef once a filter has
// removed rows, and a WeakRef keeps its target to the end of the task that read it; in Node no
// work is sliced, so a scenario is one task and a same-task reading counted that array although
// the table no longer holds it. The table did not change with this: on the same build (Node 22),
// the 19 scenarios with a filter that removes rows read 0.36 to 0.40 MB lower than the same-task
// reading (e.g. filter + sort, paginated: 1.89 -> 1.52 MB), the 7 others the same within
// 0.02 MB. The budget (5 MB) is unchanged. `contains.gc.test.ts` and first-table.budget.test.ts
// already read this way.
//
// Scenarios: 100k rows `{ id, age, name }`, all columns derived (zero-config), filter `age ≥ 10`
// (90k rows kept), sort by `age`; then the default page of 10 rows, a client search on top, or no
// pagination (90k visible rows). Every scenario is held to the 5 MB spec budget (F2): `rows` builds
// a Row only when its index is read, and search keeps no per-row projection (search-index.ts).

const N = 100_000
type R = { id: number; age: number; name: string }
const makeData = (): R[] =>
  Array.from({ length: N }, (_, i) => ({ id: i, age: (i * 7919) % 100, name: `name ${i}` }))

const BUDGET_MB = 5

const WORDS = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel', 'india']
/** 100k rows of one text column, `words` words per cell. */
const longText = (words: number) =>
  Array.from({ length: N }, (_, i) => ({
    id: i,
    text: Array.from({ length: words }, (_, j) => WORDS[(i * 31 + j * 7) % WORDS.length]).join(' '),
  }))

function preset(data: R[]) {
  return createTable({ data, rowKey: 'id', features: createDefaultFeatures(), onDiagnostic() {} })
}

describe('§9.3 pipeline memory, real default preset, 100k rows (dist, production)', () => {
  it(`filter + sort, paginated (10 rows): ≤ ${BUDGET_MB} MB`, async () => {
    const fresh = () => makeData()
    const data = fresh()
    const { mb, value: t } = await measureWarm(data, fresh, (data) => {
      const t = preset(data)
      t.getRowModel()
      t.setColumnFilter('age', { type: 'range', value: { min: 10 } })
      t.toggleSort('age')
      t.getRowModel()
      return t
    })
    const m = t.getRowModel()
    console.info(`[§9.3 memory] filter+sort, paginated: ${mb.toFixed(2)} MB (budget ${BUDGET_MB})`)
    expect(m.rows).toHaveLength(10)
    expect(m.filteredCount).toBe(data.filter((r) => r.age >= 10).length)
    expect(mb).toBeLessThanOrEqual(BUDGET_MB)
    expect(t.getData()).toBe(data)
  })

  it(`client search applied: ≤ ${BUDGET_MB} MB`, async () => {
    const fresh = () => makeData()
    const data = fresh()
    const { mb, value: t } = await measureWarm(data, fresh, async (data) => {
      const t = preset(data)
      t.getRowModel()
      t.setColumnFilter('age', { type: 'range', value: { min: 10 } })
      t.toggleSort('age')
      await expect(t.setSearch('name 99')).resolves.toEqual({ status: 'applied' })
      t.getRowModel()
      return t
    })
    const m = t.getRowModel()
    console.info(`[§9.3 memory] filter+sort+search: ${mb.toFixed(2)} MB (budget ${BUDGET_MB})`)
    expect(t.getState().search.query).toBe('name 99')
    expect(m.filteredCount).toBeGreaterThan(0)
    expect(mb).toBeLessThanOrEqual(BUDGET_MB)
    expect(t.getData()).toBe(data)
  })

  // #96 (a): a one-word query with fuzzy matching on is matched against each word of a cell too
  // (ex-search's fuzzyMode 'word'), and keeps ex-search's word index of this data version (the
  // word offsets of each cell of two words or more: `name 123` is one), so later keystrokes split
  // no cell again. ex-search 1.2.1's index (16 B per two-word cell) measured 5.57 MB here and
  // 5.08 MB in the PVT shape below; 2.1.1's is about 1.6 B per value (#124).
  it(`client search, one-word query (word index kept): ≤ ${BUDGET_MB} MB`, async () => {
    const fresh = () => makeData()
    const data = fresh()
    const { mb, value: t } = await measureWarm(data, fresh, async (data) => {
      const t = preset(data)
      t.getRowModel()
      t.setColumnFilter('age', { type: 'range', value: { min: 10 } })
      t.toggleSort('age')
      await expect(t.setSearch('nane')).resolves.toEqual({ status: 'applied' })
      t.getRowModel()
      return t
    })
    const m = t.getRowModel()
    console.info(
      `[§9.3 memory] filter+sort+one-word search: ${mb.toFixed(2)} MB (budget ${BUDGET_MB})`,
    )
    expect(m.filteredCount).toBeGreaterThan(0)
    expect(mb).toBeLessThanOrEqual(BUDGET_MB)
    expect(t.getData()).toBe(data)
  })

  // #123: above `fuzzyMaxRows` rows the same one-word query is matched as with
  // `fuzzyMaxDistance: 0`: whole values only, no word index kept for this data version.
  it(`client search, one-word query above fuzzyMaxRows (no word index): ≤ ${BUDGET_MB} MB`, async () => {
    const fresh = () => makeData()
    const data = fresh()
    const { mb, value: t } = await measureWarm(data, fresh, async (data) => {
      const t = createTable({
        data,
        rowKey: 'id',
        features: [
          columnFilters(),
          validity(),
          search({ fuzzyMaxRows: 50_000 }),
          sorting(),
          pagination(),
        ],
        onDiagnostic() {},
      })
      t.getRowModel()
      t.setColumnFilter('age', { type: 'range', value: { min: 10 } })
      t.toggleSort('age')
      await expect(t.setSearch('nane')).resolves.toEqual({ status: 'applied' })
      t.getRowModel()
      return t
    })
    console.info(
      `[§9.3 memory] filter+sort+one-word search, fuzzyMaxRows 50k: ${mb.toFixed(2)} MB (budget ${BUDGET_MB})`,
    )
    // Typos stop matching above the limit: 'nane' is no substring of 'name …'.
    expect(t.getRowModel().filteredCount).toBe(0)
    expect(mb).toBeLessThanOrEqual(BUDGET_MB)
    expect(t.getData()).toBe(data)
  })

  // #27: zero-config search over the PVT data shape (ten mixed-type fields). Only the columns of
  // primitives are searched (strings, nullable numbers, number | string, booleans): seven here;
  // `joined` (Date | string), `tags` (arrays) and `address` (objects) need a `search` weight. A
  // primitive key column is read from the rows while matching: no values array, no formatted copy.
  it(`zero-config search, the 10-column PVT shape: ≤ ${BUDGET_MB} MB`, async () => {
    const fresh = () => mixedUsers(N)
    const data = fresh()
    const { mb, value: t } = await measureWarm(data, fresh, async (data) => {
      const t = createTable({
        data,
        rowKey: 'id',
        features: createDefaultFeatures(),
        onDiagnostic() {},
      })
      t.getRowModel()
      await expect(t.setSearch('user 12')).resolves.toEqual({ status: 'applied' })
      return t
    })
    console.info(`[§9.3 memory] zero-config search, 10-column PVT shape: ${mb.toFixed(2)} MB`)
    expect(t.getRowModel().filteredCount).toBeGreaterThan(0)
    expect(mb).toBeLessThanOrEqual(BUDGET_MB)
    expect(t.getData()).toBe(data)
  })

  it(`zero-config one-word search (word index kept), the 10-column PVT shape: ≤ ${BUDGET_MB} MB`, async () => {
    const fresh = () => mixedUsers(N)
    const data = fresh()
    const { mb, value: t } = await measureWarm(data, fresh, async (data) => {
      const t = createTable({
        data,
        rowKey: 'id',
        features: createDefaultFeatures(),
        onDiagnostic() {},
      })
      t.getRowModel()
      await expect(t.setSearch('bangkok')).resolves.toEqual({ status: 'applied' })
      return t
    })
    console.info(`[§9.3 memory] zero-config one-word search, PVT shape: ${mb.toFixed(2)} MB`)
    expect(t.getRowModel().filteredCount).toBeGreaterThan(0)
    expect(mb).toBeLessThanOrEqual(BUDGET_MB)
    expect(t.getData()).toBe(data)
  })

  // R F1: the word index costs about 1 byte per word of a multi-word cell, so long text would keep
  // MBs (30 words per cell: 6.22 MB, 100 words: 13.03 MB before the cap). It is kept up to a cap
  // per data array; the blocks over it are split again on each keystroke.
  for (const words of [30, 100]) {
    it(`one searched column of ${words} words per cell, one-word queries: ≤ ${BUDGET_MB} MB`, async () => {
      const fresh = () => longText(words)
      const data = fresh()
      const { mb, value: t } = await measureWarm(data, fresh, async (data) => {
        const t = createTable({
          data,
          rowKey: 'id',
          columns: [{ key: 'id' }, { key: 'text', search: 1 }],
          features: createDefaultFeatures(),
          onDiagnostic() {},
        })
        t.getRowModel()
        await expect(t.setSearch('hotell')).resolves.toEqual({ status: 'applied' })
        await expect(t.setSearch('hotelx')).resolves.toEqual({ status: 'applied' })
        t.getRowModel()
        return t
      })
      console.info(
        `[§9.3 memory] one-word search, ${words} words per cell: ${mb.toFixed(2)} MB (budget ${BUDGET_MB})`,
      )
      expect(t.getRowModel().filteredCount).toBeGreaterThan(0)
      expect(mb).toBeLessThanOrEqual(BUDGET_MB)
      expect(t.getData()).toBe(data)
    })
  }

  // #136: ex-search 2.2 keys a Map by the texts of a key whose texts repeat (its dictionaries), and
  // V8 then internalizes equal strings: the data itself shrinks while the table is built. A scenario
  // over such data internalizes its strings before the first reading, so the reading is what the
  // table keeps, not the data shrinking. A property key, not a `Map` key (FIX9): Node 26 (V8 14.6)
  // internalizes a `Map` key, Node 22 (V8 12.4, the CI's Node) hashes a concatenated one as it is,
  // so the data stayed concatenated there and grew while the table folded and tokenized it: (g)
  // read 5.28 MB on Node 22 against 4.41 on Node 26, 4.44 with a property key.
  const internalized = <D extends object>(data: D[]) => {
    const seen: Record<string, number> = {}
    for (const r of data) for (const v of Object.values(r)) if (typeof v === 'string') seen[v] = 1
    return data
  }

  // R2 N1: filter (age ≥ 10) + sort (age) + one-word queries over multi-word text, the kept word
  // index on top of the per-row search state (scores, hashes) and the filter and sort state. A broad
  // query (`hotell` → `hotelx`: most rows) and a selective one (`lopez` → `lopex`: a third).
  const textTable = (words: number, cols: number) =>
    Array.from({ length: N }, (_, i) => {
      const o: { id: number; age: number; [text: string]: string | number } = {
        id: i,
        age: (i * 7919) % 100,
      }
      for (let c = 0; c < cols; c++) {
        o[`t${c}`] = Array.from(
          { length: words || 2 + (i % 2) },
          (_, j) => WORDS[(i * 31 + j * 7 + c * 3) % WORDS.length],
        ).join(' ')
      }
      o.name = `name ${i}`
      o.city = `${['Lopez', 'Paris', 'Oslo'][i % 3]} ${i % 97}`
      return o
    })
  for (const [label, words, cols] of [
    ['4 columns of 2-3 words', 0, 4],
    ['one column of 30 words', 30, 1],
  ] as const) {
    for (const [q1, q2] of [
      ['hotell', 'hotelx'],
      ['lopez', 'lopex'],
    ] as const) {
      // R F3 (2.3.0 review): over data that was not internalized the 4-column readings went
      // negative (-0.10 / -0.55 MB: the data shrank, see #136 below), asserting nothing; that
      // data is internalized first, as in the #136 scenarios.
      it(`filter + sort + one-word queries (${q1}), ${label} + name / city: ≤ ${BUDGET_MB} MB`, async () => {
        const fresh = () =>
          cols > 1 ? internalized(textTable(words, cols)) : textTable(words, cols)
        const data = fresh()
        const { mb, value: t } = await measureWarm(data, fresh, async (data) => {
          const t = createTable({
            data,
            rowKey: 'id',
            columns: [
              { key: 'id' },
              ...Array.from({ length: cols }, (_, c) => ({ key: `t${c}`, search: 1 })),
              { key: 'name', search: 1 },
              { key: 'city', search: 1 },
              { key: 'age' },
            ],
            features: createDefaultFeatures(),
            onDiagnostic() {},
          })
          t.getRowModel()
          t.setColumnFilter('age', { type: 'range', value: { min: 10 } })
          t.toggleSort('age')
          await expect(t.setSearch(q1)).resolves.toEqual({ status: 'applied' })
          await expect(t.setSearch(q2)).resolves.toEqual({ status: 'applied' })
          t.getRowModel()
          return t
        })
        console.info(
          `[§9.3 memory] filter+sort+one-word (${q1}), ${label}: ${mb.toFixed(2)} MB, ` +
            `${t.getRowModel().filteredCount} hits (budget ${BUDGET_MB})`,
        )
        expect(t.getRowModel().filteredCount).toBeGreaterThan(0)
        expect(mb).toBeLessThanOrEqual(BUDGET_MB)
        expect(t.getData()).toBe(data)
      })
    }
  }

  // #136: the data's strings are internalized before the first reading (see `internalized`; the
  // 4-column scenarios above read 0.4 and -0.3 MB without it), so the reading is what the table
  // keeps: the word index, the dictionaries
  // (one id per row and repeating key, and its distinct texts) and the per-row state, with filter
  // and sort. A query with spaces matches whole values: no engine keeps anything for it.
  const STATUS = ['active', 'pending', 'closed', 'archived', 'on hold']
  const statusTable = () =>
    Array.from({ length: N }, (_, i) => ({
      id: i,
      age: (i * 7919) % 100,
      name: `${WORDS[(i * 7) % 9]} ${WORDS[(i * 13) % 9]} ${i}`,
      city: `City ${(i * 2654435761) % 40}`,
      status: STATUS[i % 5] as string,
    }))
  for (const [label, make, queries] of [
    ['4 columns of 2-3 words, one-word', () => textTable(0, 4), ['hotell', 'hotelx']],
    ['4 columns of 2-3 words, one-word (lopez)', () => textTable(0, 4), ['lopez', 'lopex']],
    ['4 columns of 2-3 words, words', () => textTable(0, 4), ['hotel foxtrot', 'hotel foxtro']],
    ['one column of 30 words, one-word', () => textTable(30, 1), ['hotell', 'hotelx']],
    ['name / city / status, one-word', statusTable, ['activ', 'pendng']],
    ['name / city / status, words', statusTable, ['city 1', 'city 12']],
  ] as const) {
    it(`filter + sort + queries (${label}), data internalized first: ≤ ${BUDGET_MB} MB`, async () => {
      const fresh = () => internalized<Record<string, string | number>>(make())
      const data = fresh()
      const { mb, value: t } = await measureWarm(data, fresh, async (data) => {
        const t = createTable({
          data,
          rowKey: 'id',
          features: createDefaultFeatures(),
          onDiagnostic() {},
        })
        t.getRowModel()
        t.setColumnFilter('age', { type: 'range', value: { min: 10 } } as never)
        t.toggleSort('age')
        for (const q of queries) {
          await expect(t.setSearch(q)).resolves.toEqual({ status: 'applied' })
        }
        t.getRowModel()
        return t
      })
      console.info(
        `[§9.3 memory] filter+sort+${label}, internalized: ${mb.toFixed(2)} MB, ` +
          `${t.getRowModel().filteredCount} hits (budget ${BUDGET_MB})`,
      )
      expect(t.getRowModel().filteredCount).toBeGreaterThan(0)
      expect(mb).toBeLessThanOrEqual(BUDGET_MB)
      expect(t.getData()).toBe(data)
    })
  }

  it(`zero-config filter + sort + one-word query, the 10-column PVT shape: ≤ ${BUDGET_MB} MB`, async () => {
    const fresh = () => mixedUsers(N)
    const data = fresh()
    const { mb, value: t } = await measureWarm(data, fresh, async (data) => {
      const t = createTable({
        data,
        rowKey: 'id',
        features: createDefaultFeatures(),
        onDiagnostic() {},
      })
      t.getRowModel()
      t.setColumnFilter('age', { type: 'range', value: { min: 20 } })
      t.toggleSort('age')
      await expect(t.setSearch('usr')).resolves.toEqual({ status: 'applied' })
      t.getRowModel()
      return t
    })
    console.info(`[§9.3 memory] zero-config filter+sort+one-word, PVT shape: ${mb.toFixed(2)} MB`)
    expect(t.getRowModel().filteredCount).toBeGreaterThan(0)
    expect(mb).toBeLessThanOrEqual(BUDGET_MB)
    expect(t.getData()).toBe(data)
  })

  // #135: combinations the scenarios above did not cover. (a) / (b): two broad one-word keystrokes
  // over the PVT shape with a sort; the second kept 2 × 4 B per hit more than the first (a sliced
  // job's finished generator held the run that started it, pipeline/slice.ts). (c): one 30-word
  // column on top. (d): a multi-sort on two string columns (collation ranks) with range and
  // contains filters and a one-word query; (e): one string sort with a filter and a query; (f): the
  // same with a contains filter and two keystrokes (R F1, 2.3.0); (g): (f) sorted by a number
  // column instead (R2 N1, 2.3.0). The data's strings are internalized first (see #136 above): the
  // reading is the table's. Warm readings (measureWarm, one task later): (a) 3.46, (b) 3.65,
  // (c) 3.37, (e) 4.60, (g) 3.85 MB (5 runs, Node 22, within 0.01 MB).
  const SETTLE_TURNS = 200
  /** Waits until no sliced job (collation ranks) is pending: the reading is of the sorted model. */
  const settled = async (t: { getRowModel(): { status: string } }) => {
    for (let k = 0; k < SETTLE_TURNS && t.getRowModel().status === 'pending'; k++) {
      await new Promise((r) => setTimeout(r, 0))
    }
    expect(t.getRowModel().status).not.toBe('pending')
  }
  const withDescription = () =>
    mixedUsers(N).map((r, i) => ({
      ...r,
      description: Array.from(
        { length: 30 },
        (_, j) => WORDS[(i * 31 + j * 7) % WORDS.length],
      ).join(' '),
    }))
  type PvtRow = ReturnType<typeof mixedUsers>[number] & { description?: string }
  const pvt = () => mixedUsers(N)
  for (const [label, make, filters, sort, queries] of [
    ['(a) PVT, filter + sort (age), usr -> user', pvt, ['age'], ['age'], ['usr', 'user']],
    ['(b) PVT, sort (age), usr -> user', pvt, [], ['age'], ['usr', 'user']],
    [
      '(c) PVT + one 30-word column, filter + sort (age), hotell -> hotelx',
      withDescription,
      ['age'],
      ['age'],
      ['hotell', 'hotelx'],
    ],
    [
      '(d) PVT, multi-sort (name, city) + range and contains filters, usr',
      pvt,
      ['age', 'city'],
      ['name', 'city'],
      ['usr'],
    ],
    ['(e) PVT, filter + sort (name), usr', pvt, ['age'], ['name'], ['usr']],
    [
      '(f) PVT, range and contains filters + sort (name), usr -> user',
      pvt,
      ['age', 'city'],
      ['name'],
      ['usr', 'user'],
    ],
    [
      '(g) PVT, range and contains filters + sort (age), usr -> user',
      pvt,
      ['age', 'city'],
      ['age'],
      ['usr', 'user'],
    ],
  ] as const) {
    // #135: (g) is held to the budget (owner 2026-11-25); (e) is held to it since the reading is
    // taken one task later (owner 2026-12-13, see the top of this file): 4.60 MB in 5 runs of
    // this file (4.98 MB read in the scenario's own task; 2.3.0: 5.05 MB).
    // (d) and (f) are OUTSIDE the 5 MB promise (owner decision 2026-12-13, spec §9.3): a sort by
    // a string column of many distinct values together with a `contains` filter. They stay
    // measured, not enforced (made live in a scratch copy): in 5 runs of this file, Node 22,
    // (d) 5.08 MB every run, (f) 4.96 to 5.00 MB; FIX1, 3 runs of this file: (d) 5.08, (f) 4.99 MB
    // each run, and 3 runs of (d) to (g) alone: (d) 5.13 to 5.14, (f) 4.98 to 5.01 MB. (f) reads at
    // or under 5 MB but with no margin, so it stays skipped too. 2.2.0, warm, outside the harness: (d) 10.69, (f) 10.21 MB.
    // What they keep is no copy that is cheap to rebuild: of a string sort by `name` (100k
    // distinct) the column's values (0.76 MB, kept by the column cache and read by the next data
    // version's ranks) and its ranks (0.38 MB, 4 bytes per row above 65,535 distinct strings); of
    // a `contains` filter, the column's values and an id per row; of the search, its scores. (g)
    // reads under 5 MB since R3: a `contains` filter over six cities keeps a byte per row, not a
    // pointer per row.
    const test = /^\((d|f)\)/.test(label) ? it.skip : it
    test(`#135 ${label}, data internalized first: ≤ ${BUDGET_MB} MB`, async () => {
      const fresh = () => internalized<PvtRow>(make())
      const data = fresh()
      const { mb, value: t } = await measureWarm(data, fresh, async (data) => {
        const t = createTable({
          data,
          rowKey: 'id',
          features: createDefaultFeatures(),
          onDiagnostic() {},
        })
        t.getRowModel()
        if (filters.includes('age' as never)) {
          t.setColumnFilter('age', { type: 'range', value: { min: 20 } })
        }
        if (filters.includes('city' as never)) {
          t.setColumnFilter('city', { type: 'contains', value: 'a' })
        }
        sort.forEach((id, k) => {
          t.toggleSort(id, k > 0 ? { multi: true } : undefined)
        })
        await settled(t)
        for (const q of queries) {
          await expect(t.setSearch(q)).resolves.toEqual({ status: 'applied' })
        }
        await settled(t)
        return t
      })
      const m = t.getRowModel()
      console.info(
        `[§9.3 memory] #135 ${label}: ${mb.toFixed(2)} MB, ${m.filteredCount} hits (budget ${BUDGET_MB})`,
      )
      expect(t.getState().sorting.by.map((e) => e.id)).toEqual(sort)
      expect(m.filteredCount).toBeGreaterThan(0)
      expect(mb).toBeLessThanOrEqual(BUDGET_MB)
      expect(t.getData()).toBe(data)
    })
  }

  // A string sort keeps the column's collation-rank state across data versions (#95): the ranks
  // and the distinct strings in rank order, no string → id map (100k distinct names: 7.86 MB).
  it(`string sort by name (100k distinct strings), paginated: ≤ ${BUDGET_MB} MB`, async () => {
    const fresh = () => makeData()
    const data = fresh()
    const { mb, value: t } = await measureWarm(data, fresh, (data) => {
      const t = preset(data)
      t.toggleSort('name')
      t.getRowModel()
      return t
    })
    const m = t.getRowModel()
    console.info(`[§9.3 memory] sort by name: ${mb.toFixed(2)} MB (budget ${BUDGET_MB})`)
    expect(m.rows).toHaveLength(10)
    expect(mb).toBeLessThanOrEqual(BUDGET_MB)
    expect(t.getData()).toBe(data)
  })

  // A column that leaves the sort drops its rank state (review finding F2: name then city stayed
  // over 5 MB).
  it(`string sort by name, then by city, paginated: ≤ ${BUDGET_MB} MB`, async () => {
    const fresh = () => makeData().map((r, i) => ({ ...r, city: `city ${i % 997}` }))
    const data = fresh()
    const { mb, value: t } = await measureWarm(data, fresh, (data) => {
      const t = createTable({
        data,
        rowKey: 'id',
        features: createDefaultFeatures(),
        onDiagnostic() {},
      })
      t.toggleSort('name')
      t.getRowModel()
      t.toggleSort('city')
      t.getRowModel()
      return t
    })
    const m = t.getRowModel()
    console.info(`[§9.3 memory] sort name then city: ${mb.toFixed(2)} MB (budget ${BUDGET_MB})`)
    expect(t.getState().sorting.by).toEqual([{ id: 'city', desc: false }])
    expect(m.rows).toHaveLength(10)
    expect(mb).toBeLessThanOrEqual(BUDGET_MB)
    expect(t.getData()).toBe(data)
  })

  it(`filter + sort, unpaginated (90k visible rows): ≤ ${BUDGET_MB} MB`, async () => {
    const fresh = () => makeData()
    const data = fresh()
    const { mb, value: t } = await measureWarm(data, fresh, (data) => {
      const t = preset(data)
      t.setPageSize(N)
      t.setColumnFilter('age', { type: 'range', value: { min: 10 } })
      t.toggleSort('age')
      t.getRowModel()
      return t
    })
    const m = t.getRowModel()
    console.info(
      `[§9.3 memory] filter+sort, unpaginated: ${mb.toFixed(2)} MB (budget ${BUDGET_MB})`,
    )
    expect(m.rows).toHaveLength(m.filteredCount)
    expect(mb).toBeLessThanOrEqual(BUDGET_MB)
    expect(t.getData()).toBe(data)
  })
})
