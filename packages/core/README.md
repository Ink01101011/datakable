<picture>
  <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/Ink01101011/datakable/main/docs/assets/hero-sort-memory-light.png">
  <img alt="DataKable 2.3.0 against 2.2.0: a sort by name over 100,000 rows keeps 0.94 MB instead of 1.87 MB, and the first sort takes as long as before (248 against 251 ms)." src="https://raw.githubusercontent.com/Ink01101011/datakable/main/docs/assets/hero-sort-memory-dark.png" width="100%">
</picture>

# @datakable/core

**The headless, framework-agnostic core of DataKable: a type-safe table store and row pipeline, no React.**

`createTable({ data, features })` runs the features you pass (filters, search, sorting,
pagination) over your rows. Column keys are dot-paths of your row type, so a typo is a compile
error, and every problem is a `DK_*` diagnostic that says where, what the table did instead, and how to fix it.

[![npm version](https://img.shields.io/npm/v/%40datakable%2Fcore?color=cb3837&logo=npm)](https://www.npmjs.com/package/@datakable/core)
[![npm downloads](https://img.shields.io/npm/dm/%40datakable%2Fcore?color=cb3837)](https://www.npmjs.com/package/@datakable/core)
[![types: TypeScript](https://img.shields.io/npm/types/%40datakable%2Fcore?logo=typescript&logoColor=white)](https://www.npmjs.com/package/@datakable/core)
[![license: MIT](https://img.shields.io/npm/l/%40datakable%2Fcore)](https://github.com/Ink01101011/datakable/blob/main/LICENSE)

[Quick start](#quick-start) · [Docs](https://github.com/Ink01101011/datakable/blob/main/docs/README.md) · [Examples](https://github.com/Ink01101011/datakable/blob/main/docs/examples/README.md) ·
[What's new in 2.3](https://github.com/Ink01101011/datakable/blob/main/docs/whats-new-in-2.3.md) · [Contributing](https://github.com/Ink01101011/datakable/blob/main/README.md#contributing)

This package is the headless, framework-agnostic core: a table store, a row pipeline built from
features (column filters, validity, search, sorting, pagination), data modes, schema validation,
diagnostics and `explain()`. No React. For React, use
[`datakable/react`](https://github.com/Ink01101011/datakable/tree/main/packages/datakable) or
[`@datakable/react`](https://github.com/Ink01101011/datakable/tree/main/packages/react). The full
notes behind each section below are in the
[`@datakable/core` reference](https://github.com/Ink01101011/datakable/blob/main/docs/packages/core.md).

## See it work

[`see-it-work.mjs`](https://github.com/Ink01101011/datakable/blob/main/docs/examples/see-it-work.mjs) builds a `datakable` table of four
users, two of them with `id: 3`, filters it to Bangkok and sorts it by age, then asks
`explainRow(2)` where Anan went. Its output on Node 22 (development build), copied from a run:

```text
✖ [DataKable table#1] DK_DUPLICATE_ROW_KEY: rowKey "id" is not unique: rows #2, #3 share id = 3
    where   row #3 (key 3)
    impact  1 row renders with fallback keys (3#1) — updates may hit the wrong row
    fix     1. rowKey: 'name' (unique in all 4 rows)
            2. rowKey: 'age' (unique in all 4 rows)
    docs    https://github.com/Ink01101011/datakable/blob/main/docs/errors.md#dk_duplicate_row_key
    context trigger=api:setColumnFilter run=1 phase=ssr
[ 'Niran', 'Mali', 'Ploy' ]
row 2 · data index 1 · run 2
  – schema        no schema
  ✗ columnFilters city equals string(7) → string(10) fails   ← removed here
  · validity      not reached
  · search        not reached
  · sorting       not reached
  · pagination    not reached
  fix             setColumnFilter('city', undefined) or resetColumnFilters()
```

## Quick start

```bash
npm install @datakable/core
```

<details>
<summary>Bundler requirement, Node and TypeScript</summary>

Core reads `process.env.NODE_ENV` so bundlers can remove development-only checks, tracing and
message text from production builds; unbundled browser code without a replacement throws
`ReferenceError: process is not defined`. Node.js `>=18.18`, TypeScript `>=5.4`
([details](https://github.com/Ink01101011/datakable/blob/main/docs/packages/core.md#install)).

</details>

## Without / With

| Without DataKable | With DataKable |
| --- | --- |
| Every feature bundled whether used or not | One entry per feature; the table's type has only what you installed |
| Bad rows break the table or vanish | `withSchema()` drops, flags or throws, and lists them in `getInvalidRows()` |
| The table shows fewer rows and nothing says why | `explainRow(key)` names the step that removed a row |

## What you get

- A table store with immutable snapshots, `subscribe` and a typed row model.
- Features you install one by one, each from its own entry point.
- Client or server mode per feature, with a `fetcher` that keeps the last good rows on failure.
- A `DK_*` diagnostic for every problem, with redaction, and `explain()` / `explainRow(key)`.
- A status model that never changes silently.

## Reference

- [Zero-config](#zero-config) · [Features](#features) · [Columns](#columns) ·
  [Schema validation](#schema-validation) · [Server mode](#server-mode) ·
  [Status model](#status-model) · [Diagnostics](#diagnostics) ·
  [explain() and explainRow()](#explain-and-explainrow) · [Table API](#table-api)

### Zero-config

`datakable`'s `createTable({ data })` installs the default preset, derives the columns from the
data (the union of keys over the first 50 rows) and infers the row type:

```ts
import { createTable } from 'datakable'

type User = { id: number; name: string; age: number; city: string }

const users: User[] = [
  { id: 1, name: 'Mali', age: 31, city: 'Bangkok' },
  { id: 2, name: 'Anan', age: 25, city: 'Chiang Mai' },
  { id: 3, name: 'Ploy', age: 40, city: 'Bangkok' },
]

// No React needed: the same table, headless. `User` is inferred from `data`.
const table = createTable({ data: users, rowKey: 'id' })

table.toggleSort('age') // asc → desc → none; Shift+click style: toggleSort('age', { multi: true })
table.setColumnFilter('city', { type: 'equals', value: 'Bangkok' })
await table.setSearch('mal') // resolves { status: 'applied' | 'superseded' | 'error' }, never rejects
table.setPageSize(20)

const { rows, filteredCount, totalCount, status } = table.getRowModel()
console.log(
  rows.map((r) => r.original.name),
  filteredCount,
  totalCount,
  status,
)

const unsubscribe = table.subscribe((state) => console.log(state.sorting.by))
unsubscribe()
table.destroy()
```

### Features

`@datakable/core`'s own `createTable` installs **no** features; each has its own entry point
([every feature, its state and API](https://github.com/Ink01101011/datakable/blob/main/docs/packages/core.md#features)):

```ts
import { createTable } from '@datakable/core'
import { pagination } from '@datakable/core/pagination'
import { sorting } from '@datakable/core/sorting'

type User = { id: number; name: string; age: number }
declare const users: User[]

// Only what you install is bundled, in the state, and on the table's type.
const table = createTable({
  data: users,
  features: [sorting(), pagination({ pageSize: 25 })],
})

table.toggleSort('age')
table.nextPage()
// @ts-expect-error search() is not installed, so setSearch does not exist
void table.setSearch
// @ts-expect-error 'nope' is not a path of User
table.toggleSort('nope')
```

To install the whole preset with core, pass it:

```ts
import { createTable, defaultFeatures } from '@datakable/core'

type User = { id: number; name: string }
declare const users: User[]

// `@datakable/core`'s createTable installs nothing by default. Opt into the preset explicitly:
// [columnFilters(), validity(), search(), sorting(), pagination()]
const table = createTable({ data: users, features: defaultFeatures })
table.toggleSort('name')
```

### Columns

`columns` is optional; `key` is a dot-path of the row, typed against it
([column fields](https://github.com/Ink01101011/datakable/blob/main/docs/packages/core.md#columns)):

```ts
import { createTable } from '@datakable/core'
import { columnFilters } from '@datakable/core/column-filters'
import { sorting } from '@datakable/core/sorting'

type User = {
  id: number
  name: string
  email: string
  age: number
  joined: Date
  address: { city: string; zip: string }
  manager: { name: string } | null
}
declare const users: User[]

const table = createTable({
  data: users,
  rowKey: 'id',
  features: [columnFilters(), sorting()],
  columns: [
    { key: 'name', header: 'Name', search: 1 }, // search weight
    { key: 'age', filter: { type: 'range' } },
    { key: 'joined', sortAlgorithm: 'native' },
    { key: 'address.city', search: 0.5 }, // dot-paths, typed against User
    { key: 'manager.name' }, // nullable parents are fine
    { key: 'address', format: (a) => `${a.city} ${a.zip}` }, // objects need format or cell
    { key: 'email', sensitive: true }, // never written to diagnostics
    { id: 'label', accessor: (u) => `${u.name} (${u.age})` }, // derived column
  ],
})

table.setColumnFilter('age', { type: 'range', value: { min: 18, max: 65 } })
// @ts-expect-error 'range' needs a number / bigint / Date column
table.setColumnFilter('name', { type: 'range', value: { min: 1 } })
```

### Schema validation

Any [Standard Schema](https://standardschema.dev), wrapped with `withSchema()`
([the three modes](https://github.com/Ink01101011/datakable/blob/main/docs/packages/core.md#schema-validation)):

```ts
import { createTable, type StandardSchemaV1 } from '@datakable/core'
import { withSchema } from '@datakable/core/schema'
import { validity } from '@datakable/core/validity'

type User = { id: number; name: string }
// Any Standard Schema v1: zod, valibot, arktype, …  e.g. z.object({ id: z.number(), … })
declare const UserSchema: StandardSchemaV1<unknown, User>
declare const json: unknown[] // e.g. await res.json()

const table = createTable({
  data: json, // raw input: every row is validated
  schema: withSchema(UserSchema), // opt-in validation; the row type is the schema's output
  invalidRows: 'flag', // 'drop' (default) | 'flag' | 'throw'
  rowKey: 'id',
  features: [validity()], // filters 'all' | 'valid' | 'invalid'
})

for (const row of table.getRowModel().rows) {
  if (row.valid) {
    console.log(row.original.name) // narrowed: original is a User
  } else {
    console.warn(row.issues, row.getCellIssues('name')) // original is unknown
  }
}
table.setValidity('invalid') // only the flagged rows
console.log(table.getInvalidRows()) // [{ index, raw, issues }] in every mode
```

### Server mode

Every pipeline feature takes `mode: 'client' | 'server'`; with a `fetcher` wrapped by
`withFetcher()` the table loads its own data
([the rules](https://github.com/Ink01101011/datakable/blob/main/docs/packages/core.md#server-mode)):

```ts
import { createTable, type FetchResult } from '@datakable/core'
import { pagination } from '@datakable/core/pagination'
import { search } from '@datakable/core/search'
import { withFetcher } from '@datakable/core/server'
import { sorting } from '@datakable/core/sorting'

type User = { id: number; name: string }

const table = createTable({
  rowKey: 'id',
  // Server steps must come first in the pipeline (filter → search → sort → paginate);
  // client steps may follow them. Search typing defaults to a 300 ms debounce in server mode.
  features: [
    search({ mode: 'server' }),
    sorting({ mode: 'server' }),
    pagination({ mode: 'server', pageSize: 20 }),
  ],
  // Receives only the server-mode state. Latest request wins; superseded ones are aborted.
  fetcher: withFetcher(async ({ query, sort, pageIndex, pageSize, signal }) => {
    const params = new URLSearchParams({
      q: query ?? '',
      sort: (sort ?? []).map((s) => `${s.desc ? '-' : ''}${s.id}`).join(','),
      page: String(pageIndex),
      size: String(pageSize),
    })
    const res = await fetch(`/api/users?${params}`, { signal })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return (await res.json()) as FetchResult<User> // { rows, rowCount }
  }),
  timeout: 10_000, // default 30 s → DK_ASYNC_TIMEOUT
})

// A failed request keeps the previous rows, sets status 'error' and reports DK_FETCH_FAILED.
// Retry with the current params; like setSearch, it never rejects.
const { status } = await table.refetch() // 'applied' | 'superseded' | 'error'
console.log(status)
```

Without a fetcher, core only holds the server-mode state and you pass each page in:

```ts
import { createTable } from '@datakable/core'
import { pagination } from '@datakable/core/pagination'

type User = { id: number; name: string }
declare const page: User[] // the rows of the current page, fetched by the app
declare const total: number

// Server mode without a fetcher: core only holds the state; the app fetches.
const table = createTable({
  data: page,
  rowCount: total, // without it: DK_ROW_COUNT_MISSING
  features: [pagination({ mode: 'server' })],
})

table.subscribe((state) => {
  // fetch page state.pagination.pageIndex, then:
  // table.setOptions({ data: nextPage, rowCount: nextTotal })
  console.log(state.pagination)
})
```

### Status model

`getRowModel()` returns `{ rows, filteredCount, totalCount, status, isInitialLoad }`; every change
of `status` or `isInitialLoad` notifies subscribers
([every status](https://github.com/Ink01101011/datakable/blob/main/docs/packages/core.md#status-model)):

```ts
import type { RowModel } from '@datakable/core'

// What to show for a row model (§6.6). A change of `status` or `isInitialLoad` always produces a
// new row model and notifies subscribers: status is never silent.
export function view<T>(model: RowModel<T>) {
  const { status, isInitialLoad, rows } = model
  // Before the first rows, 'pending' is a load waiting to start (e.g. deferred to the client, §7.2).
  const busy = status !== 'idle' && status !== 'error'
  if (isInitialLoad && busy) return 'loading' // nothing to show yet
  if (isInitialLoad && status === 'error') return 'error' // the first request failed
  if (rows.length === 0 && status === 'idle') return 'empty' // loaded, zero rows
  // Otherwise show the rows: during 'pending' / 'searching' / 'fetching' / 'validating' they are
  // the previous results (add a refresh indicator); on 'error' they are the last good rows.
  return status === 'idle' ? 'rows' : `rows+${status}`
}
```

### Diagnostics

Every problem is a `Diagnostic` with a stable `DK_*` code, `where`, `impact` and a `fix`; data
problems never throw
([sinks, redaction, production text](https://github.com/Ink01101011/datakable/blob/main/docs/packages/core.md#diagnostics)):

```ts
import { createTable, type Diagnostic } from '@datakable/core'

type User = { id: number; name: string; ssn: string }
declare const users: User[]
declare const Sentry: { captureMessage(message: string, context: object): void }

const table = createTable({
  name: 'UsersTable', // shown in every diagnostic
  data: users,
  rowKey: 'id',
  columns: [{ key: 'name' }, { key: 'ssn', sensitive: true }],
  diagnostics: { redact: 'safe' }, // 'safe' (prod default) | 'keys' (dev default) | 'full' | fn
  onDiagnostic: (d: Diagnostic) => {
    // code, level, where, problem, impact, fix[], docs, context, fingerprint
    if (d.level === 'error') Sentry.captureMessage(d.code, d.toJSON())
  },
  strict: false, // true: error-level diagnostics throw DatakableError
})

for (const d of table.getDiagnostics()) console.log(d.code, d.where, d.fix)
```

```ts
// Production builds keep code, where, context and a docs URL; the text is stripped. Import once
// in the app entry to keep the full problem / impact / fix text in production:
import '@datakable/core/messages'
```

### explain() and explainRow()

Both work in the browser console, in tests and on the server
([what they return](https://github.com/Ink01101011/datakable/blob/main/docs/packages/core.md#explain-and-explainrow)):

```ts
import { createTable, defaultFeatures } from '@datakable/core'

type Product = { sku: string; name: string; price: number }
declare const products: Product[]

const table = createTable({ data: products, rowKey: 'sku', features: defaultFeatures })
table.setColumnFilter('price', { type: 'range', value: { min: 100 } })
await table.setSearch('chair')

// Where did my rows go? Rows per step, the page, timings (traced in development).
console.log(String(table.explain()))

// Why is this row not shown? Replays one row through every step.
const why = table.explainRow('SKU-042')
console.log(why.visible, why.removedBy, String(why))
```

```text
run 2 1.1 ms · trigger api:setSearch · 300 rows → columnFilters 200 cached → validity 200 cached → search 28 1.1 ms → sorting 28 0.0 ms → page 1/3 (10) · status idle · 0 open diagnostics

row SKU-042 · data index 42 · run 2
  – schema        no schema
  ✗ columnFilters price range object → number fails   ← removed here
  · validity      not reached
  · search        not reached
  · sorting       not reached
  · pagination    not reached
  fix             setColumnFilter('price', undefined) or resetColumnFilters()
```

### Table API

`getState` / `setState` / `subscribe`, `getRowModel`, `setOptions`, `getData` / `getInvalidRows`,
`getDiagnostics`, `explain` / `explainRow`, `refetch`, `destroy`, and every option:
[Table API](https://github.com/Ink01101011/datakable/blob/main/docs/packages/core.md#table-api).

## Nothing leaves your machine

DataKable makes no network request of its own and sends no telemetry: the only requests are the
ones your `fetcher` or `searchFn` makes
([how this was checked](https://github.com/Ink01101011/datakable/blob/main/README.md#nothing-leaves-your-machine)).

## What this is, and is not

A headless table store and row pipeline; not a UI (React bindings are in `@datakable/react`), and
not a data-fetching library (server mode calls your `fetcher`).

## Under the hood

> The public API has been stable since 1.0 and follows semantic versioning. Guides, examples and
> troubleshooting: the [documentation](https://github.com/Ink01101011/datakable/blob/main/docs/README.md).

[What you can rely on](https://github.com/Ink01101011/datakable/blob/main/docs/README.md#what-you-can-rely-on)
(budgets, exact results, compiled docs) and
[Performance](https://github.com/Ink01101011/datakable/blob/main/docs/how-to-use/performance.md).

## Docs

| | |
| --- | --- |
| [Documentation](https://github.com/Ink01101011/datakable/blob/main/docs/README.md) | guides, examples and troubleshooting |
| [`@datakable/core` reference](https://github.com/Ink01101011/datakable/blob/main/docs/packages/core.md) | the full notes of this README |
| [Diagnostics reference](https://github.com/Ink01101011/datakable/blob/main/docs/how-to-fix/errors.md) | every `DK_*` code |

## Contributing

See [Contributing](https://github.com/Ink01101011/datakable/blob/main/README.md#contributing).

## License

MIT
