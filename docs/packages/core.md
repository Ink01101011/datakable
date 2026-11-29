# `@datakable/core` reference

The full API notes of [`@datakable/core`](../../packages/core/README.md), the headless,
framework-agnostic table: the README keeps one example per topic and links each section here.
The guides in [How to use](../how-to-use/README.md) explain the same API topic by topic.

## Install

```sh
npm install @datakable/core
```

**Bundler requirement:** core reads `process.env.NODE_ENV` directly so bundlers can fold it to a
constant and remove development-only checks, tracing and message text from production builds.
Vite, webpack, Next.js, Rollup (`@rollup/plugin-replace`) and esbuild
(`--define:process.env.NODE_ENV='"production"'`) all replace it. Without a replacement, unbundled
browser code throws `ReferenceError: process is not defined`, as React and Redux do. Node needs
nothing beyond Node.js `>=18.18`. The types need TypeScript `>=5.4`.

## Zero-config

`datakable`'s `createTable({ data })` installs the default preset, derives the columns from the
data (the union of keys over the first 50 rows) and infers the row type.

## Features

`@datakable/core`'s own `createTable` installs **no** features, so a bare import stays small. Each
feature has its own entry point, and the table's type contains only the state and methods of the
features you installed.

| Entry | Feature | State slice | API |
| --- | --- | --- | --- |
| `@datakable/core/column-filters` | `columnFilters({ mode })` | `columnFilters`: one filter per column | `setColumnFilter(id, filter)`, `resetColumnFilters()` |
| `@datakable/core/validity` | `validity()` | `validity`: `'all' \| 'valid' \| 'invalid'` | `setValidity(value)` |
| `@datakable/core/search` | `search({ threshold, fuzzyMaxDistance, fuzzyMaxRows, caseSensitive, typing, mode, searchFn })` | `search`: `{ input, query, status, error? }` | `setSearch(q)`, `flushSearch()`, `cancelSearch()`, `clearSearch()` |
| `@datakable/core/sorting` | `sorting({ locale, algorithm, debug, mode })` | `sorting`: `{ by: { id, desc }[] }` | `toggleSort(id, { multi })`, `setSorting(by)`, `clearSorting()`, `getSortDirection(id)` |
| `@datakable/core/pagination` | `pagination({ pageSize, autoResetPageIndex, mode })` | `pagination`: `{ pageIndex, pageSize }` | `setPageIndex`, `setPageSize`, `nextPage`, `prevPage`, `getPageCount`, `canNextPage`, `canPrevPage` |

The features are also exported from `@datakable/core` itself. The pipeline always runs
`filter (columnFilters, validity) → search → sort → paginate`, whatever order you list them in.

- **Column filters:** `equals`, `contains` (case-insensitive, NFC-normalised), `in`, `range`
  (number / bigint / Date, inclusive) and `custom` (`fn(value, filterValue, row)`). Filters AND
  together; an array cell matches when any element matches.
- **Search:** fuzzy matching over the formatted cell values. When a column declares
  `search: weight`, only columns with a weight are searched; otherwise the columns of strings,
  numbers and booleans are, at weight 1 (a column of dates, arrays or objects needs a weight;
  `DK_SEARCH_COLUMN_SKIPPED` in development). `input` follows the keyboard,
  `query` is the applied value; `typing` sets `immediate` / `debounce` / `throttle`, `wait`,
  `minLength` and `commitOn: 'enter'`. `setSearch` / `flushSearch` return a promise of
  `{ status: 'applied' | 'superseded' | 'error' }` and never reject. A `searchFn` replaces the
  built-in matching (sync or async; the previous results stay while it runs). Wrap it with
  `withSearchFn()` from `@datakable/core/search-async`, so client search does not bundle the
  async engine: `search({ searchFn: withSearchFn(async ({ query, signal }) => …) })`.
- **Sorting:** asc → desc → none; nulls, `NaN` and invalid dates always last; strings with
  `Intl.Collator` (numeric). `algorithm: 'auto'` (default) picks a stable algorithm per sort.
- **Pagination:** `setPageSize` keeps the first visible row on screen; the page index resets when
  search, filters or sort change (`autoResetPageIndex`) and is clamped when rows shrink.

To install the whole preset with core, pass `defaultFeatures`. `defaultFeatures` is one set of
instances; `createDefaultFeatures()` returns fresh ones (so tables do not share a feature's
caches). Custom features use the same contract as the built-ins:
`defineFeature({ name, stage, options, initialState, createApi, rowModel, interceptors })`.

## Columns

`columns` is optional. Each column is typed against the row type: `key` is a dot-path of the row
(depth 4), and the column's value type drives `filter`, `cell`, `format` and `sortFn`.

Other column fields: `cell` (custom render; `R` is `ReactNode` in React), `sortable`, `sortFn`,
`sortBy`, `invalidCell`. Values without a renderer go through the default formatter (`null` →
`''`, dates `toLocaleString()`, arrays of primitives joined).
[Reading type errors](../how-to-fix/reading-type-errors.md) explains the compile errors these
rules produce.

## Schema validation

Pass any [Standard Schema](https://standardschema.dev) (zod, valibot, arktype, …) wrapped with
`withSchema()` from `@datakable/core/schema`, and the row type is its output. Validation is an
opt-in import, so a table without a schema does not bundle it.

`invalidRows: 'drop'` (default) removes invalid rows, `'flag'` keeps them as rows with
`valid: false`, and `'throw'` throws `DatakableSchemaError`. Every mode reports
`DK_SCHEMA_INVALID_ROW` and lists the rows in `getInvalidRows()`. An async schema sets
`status: 'validating'` while it runs.

## Server mode

Every pipeline feature takes `mode: 'client' | 'server'`. Server steps must form a prefix of the
pipeline (server filter + search, then client sort + paginate is fine; server paginate before
client search is not) — a violation throws `DatakableConfigError` (`DK_MODE_ORDER`) at creation
(a development check).

With a `fetcher`, the table loads its own data. The server source is an opt-in import: wrap the
fetcher with `withFetcher()` from `@datakable/core/server`, so a table without one does not bundle
it.

- The fetcher receives only the state of the server-mode features (`query`, `filters`, `sort`,
  `pageIndex`, `pageSize`) and a `signal`. It runs at creation and whenever that state changes.
- Requests go through one async control: latest wins, superseded requests are aborted, `timeout`
  applies, and the result is validated (`DK_FETCH_BAD_RESPONSE` for a missing `rows`, or
  `rowCount < rows.length`). Returned rows go through `schema` and the data checks.
- A failure (`DK_FETCH_FAILED`, `DK_ASYNC_TIMEOUT`) keeps the previous rows and sets
  `status: 'error'`. `refetch()` retries with the current params; it never rejects.
- A `fetcher` without any server-mode feature throws `DK_FETCHER_WITHOUT_SERVER_MODE`.

Without a fetcher, core only holds the server-mode state and you pass each page in.

## Status model

`getRowModel()` returns `{ rows, filteredCount, totalCount, status, isInitialLoad }`. `rows` holds
the visible page only; `filteredCount` counts the rows after filter and search; `totalCount` the
rows after ingest.

| `status` | Meaning |
| --- | --- |
| `'idle'` | the row model is current |
| `'validating'` | an async schema is running |
| `'pending'` | a search debounce is waiting, time-sliced work (search index, string sort over large data) is running, or async work waits for the client after SSR (`createDeferred`) |
| `'searching'` | an async `searchFn` request is in flight |
| `'fetching'` | a `fetcher` request is in flight (initial load, or a page / sort / filter / query change in server mode) |
| `'error'` | a diagnostic affected the row model; the last good row model is shown |

When activities overlap, the most specific one wins: `error` > `fetching` > `searching` >
`validating` > `pending` > `idle`. So a `refetch()` after a failed fetch keeps `status: 'error'`
until a request applies; await the promise `refetch()` returns to follow the retry. A cell-level
problem handled inside a step (a throwing `format`, `DK_FILTER_TYPE_MISMATCH`) is reported as a
diagnostic and leaves the status as it was.

`isInitialLoad` is `true` until the table has had rows to show for the first time (data given at
creation, or the first fetcher / `searchFn` result applied). It never goes back to `true`, and an
empty result counts as loaded. If the first request fails, `status` is `'error'` while
`isInitialLoad` stays `true`.

**Status is never silent:** every change of `status` or `isInitialLoad` produces a new row model
and notifies subscribers, so a UI bound to `getRowModel()` always shows what the table is doing.

## Diagnostics

Every problem the table detects is a `Diagnostic`: a stable `code` (`DK_*`, public API, never
reused), `level`, `problem`, `where` (column, feature, option or row), `impact` (what the table did
instead), `fix` (computed from your data, best first), `docs`, redacted `details`, a `context`
(table name, trigger, pipeline run, phase) and a `fingerprint` for grouping. Data and runtime
problems never throw: the table falls back to the last good state. Configuration mistakes (for
example `DK_MODE_ORDER`, an invalid option) throw `DatakableConfigError` at creation.

- **Sinks:** `onDiagnostic` receives every diagnostic. The default console sink prints one
  collapsed group per diagnostic in development and only `error` level, on one line, in
  production. `getDiagnostics()` keeps the last 100. Repeats of the same code and location are
  aggregated (`context.occurrences`) and the console is rate-limited.
- **Redaction** (`diagnostics.redact`): `'safe'` logs paths, indices, counts, value types and
  hashed row keys (production default); `'keys'` adds raw row keys (development default); `'full'`
  adds row values. A custom `redact(path, value)` can rewrite any field. Columns with
  `sensitive: true` are never logged at any level (a sensitive `rowKey` is logged as
  `[sensitive]`, not hashed), and fetcher errors are logged by name only (the original goes to
  `onDiagnostic` as `context.cause`; `getDiagnostics()` leaves it out).
- **Production text:** production builds keep `code`, `where`, `context` and a docs URL and drop
  the `problem` / `impact` / `fix` text. To keep it, import `@datakable/core/messages` once in the
  app entry.

## explain() and explainRow()

Both work in the browser console, in tests and on the server, and go through the same redaction as
diagnostics. `explain()` returns the last pipeline run (rows per step, schema drops, the page,
open diagnostics, timings when traced); `explainRow(key)` replays one row through the schema and
every step and names the step that removed it. Both are plain objects; `String(…)` gives the
report shown in the [README](../../packages/core/README.md#explain-and-explainrow).

## Table API

| Method | |
| --- | --- |
| `getState()` / `setState(updater)` / `subscribe(listener)` | immutable snapshots; one throwing listener never stops the others |
| `getRowModel()` | rows, counts, `status`, `isInitialLoad` |
| `setOptions(partial)` / `getOptions()` | update `data`, `columns`, `state`, `fetcher`, `rowCount`, … |
| `getData()` / `getInvalidRows()` | ingested data; rows that failed `schema` |
| `getDiagnostics()` | the last 100 diagnostics |
| `explain()` / `explainRow(key)` | why the rows are what they are |
| `refetch()` | re-run the fetcher; never rejects |
| `destroy()` | release listeners; later calls are no-ops (`DK_TABLE_DESTROYED`) |

Options: `data`, `columns`, `rowKey` (a path or `(row) => string | number`; duplicates and missing
keys are reported and get fallback keys), `features`, `schema` (`withSchema`, from
`@datakable/core/schema`), `invalidRows`, `initialState`, controlled `state` + `onStateChange`,
`interceptors`, `fetcher` (`withFetcher`, from `@datakable/core/server`), `rowCount`, `timeout`,
`name`, `onDiagnostic`, `strict`, `diagnostics`. In development, unknown options are reported with a
did-you-mean and invalid values throw `DatakableConfigError` naming the accepted values; production
builds skip these checks (like the data checks and version checks) to stay small.

## See also

- [`@datakable/core` README](../../packages/core/README.md) — one example per topic.
- [Core concepts](../how-to-use/core-concepts.md), [Features](../how-to-use/features.md),
  [Diagnostics](../how-to-use/diagnostics.md) — the guides.
- [Documentation index](../README.md)
