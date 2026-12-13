<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/Ink01101011/datakable/main/docs/assets/logo-light.png">
    <img src="https://raw.githubusercontent.com/Ink01101011/datakable/main/docs/assets/logo-dark.png" alt="DataKable logo: a table with a blue header and a tick on one row, next to the name DataKable" width="320">
  </picture>
</p>

# @datakable/core

The headless core of DataKable: a type-safe table store and row pipeline, framework-agnostic, no React.

**A typo in a column name fails the build, and when a row is missing the table tells you which step removed it.**

`createTable({ data, features })` runs the features you pass (column filters, validity, search,
sorting, pagination) over your rows, with data modes, schema validation, diagnostics and
`explain()`. Column keys are dot-paths of your row type, and every problem is a `DK_*` diagnostic
that says where, what the table did instead, and how to fix it. For React, use
[`datakable/react`](https://github.com/Ink01101011/datakable/tree/main/packages/datakable) or
[`@datakable/react`](https://github.com/Ink01101011/datakable/tree/main/packages/react).

[![npm version](https://img.shields.io/npm/v/%40datakable%2Fcore?color=cb3837&logo=npm)](https://www.npmjs.com/package/@datakable/core)
[![npm downloads](https://img.shields.io/npm/dm/%40datakable%2Fcore?color=cb3837)](https://www.npmjs.com/package/@datakable/core)
[![types: TypeScript](https://img.shields.io/npm/types/%40datakable%2Fcore?logo=typescript&logoColor=white)](https://www.npmjs.com/package/@datakable/core)
[![license: MIT](https://img.shields.io/npm/l/%40datakable%2Fcore)](https://github.com/Ink01101011/datakable/blob/main/LICENSE)

[Quick start](#quick-start) · [Docs](https://github.com/Ink01101011/datakable/blob/main/docs/README.md) · [Examples](https://github.com/Ink01101011/datakable/blob/main/docs/examples/README.md) ·
[Release notes](https://github.com/Ink01101011/datakable/releases) · [Contributing](https://github.com/Ink01101011/datakable/blob/main/README.md#contributing)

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

### Every other topic

Each topic has its example and full notes in the
[`@datakable/core` reference](https://github.com/Ink01101011/datakable/blob/main/docs/packages/core.md):

| Topic | What it covers |
| --- | --- |
| [Zero-config](https://github.com/Ink01101011/datakable/blob/main/docs/packages/core.md#zero-config) | `datakable`'s `createTable({ data })`: the preset, columns derived from the data, the row type inferred |
| [Columns](https://github.com/Ink01101011/datakable/blob/main/docs/packages/core.md#columns) | `key` as a typed dot-path, filters, `format`, `cell`, `sensitive`, derived columns |
| [Schema validation](https://github.com/Ink01101011/datakable/blob/main/docs/packages/core.md#schema-validation) | any Standard Schema with `withSchema()`; `invalidRows: 'drop' \| 'flag' \| 'throw'` |
| [Server mode](https://github.com/Ink01101011/datakable/blob/main/docs/packages/core.md#server-mode) | `mode: 'server'`, a `fetcher` with `withFetcher()`, or the pages passed in |
| [Status model](https://github.com/Ink01101011/datakable/blob/main/docs/packages/core.md#status-model) | `status` and `isInitialLoad`, and what to show for each |
| [Diagnostics](https://github.com/Ink01101011/datakable/blob/main/docs/packages/core.md#diagnostics) | sinks, `onDiagnostic`, redaction, `strict`, the text in production |
| [explain() and explainRow()](https://github.com/Ink01101011/datakable/blob/main/docs/packages/core.md#explain-and-explainrow) | where the rows went, and the step that removed a row |
| [Table API](https://github.com/Ink01101011/datakable/blob/main/docs/packages/core.md#table-api) | `getState` / `setState` / `subscribe`, `getRowModel`, `setOptions`, `refetch`, `destroy`, every option |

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
