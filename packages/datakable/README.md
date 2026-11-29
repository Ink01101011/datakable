<picture>
  <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/Ink01101011/datakable/main/docs/assets/hero-sort-memory-light.png">
  <img alt="DataKable 2.3.0 against 2.2.0: a sort by name over 100,000 rows keeps 0.94 MB instead of 1.87 MB, and the first sort takes as long as before (248 against 251 ms)." src="https://raw.githubusercontent.com/Ink01101011/datakable/main/docs/assets/hero-sort-memory-dark.png" width="100%">
</picture>

# datakable

**Type-safe generic data table: zero-config by default, headless when you need it, with React on `datakable/react`.**

`useDataTable({ data })` sorts, filters, searches and paginates, with columns derived from the
data. Column keys are dot-paths of your row type, so a typo is a compile error, and every problem
is a `DK_*` diagnostic that says where, what the table did instead, and how to fix it.

[![npm version](https://img.shields.io/npm/v/datakable?color=cb3837&logo=npm)](https://www.npmjs.com/package/datakable)
[![npm downloads](https://img.shields.io/npm/dm/datakable?color=cb3837)](https://www.npmjs.com/package/datakable)
[![types: TypeScript](https://img.shields.io/npm/types/datakable?logo=typescript&logoColor=white)](https://www.npmjs.com/package/datakable)
[![license: MIT](https://img.shields.io/npm/l/datakable)](https://github.com/Ink01101011/datakable/blob/main/LICENSE)

[Quick start](#quick-start) · [Docs](https://github.com/Ink01101011/datakable/blob/main/docs/README.md) · [Examples](https://github.com/Ink01101011/datakable/blob/main/docs/examples/README.md) ·
[What's new in 2.3](https://github.com/Ink01101011/datakable/blob/main/docs/whats-new-in-2.3.md) · [Contributing](https://github.com/Ink01101011/datakable/blob/main/README.md#contributing)

This is the batteries-included entry: `createTable` with the default preset, no React; React on
`datakable/react`. The full notes behind each section below are in the
[`datakable` reference](https://github.com/Ink01101011/datakable/blob/main/docs/packages/datakable.md).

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

### Controlled state

Own any state slice (for example to sync sorting with the URL); the table owns the rest.

```tsx
import { type SortingState, useDataTable } from 'datakable/react'
import { useState } from 'react'

type User = { id: number; name: string }

export function Users({ users }: { users: User[] }) {
  // Own one slice (e.g. to sync it with the URL); the store keeps the rest.
  const [sorting, setSorting] = useState<SortingState<User>>({ by: [] })
  const table = useDataTable({
    data: users,
    state: { sorting },
    onStateChange: (updater) => {
      const next = updater({ sorting })
      if (next.sorting) setSorting(next.sorting)
    },
  })
  return (
    <button type="button" onClick={() => table.toggleSort('name')}>
      Sort by name ({table.getSortDirection('name') || 'none'})
    </button>
  )
}
```

### Without React

`createTable` is the same table without React (example:
[`@datakable/core` zero-config](https://github.com/Ink01101011/datakable/tree/main/packages/core#zero-config)).
`datakable/core` re-exports `@datakable/core`, which installs no features unless you pass them.
Loading, empty and error states:
[status model](https://github.com/Ink01101011/datakable/tree/main/packages/core#status-model).

### Diagnostics in production

```ts
// In production builds, diagnostics keep code, where, context and a docs URL, but not the text.
// Import once in the app entry to keep the full problem / impact / fix text in production:
import 'datakable/messages'
```

Redaction, `onDiagnostic` (e.g. Sentry), `strict` and `explain()`:
[`@datakable/core` diagnostics](https://github.com/Ink01101011/datakable/tree/main/packages/core#diagnostics).

### DataTable

```tsx
import { DataTable, type DataTableComponents, useDataTable } from 'datakable/react'

type User = { id: number; name: string; age: number }

// Zero-config: columns come from the data; sort headers (with aria-sort), a search input
// (Enter commits, Esc clears), pagination, and Loading / Empty / Error states. Unstyled: style
// the data-* hooks (data-status, data-initial-load, data-sort, data-invalid, …).
export function AllUsers({ users }: { users: User[] }) {
  return <DataTable data={users} rowKey="id" caption="Users" />
}

// Replace any part; the others stay built in.
const components: DataTableComponents = {
  Empty: ({ filtered }) => <p>{filtered ? 'No user matches.' : 'No users yet.'}</p>,
  Loading: () => <p role="status">Loading users…</p>,
}

// Or render a table you set up yourself (features, controlled state, a fetcher, …).
export function Oldest({ users }: { users: User[] }) {
  const table = useDataTable({
    data: users,
    rowKey: 'id',
    initialState: { sorting: { by: [{ id: 'age', desc: true }] } },
  })
  return <DataTable table={table} components={components} />
}
```

What `<DataTable />` renders, its states and `datakable/styles.css`:
[DataTable](https://github.com/Ink01101011/datakable/blob/main/docs/packages/datakable.md#datatable).

### SSR

```tsx
import {
  DataTable,
  type FetchParams,
  type FetchResult,
  pagination,
  sorting,
  withFetcher,
} from 'datakable/react'

type User = { id: number; name: string }

async function fetchUsers({ sort, pageIndex, pageSize, signal }: FetchParams) {
  const params = new URLSearchParams({
    sort: (sort ?? []).map((s) => `${s.desc ? '-' : ''}${s.id}`).join(','),
    page: String(pageIndex),
    size: String(pageSize),
  })
  const res = await fetch(`/api/users?${params}`, { signal })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return (await res.json()) as FetchResult<User> // { rows, rowCount }
}

// Read once, at creation: define features outside the component. `as const` keeps the tuple
// type, so a `useDataTable` result would keep each feature's methods (here <DataTable /> needs none).
const features = [
  sorting({ mode: 'server' }),
  pagination({ mode: 'server', pageSize: 20 }),
] as const

// Rendered on the server, then hydrated. `firstPage` / `rowCount` were fetched on the server
// for the same initial state (e.g. parsed from the URL and passed as `initialState`).
export function Users({ firstPage, rowCount }: { firstPage: User[]; rowCount: number }) {
  return (
    <DataTable
      rowKey="id"
      features={features}
      fetcher={withFetcher(fetchUsers)}
      // The server HTML shows these rows and hydration does not fetch them again. Without
      // initialData nothing is fetched on the server: the HTML shows Loading (status 'pending',
      // DK_SSR_ASYNC_DEFERRED) and the browser fetches right after hydrating.
      initialData={firstPage}
      rowCount={rowCount}
    />
  )
}
```

Without React, `createDeferred` / `startTable` give your own bindings the same behaviour
([what rendering on the server does](https://github.com/Ink01101011/datakable/blob/main/docs/packages/datakable.md#ssr)):

```ts
import {
  createDeferred,
  createTable,
  type FetchResult,
  sorting,
  startTable,
  withFetcher,
} from 'datakable'

type User = { id: number; name: string }

// For your own bindings (useDataTable does this for you): a table created inside
// createDeferred starts no async work — no fetcher request, no searchFn call, no timer.
const table = createDeferred(() =>
  createTable({
    rowKey: 'id',
    features: [sorting({ mode: 'server' })],
    fetcher: withFetcher(
      async ({ signal }) =>
        (await (await fetch('/api/users', { signal })).json()) as FetchResult<User>,
    ),
  }),
)

// On the server: render from the row model as it is (status 'pending', no rows yet).
console.log(table.getRowModel().status) // 'pending'

// In the browser, once the server HTML is hydrated: the deferred request starts.
startTable(table)
```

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

> The public API is stable and follows semantic versioning. New in 2.3: faster search keystrokes
> and less memory for string sorts and `contains` filters, with no API change
> ([what's new in 2.3](https://github.com/Ink01101011/datakable/blob/main/docs/whats-new-in-2.3.md)).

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
