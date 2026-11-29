<picture>
  <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/Ink01101011/datakable/main/docs/assets/hero-sort-memory-light.png">
  <img alt="DataKable 2.3.0 against 2.2.0: a sort by name over 100,000 rows keeps 0.94 MB instead of 1.87 MB, and the first sort takes as long as before (248 against 251 ms)." src="https://raw.githubusercontent.com/Ink01101011/datakable/main/docs/assets/hero-sort-memory-dark.png" width="100%">
</picture>

# @datakable/react

**React bindings for DataKable: a type-safe `useDataTable` hook and `<DataTable />`, headless when you need it.**

`useDataTable({ data, features })` runs the features you pass over your rows and re-renders on
change. Column keys are dot-paths of your row type, so a typo is a compile error, and every problem
is a `DK_*` diagnostic that says where, what the table did instead, and how to fix it.

[![npm version](https://img.shields.io/npm/v/%40datakable%2Freact?color=cb3837&logo=npm)](https://www.npmjs.com/package/@datakable/react)
[![npm downloads](https://img.shields.io/npm/dm/%40datakable%2Freact?color=cb3837)](https://www.npmjs.com/package/@datakable/react)
[![types: TypeScript](https://img.shields.io/npm/types/%40datakable%2Freact?logo=typescript&logoColor=white)](https://www.npmjs.com/package/@datakable/react)
[![license: MIT](https://img.shields.io/npm/l/%40datakable%2Freact)](https://github.com/Ink01101011/datakable/blob/main/LICENSE)

[Quick start](#quick-start) · [Docs](https://github.com/Ink01101011/datakable/blob/main/docs/README.md) · [Examples](https://github.com/Ink01101011/datakable/blob/main/docs/examples/README.md) ·
[What's new in 2.3](https://github.com/Ink01101011/datakable/blob/main/docs/whats-new-in-2.3.md) · [Contributing](https://github.com/Ink01101011/datakable/blob/main/README.md#contributing)

This package holds the React bindings: the `useDataTable` hook and `<DataTable />` over the
[`@datakable/core`](https://github.com/Ink01101011/datakable/tree/main/packages/core) table store.
Most apps want [`datakable/react`](https://github.com/Ink01101011/datakable/tree/main/packages/datakable),
whose `useDataTable` also installs the default feature preset; this package installs **no**
features unless you pass them. The full notes behind each section below are in the
[`@datakable/react` reference](https://github.com/Ink01101011/datakable/blob/main/docs/packages/react.md).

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
npm install @datakable/react @datakable/core react
```

<details>
<summary>Requirements, Next.js, production messages</summary>

React `>=18`, Node `>=18.18` in Node.js, TypeScript `>=5.4`, and a bundler that replaces
`process.env.NODE_ENV`. The modules of `<DataTable />` and `useDataTable` are marked
`"use client"`. `import '@datakable/react/messages'` keeps the full diagnostic text in production
([details](https://github.com/Ink01101011/datakable/blob/main/docs/packages/react.md#install)).

</details>

## Without / With

| Without DataKable | With DataKable |
| --- | --- |
| A new inline options object recreates or refetches the table | Options are read once or synced; fetchers reach the table as stable wrappers |
| A cell that throws unmounts the page | That cell renders `⚠`; the other cells keep rendering |

## What you get

- `useDataTable`: the table created once per component, read through `useSyncExternalStore`.
- `<DataTable />`: sort headers, a search input, a pager and Loading / Error / Empty states.
- Development warnings (`DK_UNSTABLE_COLUMNS`, `DK_UNSTABLE_OPTION`) for unstable references.
- Server rendering, where hydration does not fetch again what `initialData` holds.

## Reference

### useDataTable

```tsx
import { type ColumnDef, pagination, sorting } from '@datakable/core'
import { useDataTable } from '@datakable/react'
import type { ReactNode } from 'react'

type User = { id: number; name: string; age: number }

// Columns are compared by reference: define them outside the component, or memoise them
// (DK_UNSTABLE_COLUMNS warns in development when a new same-shape array arrives every render).
const columns: ColumnDef<User, ReactNode>[] = [
  { key: 'name', header: 'Name', cell: ({ value }) => <strong>{value}</strong> },
  { key: 'age', header: 'Age' },
]

export function Users({ users }: { users: User[] }) {
  // @datakable/react installs no features by default; `datakable` adds the preset.
  const table = useDataTable({
    data: users,
    rowKey: 'id',
    columns,
    features: [sorting(), pagination({ pageSize: 20 })],
  })
  return (
    <ul aria-busy={table.rowModel.status !== 'idle'}>
      {table.rowModel.rows.map((row) => (
        <li key={row.key}>{row.original.name}</li>
      ))}
    </ul>
  )
}
```

Which options are read once and which are synced, and why `columns` must be stable:
[useDataTable](https://github.com/Ink01101011/datakable/blob/main/docs/packages/react.md#usedatatable).

### DataTable

```tsx
import { type ColumnDef, pagination, search, sorting } from '@datakable/core'
import { DataTable } from '@datakable/react'
import type { ReactNode } from 'react'

type User = { id: number; name: string; age: number }

const columns: ColumnDef<User, ReactNode>[] = [
  { key: 'name', header: 'Name' },
  { key: 'age', header: 'Age', sortable: false },
]
// @datakable/react's DataTable renders what the installed features provide (none by default).
const features = [search(), sorting(), pagination({ pageSize: 20 })]

export function Users({ users }: { users: User[] }) {
  return <DataTable data={users} rowKey="id" columns={columns} features={features} />
}
```

What it renders, its states and styling:
[DataTable](https://github.com/Ink01101011/datakable/blob/main/docs/packages/react.md#datatable).

### SSR

`useDataTable` and `<DataTable />` render on the server and start no async work there
([details](https://github.com/Ink01101011/datakable/blob/main/docs/packages/react.md#ssr)). Example:
[`datakable` SSR](https://github.com/Ink01101011/datakable/tree/main/packages/datakable#ssr).

## Nothing leaves your machine

DataKable makes no network request of its own and sends no telemetry: the only requests are the
ones your `fetcher` or `searchFn` makes
([how this was checked](https://github.com/Ink01101011/datakable/blob/main/README.md#nothing-leaves-your-machine)).

## What this is, and is not

React bindings over the headless core; no features by default (use `datakable/react` for the
preset), and not a styled component kit (`styles.css` is optional).

## Under the hood

> The public API has been stable since 1.0 and follows semantic versioning. Guides, examples and
> troubleshooting: the [documentation](https://github.com/Ink01101011/datakable/blob/main/docs/README.md).

[What you can rely on](https://github.com/Ink01101011/datakable/blob/main/docs/README.md#what-you-can-rely-on)
and [Performance](https://github.com/Ink01101011/datakable/blob/main/docs/how-to-use/performance.md).

## Docs

| | |
| --- | --- |
| [Documentation](https://github.com/Ink01101011/datakable/blob/main/docs/README.md) | guides, examples and troubleshooting |
| [`@datakable/react` reference](https://github.com/Ink01101011/datakable/blob/main/docs/packages/react.md) | the full notes of this README |
| [React guide](https://github.com/Ink01101011/datakable/blob/main/docs/how-to-use/react.md) | the hook and the component, step by step |

## Contributing

See [Contributing](https://github.com/Ink01101011/datakable/blob/main/README.md#contributing).

## License

MIT
