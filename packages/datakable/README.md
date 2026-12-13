<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/Ink01101011/datakable/main/docs/assets/logo-light.png">
    <img src="https://raw.githubusercontent.com/Ink01101011/datakable/main/docs/assets/logo-dark.png" alt="DataKable logo: a table with a blue header and a tick on one row, next to the name DataKable" width="320">
  </picture>
</p>

# datakable

A type-safe data table for React and plain TypeScript: the batteries-included entry of DataKable.

**A typo in a column name fails the build, and when a row is missing the table tells you which step removed it.**

`useDataTable({ data })` on `datakable/react` sorts, filters, searches and paginates, with columns
derived from the data: zero-config by default, headless when you need it. `createTable` is the same
table with the default preset and no React. Column keys are dot-paths of your row type, and every
problem is a `DK_*` diagnostic that says where, what the table did instead, and how to fix it.

[![npm version](https://img.shields.io/npm/v/datakable?color=cb3837&logo=npm)](https://www.npmjs.com/package/datakable)
[![npm downloads](https://img.shields.io/npm/dm/datakable?color=cb3837)](https://www.npmjs.com/package/datakable)
[![types: TypeScript](https://img.shields.io/npm/types/datakable?logo=typescript&logoColor=white)](https://www.npmjs.com/package/datakable)
[![license: MIT](https://img.shields.io/npm/l/datakable)](https://github.com/Ink01101011/datakable/blob/main/LICENSE)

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

`useDataTable` is typed against the row type: `toggleSort('nmae')` does not compile. How options
are synced and why `columns` must be stable:
[`@datakable/react`](https://github.com/Ink01101011/datakable/tree/main/packages/react) and the
[reference](https://github.com/Ink01101011/datakable/blob/main/docs/packages/datakable.md#react).

<details>
<summary>Without React, requirements, bundler</summary>

`npm install datakable` alone: `react` (`>=18`) is an optional peer, needed only by
`datakable/react`. Node `>=18.18` in Node.js, TypeScript `>=5.4` for the types. DataKable reads
`process.env.NODE_ENV`, which Vite, webpack, Next.js, Rollup and esbuild replace; unbundled browser
code without it throws `ReferenceError: process is not defined`. Details and the Next.js app
router: [Install](https://github.com/Ink01101011/datakable/blob/main/docs/packages/datakable.md#install).

</details>

<details>
<summary>Upgrading from 1.x</summary>

Version 2.0 moved `useDataTable`, `<DataTable />` and their types from `datakable` to
`datakable/react`: replace `from 'datakable'` with `from 'datakable/react'` in a React app
([migrating from 1.x](https://github.com/Ink01101011/datakable/blob/main/docs/how-to-use/entry-points.md#migrating-from-1x)).

</details>

## Without / With

| Without DataKable | With DataKable |
| --- | --- |
| A mistyped column key shows an empty column at runtime | `toggleSort('nmae')` does not compile |
| The table shows fewer rows and nothing says why | `explainRow(key)` names the step that removed a row |
| Duplicate keys and bad data fail quietly | A `DK_*` diagnostic with where, impact and a fix |

## What you get

- Sorting, filters, search and pagination from `useDataTable({ data })` or `createTable({ data })`.
- Column keys and filters typed against your row type.
- A `DK_*` diagnostic for every problem, and `explain()` / `explainRow(key)`.
- An unstyled `<DataTable />` with Loading, Empty and Error states, and an optional stylesheet.
- Server mode and SSR, with the same table.

## Reference

Each topic has its example and full notes in the
[`datakable` reference](https://github.com/Ink01101011/datakable/blob/main/docs/packages/datakable.md):

| Topic | What it covers |
| --- | --- |
| [Controlled state](https://github.com/Ink01101011/datakable/blob/main/docs/packages/datakable.md#controlled-state) | own a state slice (e.g. sorting synced with the URL); the table owns the rest |
| [DataTable](https://github.com/Ink01101011/datakable/blob/main/docs/packages/datakable.md#datatable) | zero-config `<DataTable />`, replacing its parts, its states and `datakable/styles.css` |
| [SSR](https://github.com/Ink01101011/datakable/blob/main/docs/packages/datakable.md#ssr) | rendering on the server with `initialData`, and `createDeferred` / `startTable` without React |
| [Diagnostics in production](https://github.com/Ink01101011/datakable/blob/main/docs/packages/datakable.md#diagnostics-in-production) | `import 'datakable/messages'` keeps the full text; redaction, `onDiagnostic`, `strict` |
| [Without React](https://github.com/Ink01101011/datakable/blob/main/docs/packages/datakable.md#without-react) | `createTable`, and `datakable/core`, which installs no features unless you pass them |
| [Loading, empty and error states](https://github.com/Ink01101011/datakable/blob/main/docs/packages/datakable.md#loading-empty-and-error-states) | `status` and `isInitialLoad` |

### Entry points

| Import | What |
| --- | --- |
| `datakable` | `createTable` with the default preset, plus everything from `@datakable/core`; no React |
| `datakable/react` | everything from `datakable`, plus `useDataTable` and `<DataTable />` with the default preset and everything from `@datakable/react` |
| `datakable/core` | `@datakable/core` as is (no preset by default) |
| `datakable/messages` | side-effect import: full diagnostic text in production (no React) |
| `datakable/styles.css` | optional stylesheet for `<DataTable />` (~1 kB gzip) |

## Nothing leaves your machine

DataKable makes no network request of its own and sends no telemetry: the only requests are the
ones your `fetcher` or `searchFn` makes
([how this was checked](https://github.com/Ink01101011/datakable/blob/main/README.md#nothing-leaves-your-machine)).

## What this is, and is not

A typed table state and row pipeline with React bindings and an unstyled `<DataTable />`; not a
styled component kit, and not a data-fetching library (server mode calls your `fetcher`).

## Under the hood

> The public API is stable and follows semantic versioning. What each release changed, with its
> numbers: the [release notes](https://github.com/Ink01101011/datakable/releases) and
> [what's new in 2.4](https://github.com/Ink01101011/datakable/blob/main/docs/whats-new-in-2.4.md) ([2.3](https://github.com/Ink01101011/datakable/blob/main/docs/whats-new-in-2.3.md)).

[What you can rely on](https://github.com/Ink01101011/datakable/blob/main/docs/README.md#what-you-can-rely-on)
(budgets, exact results, compiled docs) and
[Performance](https://github.com/Ink01101011/datakable/blob/main/docs/how-to-use/performance.md).

## Docs

| | |
| --- | --- |
| [Documentation](https://github.com/Ink01101011/datakable/blob/main/docs/README.md) | guides, examples and troubleshooting |
| [`datakable` reference](https://github.com/Ink01101011/datakable/blob/main/docs/packages/datakable.md) | the full notes of this README |
| [`@datakable/core`](https://github.com/Ink01101011/datakable/tree/main/packages/core) | the headless table: features, columns, schema, server mode, diagnostics |
| [`@datakable/react`](https://github.com/Ink01101011/datakable/tree/main/packages/react) | the React bindings |

## Contributing

See [Contributing](https://github.com/Ink01101011/datakable/blob/main/README.md#contributing).

## License

MIT
