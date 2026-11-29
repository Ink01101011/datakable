# `datakable` reference

The full API notes of [`datakable`](../../packages/datakable/README.md), the batteries-included
entry: the README keeps one example per topic and links each section here. The guides in
[How to use](../how-to-use/README.md) explain the same API topic by topic.

## The package

`datakable` is framework-free: it re-exports
[`@datakable/core`](../../packages/core/README.md), and its `createTable` installs the default
preset — `columnFilters()`, `validity()`, `search()`, `sorting()`, `pagination()` — when you pass
no `features`. `datakable/react` adds [`@datakable/react`](../../packages/react/README.md):
`useDataTable` and `<DataTable />` with the same preset.

Version 2.0 moved `useDataTable`, `<DataTable />` and their types from `datakable` to
`datakable/react`: replace `from 'datakable'` with `from 'datakable/react'` in a React app
([migrating from 1.x](../how-to-use/entry-points.md#migrating-from-1x)).

## Install

Without React, `npm install datakable`: `react` (`>=18`) is an optional peer, needed only by
`datakable/react`. `datakable`, `datakable/core` and `datakable/messages` import no React. The
package is ESM + CJS with types, one file per module: a bundle that uses only `createTable`
contains no React. Only the modules of `<DataTable />` and `useDataTable` are marked
`"use client"`, so `createTable` also works on the server. With the Next.js app router, a server
component can render `<DataTable />` with plain data props; call `useDataTable`, or pass functions
(cells, features, a fetcher), from a client component (a `'use client'` file). In Node.js (SSR,
tests) it needs Node `>=18.18`. The types need TypeScript `>=5.4`.

**Bundler requirement:** DataKable reads `process.env.NODE_ENV` to strip development-only checks
and message text. Vite, webpack, Next.js, Rollup (`@rollup/plugin-replace`) and esbuild
(`--define:process.env.NODE_ENV='"production"'`) replace it; without that replacement, unbundled
browser code throws `ReferenceError: process is not defined`, as React and Redux do.

## React

`useDataTable` returns the table (its methods plus every installed feature's API) with `state` and
`rowModel` for the current render. Everything is typed against the row type: `toggleSort('nmae')`
or `setColumnFilter('name', { type: 'range', … })` do not compile. Passing `features` replaces the
preset entirely, and only the installed features' state and methods exist on the type. `features`
is read once, so hoist the array out of the component with `as const`: a plain array type loses
which features it holds, and the table's type loses their methods (TS2339).

How options are synced, which ones are read once, and why `columns` must be stable:
[`@datakable/react`](../../packages/react/README.md#usedatatable).

## Without React

`createTable` is the same table without React: subscribe to it, or read `getState()` /
`getRowModel()` whenever you need them. `datakable/core` re-exports `@datakable/core` unchanged;
its `createTable` installs **no** features unless you pass them (see
[Features](../../packages/core/README.md#features)).

## Loading, empty and error states

`getRowModel()` (`table.rowModel` in React) carries `status` and `isInitialLoad`:

| `status` | Meaning |
| --- | --- |
| `'idle'` | the row model is current |
| `'validating'` | an async schema is running |
| `'pending'` | a search debounce is waiting, time-sliced work (search index, string sort over large data) is running, or async work waits for the client after SSR |
| `'searching'` | an async `searchFn` is in flight |
| `'fetching'` | a `fetcher` request is in flight |
| `'error'` | something affected the row model; the last good rows are still shown |

`isInitialLoad` is `true` until the table has had rows to show once (an empty result counts), and
never goes back. `fetching` + `isInitialLoad` is a full loading state; `fetching` + `!isInitialLoad`
is a refresh over stale rows. A change of either always notifies subscribers — status is never
silent. Details: [status model](../../packages/core/README.md#status-model).

## Diagnostics in production

Diagnostics (`DK_*` codes with `where`, `impact` and `fix`) print to the console in development.
Production builds keep `code`, `where`, `context` and a docs URL, and strip the text. Importing
`datakable/messages` once in your app entry keeps the full text in production. Redaction,
`onDiagnostic` (e.g. Sentry), `strict` and `explain()`:
[`@datakable/core` diagnostics](../../packages/core/README.md#diagnostics).

## DataTable

`<DataTable />` takes `useDataTable`'s options (or `table`), plus `components` and `caption`. It
renders what the installed features provide: without `search()` there is no search input, without
`pagination()` no pager. Loading shows while the first rows are on their way (`isInitialLoad` with
`fetching` / `searching` / `validating`, or `pending` for async work deferred by SSR), Error when
the first load failed (with a retry), Empty once loaded with zero rows, and a refresh indicator
over stale rows otherwise. Rows flagged by a schema (`invalidRows: 'flag'`) get
`data-invalid` / `aria-invalid`. A `cell` / `format` that throws renders `⚠` in that cell
(`DK_CALLBACK_FAILED`), and so does a component returned by `cell` that throws while rendering
(`DK_RENDER_FAILED`, per-cell error boundary; the other cells keep rendering). A component that
throws elsewhere in the body shows the Error state with a retry instead of unmounting the page.

For a default look, import `datakable/styles.css` once (e.g. `import 'datakable/styles.css'` in
your app entry). It styles only those hooks, every rule has zero specificity (`:where()`), so
your own CSS always wins, and it themes through `--dk-*` custom properties (`--dk-accent`,
`--dk-border`, `--dk-danger`, …) with a dark set under `prefers-color-scheme: dark`. Without that
import, DataKable adds no CSS at all.

## SSR

- Rendering starts no async work: the fetcher's first request and a `searchFn` for an initial
  query run after hydration, unless `initialData` already holds their result.
- `initialState` (e.g. `?q=ada&sort=-age` parsed from the URL) applies on the server: client-mode
  features filter, search and sort the HTML.
- The hydrated client renders the same snapshot as the server; a table that changed before the
  hydration commit reports `DK_HYDRATION_MISMATCH`, naming the slices. Time-sliced work never runs
  on the server or for the first row model, so it cannot cause a mismatch.

Without React, `createDeferred` / `startTable` give your own bindings the same behaviour.

## See also

- [`datakable` README](../../packages/datakable/README.md) — one example per topic.
- [React](../how-to-use/react.md), [Server rendering (SSR)](../how-to-use/ssr.md),
  [Entry points](../how-to-use/entry-points.md) — the guides.
- [Documentation index](../README.md)
