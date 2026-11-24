# Performance

DataKable is built for low-end devices: the CPU time, memory and bundle bytes it uses are your
users' cost. This page lists the budgets DataKable is held to, how the table meets them (so you
know what is cheap and what is not), and what to do in your app to keep it fast: stable
references, pagination or server mode for large data, and imports that bundle only what you use.

## Budgets

These are acceptance targets of the [design spec](../superpowers/specs/2026-10-12-core-api-design.md)
(§9.3), enforced in CI against the built packages in production mode.

| Budget | Target |
| --- | --- |
| `@datakable/core` `createTable` (gzip) | ≤ 15 KB |
| `@datakable/core` `createTable` + `columnFilters` + `sorting` + `pagination` (gzip) | ≤ 24 KB |
| `datakable` `createTable`, default preset (gzip) | ≤ 27 KB |
| `datakable/react` `useDataTable`, default preset + hook (gzip) | ≤ 28.5 KB |
| `datakable/react` `<DataTable />`, default preset + component (gzip) | ≤ 32.5 KB |
| Pipeline memory at 100k rows, excluding the data itself | ≤ 5 MB (paginated, unpaginated and with a client search) |
| Interaction (type, sort, page) on 10k rows, client mode, 4x CPU throttle | < 100 ms |
| Longest task while building the search projection for 100k rows | ≤ 50 ms |
| Interceptor overhead per column batch vs a raw loop | ≤ +10% |

The memory budget is checked at 100k rows in these combinations (`budgets/memory.budget.test.ts`,
measured on the built packages in Node, production mode, with the default preset):

| Scenario (100k rows) | Measured |
| --- | --- |
| Filter + sort, paginated / unpaginated (90k visible rows) | 1.92 / 1.91 MB |
| Filter + sort + a client search: a query with spaces / a one-word query | 2.68 / 3.79 MB |
| The same one-word query above `fuzzyMaxRows` (no word index) | 2.58 MB |
| Sort by a string column (100k distinct strings) / by one string column, then another (no filter, no query) | 1.95 / 2.90 MB |
| Zero-config 10-column table: a search / a one-word search | 2.33 / 2.84 MB |
| Zero-config 10-column table, filter + sort by a number column + one one-word query | 4.62 MB |
| Zero-config 10-column table, filter + sort by a number column + two broad one-word keystrokes / sort only | 3.88 / 3.63 MB |
| The same plus one 30-word column, filter + sort by a number column + two one-word keystrokes | 3.79 MB |
| Zero-config 10-column table, range and `contains` filters + sort by a number column + two one-word keystrokes | 4.41 MB |
| One column of 30 / 100 words per cell, one-word queries | 2.05 / 2.43 MB |
| Filter + sort by a number column + one-word queries over 4 columns of two- or three-word text, a broad / a selective query | 3.72 / 3.38 MB |
| The same over one 30-word column, a broad / a selective query | 3.71 / 3.26 MB |
| The same, data internalized first: 4 columns, a broad / a selective / a query with spaces; one 30-word column | 3.69 / 3.35 / 2.92; 3.72 MB |
| The same, data internalized first, over name / city / status columns: one-word queries / queries with spaces | 3.25 / 3.27 MB |

The readings are taken with warm code: each scenario runs five times on its own data of the same
shape and size before the reading, then once on 64 rows, and those tables are released first. A
reading is what the table keeps, not the one-time cost of compiling the library's code and
building its module state, which a page pays once whatever the table holds: 0.44 to 1.12 MB for a
scenario run on its own (the harness fails a scenario whose warm-up leaves more than 1.25 MB), and
0.50 MB for the first table of a process, built on 64 rows and destroyed
(`budgets/first-table.budget.test.ts`, limit 0.75 MB). The same file then builds and destroys a
table of 100k rows and one of 200k rows, each on data of its own: they leave -0.04 to 0.36 MB and
0.05 to 0.11 MB (11 runs; limits 0.5 and 0.25 MB), so state that grows with the largest data a
page has shown cannot go unnoticed. The run on 64 rows makes a reading count
what only the most recent table keeps. V8 is told to keep the bytecode of functions that have not
run for a while (`--no-flush-bytecode`), so that a reading cannot depend on how many collections
the earlier scenarios forced. A scenario run on its own and the same scenario run after the others
in the file agree within 0.09 MB (3 runs each, for every scenario in the table and the three below).

The readings marked "data internalized first" are taken on data whose strings were internalized
first, so that they show what the table keeps, not the data shrinking while the table is built
(V8 shares equal strings once ex-search keys a map by them). Data that arrives as parsed JSON is
not internalized, and reads higher: for the zero-config 10-column table with filter, sort and two
broad keystrokes, 4.74 MB instead of 4.05 MB in the same measurement outside the budget harness
(warm code, 2 fresh processes each).

Not held to 5 MB yet (#135), two kinds of combination.

A sort by a string column with many distinct values together with a filter and a query. These
three combinations are written as budget scenarios that are measured but not enforced (skipped),
over the zero-config 10-column table, 100k rows, data internalized first:

| Combination (100k rows) | Measured |
| --- | --- |
| Range filter + sort by a string column of 100k distinct values + a one-word query | 5.01 MB |
| Range and `contains` filters + sort by a string column of 100k distinct values + two keystrokes | 5.55 MB |
| Range and `contains` filters + a sort by two string columns + a one-word query | 5.65 MB |

Outside the harness (warm code, 2 fresh processes each) the same combinations read 5.14, 5.68
and 5.75 MB with data internalized first, and 5.91, 6.47 and 6.54 MB with data that is not; in
2.2.0 they read 6.35, 10.28 and 10.72 MB (data internalized first).

A `contains` filter over a column of many distinct texts that differ from their lower case (each
folded text is then a string of its own), together with a query and a sort. The enforced scenario
above filters six cities. With the `contains` filter on another column of the same table, a range
filter, a sort by a number column and two one-word keystrokes, 100k rows:

| The `contains` filter is over | Measured | In 2.2.0 |
| --- | --- | --- |
| 5,000 distinct mixed-case texts | 4.62 MB | 8.21 MB |
| 40,000 distinct mixed-case texts | 6.32 MB | 8.28 MB |
| 65,000 distinct mixed-case texts | 8.09 MB | 8.14 MB |
| Six cities, and a second `contains` filter over 100k distinct lower-case e-mail addresses | 5.31 MB | 8.33 MB |

These are not budget scenarios. They are measured the way the harness measures, in a script of
their own: one fresh process per reading, the built package in production mode, the scenario run
five times on data of its own and once on 64 rows before the baseline, the data's strings
internalized first, the reading taken with the table alive (3 runs each, within 0.01 MB). With
data that is not internalized they read 2.55, 4.99, 8.96 and 7.69 MB (2.2.0: 9.74, 9.23, 9.02
and 10.75 MB).

What changed in 2.3.0:

- A sorted string column keeps 1, 2 or 4 bytes per row for its collation ranks (was 8) and no
  array of its distinct strings. A sort by one such column counts the ranks where they are.
- A `contains` filter keeps the folded text of its column's cells (lower case, NFC), so that a
  keystroke folds nothing. How many of the column's texts are distinct is estimated from 1,024
  cells at pseudo-random rows. When the estimate is at most 45 % of the rows, each row keeps an id
  (1 byte for up to 255 distinct texts, 2 up to 65,535, 4 above) into one folded string per
  distinct text, and a keystroke matches each distinct text once. At 100k rows that is every
  column drawn at random from up to 20,000 texts, 98 % of those drawn from 30,000, 87 % at 40,000,
  57 % at 50,000 and none at 100,000 (60 columns each).
- A column of mostly distinct texts (more than about half of its rows hold a text of their own,
  such as e-mail addresses with a placeholder in the other rows) keeps one folded string per row
  (8 bytes per row and the strings), as every column did in 2.2.0. Giving ids looks every cell up
  in a map: with 1 % of 100k rows holding one text and the others distinct, the first keystroke
  took 18.1 ms with ids and takes 7.5 ms with a string per row (9.9 ms in 2.2.0). The rows of
  the text read most often among the sampled cells share one folded string: with half of the rows
  holding "N/A", the filter keeps 4.26 MB instead of 5.41 MB.
- One `contains` filter over 100k rows of 16-character mixed-case texts keeps, with the column's
  values (kept by the column cache, as for any column a filter, sort or search has read), 3.72 MB
  less than in 2.2.0 for 6 distinct texts (1.68 MB instead of 5.40 MB), 3.58 MB less for 1,024,
  3.42 MB less for 5,000 and 2.59 MB less for 25,000. From 50,000 texts, each in two rows, the
  column keeps a string per row and reads the same 5.40 MB as 2.2.0. Measured in a script, one
  process per reading and 3 readings each: a 20,000-row table first (warm code), the texts used
  as `Map` keys before the baseline, and the reading taken one timer turn after the filter ran,
  with the table alive. Read in the same task as the filter instead, 2.2.0 reads 3.38 MB and
  2.3.0 is 0.76 MB closer to it at every size.
- A `contains` filter that is cleared, or replaced by another kind, holds its folded cells only
  weakly from there: the next full garbage collection frees them, and a filter typed back before
  that finds them and folds nothing (0.7 ms for 100k distinct texts). Typed back after a
  collection, it folds its column again: 4.0 ms for 100k distinct texts (1.0 ms in 2.2.0, which
  kept the folded cells as long as the data). A filter whose value is empty keeps the ids and
  their strings, and lets go of strings kept per row in the same way.

Sizes are measured with esbuild, minified, `process.env.NODE_ENV = "production"`, gzip; React and
DataKable's own dependencies (`exsorted`, `ex-search`, `kk-debounce`) are external. Core with
`search` as well is measured but has no budget. `datakable/styles.css` is about 1 kB gzip and is
optional. Contributors run the checks with:

```sh
pnpm build
pnpm size           # print the size of each entry
pnpm check:budgets  # sizes against their limits, then the memory and interaction budgets
```

## How the table stays fast

- **An index pipeline.** Every step (filter, search, sort, paginate) reads and returns a
  `Uint32Array` of row indices; your row objects are never copied or wrapped while the pipeline
  runs. Each step is memoised on its input and its own state slice, so changing the page does not
  filter or sort again, and typing in search does not re-run the filters.
- **`Row` objects only for what you read.** `getRowModel().rows` holds the visible rows (the
  current page), and builds each `Row` the first time you read it. An unpaginated table of 90k rows
  does not create 90k objects until you iterate them.
- **A column cache.** A column's values are read once per `data` reference, lazily, only for the
  columns a step needs (a filter, a sort, search). An all-number column is stored as a
  `Float64Array`. The cache is keyed by the data array in a `WeakMap`, so it is released with the
  data.
- **Search** builds its matcher once per data and columns (not per keystroke) and matches a chunk
  of rows at a time. A searchable key column of strings, numbers or booleans without `format` is
  read from the rows and stringified while matching: search keeps no copy of it (no values array,
  no formatted strings). An accessor column of primitives reads the column cache's values the same
  way. A column with `format`, or a date, array or object column given a `search` weight, keeps
  its formatted strings in the column cache (repeated strings share one copy): those are the
  columns whose memory grows with the row count. Without any `search` weight, only the columns of
  primitives are searched (see [Search](search.md)), so a zero-config table keeps no copy of
  its values for search (a query that is applied keeps 10 bytes per row, plus the word index
  and repeated-value ids within its allowance: see [Search](search.md)): 1.5 MB in all, before a query, for 100k rows of ten mixed-type fields (strings, nullable numbers,
  booleans, dates, arrays, nested objects), measured in Node, production build.
- **Sorting** picks a stable algorithm per sort from one scan of the keys (`algorithm: 'auto'`):
  integer and date keys go to tim / counting / radix sort, and from 10k rows a string column is
  sorted by precomputed collation ranks instead of calling `Intl.Collator` per comparison. See
  [Sorting](sorting.md).
- **Time-slicing.** Work that can take more than 50 ms on large data (the search projection,
  including formatting the searchable columns, and the collation ranks) runs in slices of a few
  milliseconds, yielding through `scheduler.yield()` (or `setTimeout` where it is missing,
  `DK_ENV_FALLBACK`). Meanwhile the row model keeps the previous
  rows with `status: 'pending'`, and it updates when the work is done. When the last slice ran
  past its time, the pipeline run that applies the result waits for the next task instead of
  lengthening that one. Slicing only happens in the browser after the first row model; the server
  and the first render compute synchronously.
- **Cell callbacks per column, not per cell.** Your `format`, `accessor`, filter `fn` and `sortBy`
  run in one `column:batch` per column per pipeline run, with an inline `try/catch`; interceptors
  and the error boundary see one call per column (when search formats a column time-sliced, one
  call per batch of 512 rows). Failures are recorded as numbers, reported once per column, and
  text is built only when something failed.
- **Bounded memory.** The diagnostics buffer keeps 100 entries, the tracer keeps the last run
  (counts, never rows), and `getInvalidRows()` stores indices and issues, not copies.
- **Development-only machinery.** Option validation, data checks, version checks, the tracer and
  the diagnostic text are removed from production builds.

## What you can do

### Keep `data` and `columns` stable

The caches and memoised steps are keyed by reference: a new `data` array means a new ingest (row
keys, schema, column cache), and a new `columns` array means the column cache and the search
matcher are rebuilt. In React, hoist `columns` out of the component (or `useMemo` them) and
memoise derived data:

```ts
// Only what is imported is bundled: the bare table, and the two features this table uses.
import { createTable } from '@datakable/core'
import { pagination } from '@datakable/core/pagination'
import { sorting } from '@datakable/core/sorting'

type Order = { id: string; total: number; placedAt: Date }
declare const orders: Order[]

const table = createTable({
  data: orders,
  rowKey: 'id',
  features: [sorting(), pagination({ pageSize: 50 })],
})
table.toggleSort('placedAt')
```

In development, `DK_UNSTABLE_COLUMNS` / `DK_UNSTABLE_OPTION` warn when a new array with the same
shape arrives on every render. See [React](react.md).

### Change data with a new array

The table notices new data by reference. Mutating the array you passed and passing it again keeps
the old caches and the old rows (development reports `DK_DATA_MUTATED`):

```tsx
import { type ColumnDef, DataTable } from 'datakable/react'
import type { ReactNode } from 'react'
import { useMemo } from 'react'

type Order = { id: string; total: number; status: 'open' | 'paid' }

// Columns compared by reference: hoisted, so every render passes the same array.
const columns: ColumnDef<Order, ReactNode>[] = [
  { key: 'id', header: 'Order' },
  { key: 'total', header: 'Total', format: (v) => v.toFixed(2) },
  { key: 'status', header: 'Status' },
]

export function Orders({ orders, onlyOpen }: { orders: Order[]; onlyOpen: boolean }) {
  // Derived data memoised: a new array only when its inputs change, so the table re-ingests
  // (and rebuilds its caches) only then.
  const data = useMemo(
    () => (onlyOpen ? orders.filter((o) => o.status === 'open') : orders),
    [orders, onlyOpen],
  )
  return <DataTable data={data} rowKey="id" columns={columns} />
}
```

### Page large tables, or let the server do the work

- **Paginate.** Rendering is usually the most expensive part, and the table only builds the rows
  you show. With `pagination()` the DOM stays at one page, whatever the data size.
- **Use server mode for very large data.** Client mode keeps the whole data set in memory and
  filters, searches and sorts it in the browser; the budgets above are measured up to 100k rows.
  Beyond that, or when the data is not on the client, set `mode: 'server'` on the features and
  load pages with a `fetcher`. See [Server mode](server-mode.md).
- **Search the columns that matter.** Give the searchable columns a `search` weight; when one
  column declares a weight, only the columns with one are searched. Each weighted date, array or
  `format` column keeps a formatted string per row. See [Search](search.md).
- **Read `DK_PERF_HINT`.** In development, the tracer reports a pipeline step that took longer
  than 50 ms, with its numbers and a suggestion, and a time slice over 50 ms. `explain()` shows the
  time per step (time-sliced work: the total over its runs). See
  [Diagnostics](diagnostics.md).

### Bundle only what you use

- `datakable`'s `createTable` and `datakable/react`'s `useDataTable` and `<DataTable />` install the
  default preset (all five features). If you need fewer features, pass `features` (which replaces
  the preset), or import the bare table from `@datakable/core` and one entry per feature, so the
  others are not bundled:

```ts
import { createTable } from 'datakable'

type Order = { id: string; total: number }
declare const initial: Order[]
declare const incoming: Order

const table = createTable({ data: initial, rowKey: 'id' })

// Pass a new array: the caches are per data reference, so the table sees the change.
table.setOptions({ data: [...table.getData(), incoming] })

// Not this: the same array mutated keeps the old caches (DK_DATA_MUTATED in development).
// initial.push(incoming); table.setOptions({ data: initial })
```

- Schema validation, the server source and the async `searchFn` engine are opt-in imports:
  `withSchema` (`@datakable/core/schema`), `withFetcher` (`@datakable/core/server`) and
  `withSearchFn` (`@datakable/core/search-async`). A table that does not use them does not bundle
  them.
- Let your bundler replace `process.env.NODE_ENV` (Vite, webpack, Next.js, Rollup with
  `@rollup/plugin-replace`, esbuild with `--define`), so production builds drop the development
  checks and the message text. See [Getting started](getting-started.md).
- Import `datakable/messages` only when you need the diagnostic text in production: it adds the
  text of every code back to the bundle.
- `datakable/styles.css` is optional; without it DataKable adds no CSS.

The full list of import paths is on [Entry points](entry-points.md).

## Pitfalls

- **A new `columns` or `data` array on every render** rebuilds the caches each time:
  [`DK_UNSTABLE_COLUMNS`](../how-to-fix/errors.md#dk_unstable_columns),
  [`DK_UNSTABLE_OPTION`](../how-to-fix/errors.md#dk_unstable_option).
- **Mutating `data` in place** leaves the table on stale rows:
  [`DK_DATA_MUTATED`](../how-to-fix/errors.md#dk_data_mutated).
- **A slow step** (a heavy `format`, a big client search): [`DK_PERF_HINT`](../how-to-fix/errors.md#dk_perf_hint)
  names it, and the column slot most of its time went to (`columns[0].format`); make that cheaper,
  or consider server mode or fewer searchable columns.
- **`status: 'pending'` after a big change** is time-sliced work in progress, not a hang; the
  previous rows stay on screen until it finishes.
- **`scheduler.yield` missing** in an older browser falls back to `setTimeout`:
  [`DK_ENV_FALLBACK`](../how-to-fix/errors.md#dk_env_fallback).
- **No bundler replacement for `process.env.NODE_ENV`**: unbundled browser code throws
  `ReferenceError: process is not defined`, and a build that does not set it to `"production"`
  ships the development checks.

## See also

- [Sorting](sorting.md) — the sort algorithms and `sorting({ debug: true })`.
- [Search](search.md) — search weights and typing strategies.
- [Server mode](server-mode.md) — moving filter, search, sort and paging to the server.
- [Entry points](entry-points.md) — what each import path brings.
- [Diagnostics](diagnostics.md) — `explain()`, the tracer and `DK_PERF_HINT`.
- [`@datakable/core` features](../../packages/core/README.md#features)
- [Large data](../examples/large-data.md) — the recipe.
- [Memory and speed with many rows](../how-to-fix/large-data.md) and [the bundle is too
  big](../how-to-fix/bundle-too-big.md) — troubleshooting.
