<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/hero-sort-memory-light.png">
  <img alt="DataKable 2.3.0 against 2.2.0: a sort by name over 100,000 rows keeps 0.94 MB instead of 1.87 MB, and the first sort takes as long as before (248 against 251 ms)." src="docs/assets/hero-sort-memory-dark.png" width="100%">
</picture>

# DataKable

**Type-safe generic data table for React: zero-config by default, headless when you need it.**

`useDataTable({ data })` sorts, filters, searches and paginates, with columns derived from the
data. Column keys are dot-paths of your row type, so a typo is a compile error, and every problem
is a `DK_*` diagnostic that says where, what the table did instead, and how to fix it.

[![npm version](https://img.shields.io/npm/v/datakable?color=cb3837&logo=npm)](https://www.npmjs.com/package/datakable)
[![npm downloads](https://img.shields.io/npm/dm/datakable?color=cb3837)](https://www.npmjs.com/package/datakable)
[![types: TypeScript](https://img.shields.io/npm/types/datakable?logo=typescript&logoColor=white)](https://www.npmjs.com/package/datakable)
[![license: MIT](https://img.shields.io/npm/l/datakable)](https://github.com/Ink01101011/datakable/blob/main/LICENSE)
[![GitHub stars](https://img.shields.io/github/stars/Ink01101011/datakable?style=social)](https://github.com/Ink01101011/datakable)

[Quick start](#quick-start) · [Docs](docs/README.md) · [Examples](docs/examples/README.md) ·
[What's new in 2.3](docs/whats-new-in-2.3.md) · [Contributing](#contributing)

## See it work

[`see-it-work.mjs`](docs/examples/see-it-work.mjs) builds a `datakable` table of four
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
npm install datakable react
```

```tsx
import { useDataTable } from 'datakable/react'

type User = { id: number; name: string; age: number; city: string }

export function Users({ users }: { users: User[] }) {
  // Zero-config: columns come from the data; sorting, filters, search and pagination are on.
  const table = useDataTable({ data: users, rowKey: 'id' })
  const { rows, filteredCount, status, isInitialLoad } = table.rowModel

  if (status === 'error' && isInitialLoad) return <p>Could not load users.</p>
  return (
    <section data-status={status}>
      <input
        value={table.state.search.input}
        onChange={(e) => void table.setSearch(e.target.value)}
        placeholder="Search"
      />
      <table>
        <thead>
          <tr>
            <th aria-sort={table.getSortDirection('name') === 'desc' ? 'descending' : 'none'}>
              <button type="button" onClick={() => table.toggleSort('name')}>
                Name
              </button>
            </th>
            <th>Age</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key}>
              <td>{row.original.name}</td>
              <td>{row.original.age}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>{filteredCount} users</p>
      <button type="button" disabled={!table.canPrevPage()} onClick={table.prevPage}>
        Previous
      </button>
      <button type="button" disabled={!table.canNextPage()} onClick={table.nextPage}>
        Next
      </button>
    </section>
  )
}
```

The default preset is `columnFilters`, `validity`, `search`, `sorting` and `pagination`. Pass
`features` to choose your own; see [`@datakable/core`](packages/core/README.md) for columns,
schema validation, server mode, the status model, diagnostics and `explain()`.

<details>
<summary>Requirements</summary>

Requires React `>=18`; the types need TypeScript `>=5.4`; in Node.js (SSR, tests), Node `>=18.18`.
Without React, `npm install datakable` and use `createTable`
([`datakable`](packages/datakable/README.md#without-react)).

</details>

<details>
<summary>Bundler requirement: <code>process.env.NODE_ENV</code></summary>

DataKable reads `process.env.NODE_ENV` to strip development-only code. Vite, webpack, Next.js,
Rollup (with `@rollup/plugin-replace`) and esbuild (`--define`) all replace it. Without a
replacement, unbundled browser code throws `ReferenceError: process is not defined`, as React and
Redux do.

</details>

<details>
<summary>Next.js app router</summary>

Only the modules of `<DataTable />` and `useDataTable` are marked `"use client"`, so `createTable`
also works on the server and a server component can render `<DataTable />` with plain data props.
Call `useDataTable`, or pass functions (cells, features, a fetcher), from a client component (a
`'use client'` file).

</details>

## Without / With

| Without DataKable | With DataKable |
| --- | --- |
| A mistyped column key shows an empty column at runtime | `toggleSort('nmae')` does not compile |
| The table shows fewer rows and nothing says why | `explainRow(key)` names the step that removed a row |
| Duplicate keys and bad data fail quietly | A `DK_*` diagnostic with where, impact and a fix computed from your data |
| Sorting, filters, search and paging wired by hand | `useDataTable({ data })` turns them on |

## What you get

- **One line to a working table.** `useDataTable({ data })` sorts, filters, searches and paginates,
  with columns derived from the data.
- **Type safety is the product.** Column keys are dot-paths of your row type; a typo, a `range`
  filter on a string column or an object column without a renderer is a compile error.
- **Never silent.** Every problem becomes a diagnostic with a stable `DK_*` code, the exact
  location (column, option or row), what the table did instead, and a concrete fix. The table keeps
  working on the last good snapshot. `explain()` / `explainRow(key)` answer "where did my rows go?".
- **Pay for what you use.** One entry per feature, an index-based pipeline, and development-only
  checks and message text stripped from production builds.
- **Headless, React or server.** The same table runs without React, under React Server Components
  and with a server `fetcher`.

## Packages

| Package | Path | Purpose |
| --- | --- | --- |
| [`datakable`](packages/datakable/README.md) | `packages/datakable` | Main entry: `createTable` with the default preset (no React); `datakable/react` for `useDataTable` / `<DataTable />`; `datakable/core`, `datakable/messages` |
| [`@datakable/react`](packages/react/README.md) | `packages/react` | `useDataTable` hook (`"use client"` modules), no features by default |
| [`@datakable/core`](packages/core/README.md) | `packages/core` | Headless, framework-agnostic table: store, features, diagnostics. No React |
| `@datakable/docs` | `apps/docs` | Vite playground (private) |

`core`, `react` and `datakable` are released together with one version (Changesets fixed group).

## Nothing leaves your machine

DataKable makes no network request of its own and sends no telemetry. The only requests are the
ones your `fetcher` or `searchFn` makes. Diagnostics go to the console and to your `onDiagnostic`;
their `docs` URL is a string, never fetched. (Checked on 2026-11-29 by searching the source of the
three packages and of their runtime dependencies for `fetch`, `XMLHttpRequest`, `WebSocket` and
`sendBeacon`: no call.)

## What this is, and is not

- **It is** a table state and row pipeline (filter, search, sort, paginate) with typed columns,
  diagnostics and `explain()`, plus React bindings and an unstyled `<DataTable />`.
- **It is not** a styled component kit: `<DataTable />` renders `data-*` hooks, and
  `datakable/styles.css` is an optional stylesheet.
- **It is not** a data-fetching library: in server mode the table calls your `fetcher` with its
  state and shows what it returns.

## Under the hood

- The public API has been stable since 1.0 and follows semantic versioning. New in 2.3: faster
  search keystrokes and less memory for string sorts and `contains` filters, with no API change
  ([what's new in 2.3](docs/whats-new-in-2.3.md)).
- [What you can rely on](docs/README.md#what-you-can-rely-on): the memory, task-length and
  bundle-size budgets, exact results and compiled docs, each checked by a test, a budget or a
  script.
- [Performance](docs/how-to-use/performance.md): every budget scenario and its reading, and how
  the table meets them.
- The hero image is built by [`scripts/readme-hero.mjs`](scripts/readme-hero.mjs) from
  [`docs/eval-data/2.3.0-node22.jsonl`](docs/eval-data/2.3.0-node22.jsonl), measured with
  [`sort-name-probe.mjs`](docs/eval-data/sort-name-probe.mjs).
- The design is in the [design spec](docs/superpowers/specs/2026-10-12-core-api-design.md).

## Docs

| | |
| --- | --- |
| [Documentation index](docs/README.md) | every guide, example and troubleshooting page |
| [How to use](docs/how-to-use/README.md) | one part of the API per page |
| [Examples](docs/examples/README.md) | complete recipes, each compiled and run by a test |
| [How to fix](docs/how-to-fix/README.md) | troubleshooting by symptom, `DK_*` code and type error |
| [What's new in 2.3](docs/whats-new-in-2.3.md) | this release, with its numbers |

## Contributing

Requires Node `>=22.12` and pnpm 10 (`corepack enable`). The commands, conventions and the
release steps are in [Contributing](docs/contributing.md).

Developing and testing the repo needs Node 22 (`.nvmrc`; vitest needs >= 22.12), while the
published packages support `engines.node` >= 18.18. The gate runs locally, not on GitHub:
`pnpm ci:local` runs every check of CI's ubuntu jobs (install, lint, build, typecheck, test,
check:pkg, check:budgets) plus `check:catalog` and `audit`, then checks that floor by loading the
packed tarballs on Node 18: the one mise installs (18.20.8 here), or set `DATAKABLE_FLOOR_NODE` to
an 18.18 binary to test the exact floor. CI's Windows job is not covered. It refuses a Node other
than the one in `.nvmrc`: budgets differ between V8 versions. The CI workflow is kept, started by
hand only (Actions → CI → Run workflow).

## License

MIT © Supakit Kitjanabumrungsak
