# DataKable documentation

DataKable is a type-safe generic data table for React: zero-config by default, headless when you
need it. `useDataTable({ data })` sorts, filters, searches and paginates, with columns derived from
the data; column keys are dot-paths of your row type, so a typo is a compile error; and every
problem becomes a diagnostic with a stable `DK_*` code, the exact location and a concrete fix. This
is the central index of the docs: every guide, example and troubleshooting page is linked from
here.

**New in 2.4:** a sort by two text columns more than three times faster than in 2.3.0, a faster
first `contains` keystroke over a few long texts, faster search where values repeat, and less
memory with a filter, with nothing to do on upgrade. See [What's new in 2.4](whats-new-in-2.4.md)
(and [2.3](whats-new-in-2.3.md)).

## What you can rely on

Each point is checked by a test, a budget or a script in the repository.

- **At most 5 MB of table state at 100,000 rows.** CI fails when a memory scenario (filters,
  sorts, searches, zero-config tables) keeps more than 5 MB beyond the data:
  [`budgets/memory.budget.test.ts`](../budgets/memory.budget.test.ts), 27 scenarios, the largest
  reading 4.58 to 4.61 MB across runs of `pnpm check:budgets` on 2.4.0 (4.62 MB run alone; taken
  one task after the scenario's last step). The promise covers exactly
  those combinations; a sort by a string column of many distinct values together with a
  `contains` filter is outside it (5.08 to 5.14 MB with a second string sort column). The scenarios,
  their readings and what is outside the promise are listed in
  [Performance](how-to-use/performance.md#budgets).
- **No task over 50 ms.** Building the search index and sorting strings at 100k rows run in
  slices: the release gate (`pnpm check:budgets`) fails a longest task over 50 ms, and a type,
  sort or page response at 10k rows of 100 ms or more, under a 4x CPU throttle
  ([`budgets/interaction.budget.test.ts`](../budgets/interaction.budget.test.ts); shared CI runners
  print these timings instead of failing on them). In 16 runs of `pnpm check:budgets` on 2.4.0, on
  Node 22 on a busy host (load average up to 6.3; each figure the median of 5 processes), the
  longest task was the first query over 100k cells of 300 words, 42.3 to 50.4 ms: the margin to
  the 50 ms budget is small, and one of the 16 runs failed it at 50.4 ms. Sorting 100k rows by
  name read 28.6 to 29.9 ms.
- **A bundle size that cannot creep.** Each entry point has a gzip size limit that CI enforces
  ([`scripts/size-limits.mjs`](../scripts/size-limits.mjs)); raising one needs a stated reason. In
  2.4.0, without React and the dependencies: 14.86 KB for `createTable` from `@datakable/core`,
  36.61 KB for `<DataTable />` with every feature
  ([all entries](how-to-use/performance.md#budgets)).
- **Exact results.** What the table caches between keystrokes and data versions (search scores
  and words, collation ranks, `contains` folds) is tested against a table computed from scratch,
  over randomised sequences of edits (`pnpm test`: 2,966 tests in 184 files on 2.4.0). The search engine upgrade is tested against results
  recorded with the previous version
  ([`ex-search-2.3.test.ts`](../packages/core/src/features/search/ex-search-2.3.test.ts)).
- **Typed, documented diagnostics.** Every `DK_*` code has a section in the
  [diagnostics reference](how-to-fix/errors.md) with a real example, and a test fails when
  one is missing. Type errors are checked by type tests (`*.test-d.ts`).
- **Headless, React or server.** `datakable` loads and runs without React and under React Server
  Components (`pnpm check:pkg`), and CI loads the packed packages on Node 18.18, the lowest
  supported version; see [Entry points](how-to-use/entry-points.md) and
  [Server rendering (SSR)](how-to-use/ssr.md).
- **Docs that compile.** Every TypeScript example in these docs and the READMEs is compiled
  against the built packages, and a test fails when a page and its example file differ
  ([below](#contributing-to-the-docs)).

## Start here

1. [Getting started](how-to-use/getting-started.md) — install, render a zero-config table, and
   meet the bundler requirement.
2. [A zero-config table from an array](examples/zero-config.md) — the same in a complete recipe.
3. [Core concepts](how-to-use/core-concepts.md) — the table, the pipeline, the row model and the
   status model, which every other page builds on.
4. [React](how-to-use/react.md) or [Columns and row keys](how-to-use/columns-and-row-keys.md) —
   then the guide for whatever you need next, below.
5. When the console prints a `DK_*` code or TypeScript rejects a column:
   [How to fix](how-to-fix/README.md).

## How to use

Guides, one part of the API per page ([section index](how-to-use/README.md)).

- Basics: [Getting started](how-to-use/getting-started.md) ·
  [Core concepts](how-to-use/core-concepts.md) · [State](how-to-use/state.md) ·
  [Columns and row keys](how-to-use/columns-and-row-keys.md)
- Features: [Features](how-to-use/features.md) · [Column filters](how-to-use/column-filters.md) ·
  [Search](how-to-use/search.md) · [Sorting](how-to-use/sorting.md) ·
  [Pagination](how-to-use/pagination.md) · [Validity](how-to-use/validity.md)
- Data: [Server mode](how-to-use/server-mode.md) ·
  [Schema validation](how-to-use/schema-validation.md)
- React and rendering: [React](how-to-use/react.md) ·
  [Server rendering (SSR)](how-to-use/ssr.md)
- Debugging and extending: [Diagnostics](how-to-use/diagnostics.md) ·
  [Custom features and interceptors](how-to-use/custom-features-and-interceptors.md) ·
  [Performance](how-to-use/performance.md) · [Entry points](how-to-use/entry-points.md)

## Examples

Complete recipes, each compiled and run by a test ([section index](examples/README.md)).

- On screen: [A zero-config table](examples/zero-config.md) ·
  [Custom columns](examples/custom-columns.md) ·
  [A headless table](examples/headless-table.md) · [Theming](examples/theming.md)
- Server data: [A server-side table](examples/server-side-table.md) ·
  [Search through an API](examples/async-search.md) ·
  [Server rendering with Next.js](examples/nextjs-ssr.md)
- State and data quality: [Validate rows with a schema](examples/schema-validation.md) ·
  [State in the URL](examples/url-state.md) · [Large data](examples/large-data.md)
- Extending: [A custom feature: row selection](examples/row-selection-feature.md) ·
  [A logging interceptor](examples/logging-interceptor.md) ·
  [Report diagnostics to an error tracker](examples/error-reporting.md)

## How to fix

Troubleshooting by symptom, by `DK_*` code and by type error
([section index](how-to-fix/README.md)).

- Reference: [Diagnostics reference](how-to-fix/errors.md) (every `DK_*` code) ·
  [Reading type errors](how-to-fix/reading-type-errors.md)
- Rows and features: [The table shows no rows](how-to-fix/no-rows.md) ·
  [Sorting or filtering does nothing](how-to-fix/sorting-or-filtering-does-nothing.md) ·
  [Search finds nothing, or is slow](how-to-fix/search-finds-nothing-or-is-slow.md)
- React and SSR: [Endless re-renders or a frozen page](how-to-fix/endless-re-renders.md) ·
  [SSR and hydration problems](how-to-fix/ssr-and-hydration.md)
- Server data: [The loading state never ends](how-to-fix/loading-never-ends.md) ·
  [Fetch errors and retries](how-to-fix/fetch-errors-and-retries.md) ·
  [`DK_INVALID_OPTION` for `schema`, `fetcher` or `searchFn`](how-to-fix/unwrapped-schema-fetcher-or-searchfn.md)
- Builds and production: [The bundle is too big](how-to-fix/bundle-too-big.md) ·
  [`process is not defined`](how-to-fix/process-is-not-defined.md) ·
  [Diagnostics have no text in production](how-to-fix/diagnostics-without-text-in-production.md) ·
  [Memory and speed with many rows](how-to-fix/large-data.md)

The diagnostics reference and the type-error guide used to live at `docs/errors.md` and
`docs/reading-type-errors.md`; those addresses stay as pointer pages, because every diagnostic's
`docs` URL links to `docs/errors.md#<code>`.

## Package reference

Each package README says what the package is and starts you off:

- [`datakable`](../packages/datakable/README.md) — the main entry: `createTable` with the default
  feature preset (no React), and `useDataTable` and `<DataTable />` on `datakable/react`.
- [`@datakable/react`](../packages/react/README.md) — the React bindings, with no features unless
  you pass them.
- [`@datakable/core`](../packages/core/README.md) — the headless, framework-agnostic table store,
  features, diagnostics and `explain()`.

The API reference of each package, with an example per topic, is the
[`datakable` reference](packages/datakable.md), the [`@datakable/react` reference](packages/react.md)
and the [`@datakable/core` reference](packages/core.md); the READMEs keep their first examples and
link every other topic there. Working on the repository itself (commands,
conventions, releasing): [Contributing](contributing.md).

DataKable follows semantic versioning from 1.0: a breaking change to the public API, including a
`DK_*` code's meaning, ships only in a new major version. `core`, `react` and `datakable` always
share one version. What each release changed: [What's new in 2.4](whats-new-in-2.4.md),
[What's new in 2.3](whats-new-in-2.3.md), and the
[changelog](../packages/datakable/CHANGELOG.md).

## Contributing to the docs

Two tests keep these pages true; both pick up new pages and files with no registration.

- **Code is compiled.** Every ` ```ts ` / ` ```tsx ` block of a page under `docs/` (not
  `docs/superpowers/`) is a file of `packages/datakable/src/docs-examples/`, which
  `pnpm typecheck` compiles against the built packages. The n-th TypeScript block of
  `docs/<section>/<page>.md` is the file `docs-examples/<section>/<page>/<n>-<slug>.ts` (or
  `.tsx`), and the block's text is exactly the file's text. A file no block shows fails the test,
  except helpers: files or folders whose name starts with `_` (shared sample data, for instance)
  may be imported by examples without being shown.
  `packages/datakable/src/docs-examples.test.ts` checks this.
- **Links resolve.** Every relative link in `docs/` and in the four READMEs must point to an
  existing file, and a `#anchor` to a heading of the target page (GitHub's rules: lower case,
  punctuation removed, spaces become `-`). Every page must be reachable from this index.
  `packages/datakable/src/docs-links.test.ts` checks this.

To add a page:

1. Write `docs/<section>/<page>.md`: a title, one paragraph on what the page is for, the body
   sections, and a "See also" list of links. English, in the voice of the READMEs.
2. Write each TypeScript block as `packages/datakable/src/docs-examples/<section>/<page>/<n>-<slug>.ts(x)`
   first, run `pnpm build && pnpm typecheck`, then paste the file into the page as-is. Describe
   only the API that exists: read the source and the package exports.
3. Show console or other output in a ` ```text ` block only when a test checks it against what
   DataKable prints (as `errors-doc.test.tsx` does for [the diagnostics reference](how-to-fix/errors.md));
   otherwise leave it out. Shell commands go in ` ```sh ` blocks, which are not compiled.
4. Link the page from its section's `README.md`.
5. Run `pnpm test`: the drift and link tests run with the other tests.

A block that must show a type error is still a compiled file: write it as a complete example with
`// @ts-expect-error` on the failing line, so the error itself is checked.
