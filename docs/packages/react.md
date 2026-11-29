# `@datakable/react` reference

The full API notes of [`@datakable/react`](../../packages/react/README.md), the React bindings:
the README keeps one example per topic and links each section here. The guide is
[React](../how-to-use/react.md).

## Install

React `>=18`. The modules of `<DataTable />` and `useDataTable` carry a `"use client"` directive,
so the Next.js app router treats them as client code even when a server component imports them
from here; the rest (core's `createTable`, …) stays usable on the server. Like core, it needs a
bundler that replaces `process.env.NODE_ENV` (see
[core](../../packages/core/README.md)). In Node.js (SSR, tests) it needs Node `>=18.18`. The
types need TypeScript `>=5.4`. `import '@datakable/react/messages'` once in the app entry keeps
the full diagnostic text (core's and `<DataTable />`'s) in production builds; it imports no React.

## useDataTable

`useDataTable(options)` takes `createTable`'s options (with `cell` / `invalidCell` returning a
`ReactNode`) and returns the table — its methods plus the installed features' APIs — with
`state` and `rowModel` for this render. The returned object is new whenever the table notifies
and the same object otherwise, so it works as a `useMemo` dependency.

- The table is created once per component instance (on the first render) and destroyed on
  unmount. Renders read it through `useSyncExternalStore`.
- **Read once, at creation:** `features`, `schema`, `invalidRows`, `initialState`,
  `initialData`, `name`, `timeout`, `strict`, `diagnostics`. A new inline `features` array never
  recreates the table. Hoist a `features` array with `as const`: as a plain array type the
  table's type loses the features' methods and state.
- **Synced** through `table.setOptions` in a layout effect, never during render: `data`,
  `columns`, `rowKey`, `state`, `onStateChange`, `interceptors`, `onDiagnostic`, `fetcher`,
  `rowCount`.
- `onStateChange` and `onDiagnostic` may be inline functions. `fetcher`, `onStateChange` and
  `onDiagnostic` reach the table as stable wrappers that call the latest prop, so a new reference
  does not refetch — call `refetch()` when a value the fetcher reads changes. Wrap the fetcher
  with `withFetcher()` (`@datakable/core/server`, also exported by `datakable`), and keep the
  function you wrap stable: `withFetcher` returns the same wrapper for the same function, so
  `fetcher={withFetcher(fetchUsers)}` with a module-level `fetchUsers` is fine, but an inline
  arrow function is a new fetcher on every render and reports `DK_UNSTABLE_OPTION` in development
  (hoist it or `useCallback` it).
- `columns`, `data` and a `rowKey` function are compared by reference. In development,
  `DK_UNSTABLE_COLUMNS` / `DK_UNSTABLE_OPTION` warn when a new same-shape value arrives on every
  render. Structural comparison is not used, because a changed `format` or `accessor` would then
  go stale silently.
- Controlled slices: pass `state` and `onStateChange` (example in
  [`datakable`](../../packages/datakable/README.md#controlled-state)).
- Status-driven UI: render from `table.rowModel.status` and `isInitialLoad` (the
  [status model](../../packages/core/README.md#status-model)).

## DataTable

`<DataTable />` renders sort headers with `aria-sort`, a search input (Enter = `flushSearch`, Esc =
`clearSearch`), pagination, and Loading / Error / Empty states from `status` + `isInitialLoad`,
for the features installed (this package installs none by default). Pass `table={useDataTable(…)}`
to render a table you set up yourself, `components` to replace the search input, pager or states,
and style it through the `data-*` hooks (`data-status`, `data-initial-load`, `data-sort`,
`data-invalid`), or import the optional `@datakable/react/styles.css` (zero-specificity rules,
themed through `--dk-*` custom properties). A `cell` that throws renders `⚠` in that cell (named
"Could not display this value" for screen readers, `DK_CALLBACK_FAILED`); so does a component it
returns that throws while rendering — each such cell has its own error boundary, and the other
cells keep rendering (`DK_RENDER_FAILED`). A component that throws elsewhere in the body shows the
Error state with a retry.

## SSR

`useDataTable` and `<DataTable />` render on the server: `initialState` applies there (client-mode
features filter, search and sort the HTML), and no async work starts. The fetcher's first request
and a `searchFn` for an initial query run after hydration (`status: 'pending'` until then, shown
as Loading by `<DataTable />`), unless `initialData` holds their result, in which case hydration
does not fetch again. A table that changed before the hydration commit reports
`DK_HYDRATION_MISMATCH`. Example: [`datakable` SSR](../../packages/datakable/README.md#ssr).

## See also

- [`@datakable/react` README](../../packages/react/README.md) — one example per topic.
- [React](../how-to-use/react.md), [Server rendering (SSR)](../how-to-use/ssr.md) — the guides.
- [Documentation index](../README.md)
