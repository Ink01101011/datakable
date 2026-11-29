# DataKable

[![npm version](https://img.shields.io/npm/v/datakable?color=cb3837&logo=npm)](https://www.npmjs.com/package/datakable)
[![npm downloads](https://img.shields.io/npm/dm/datakable?color=cb3837)](https://www.npmjs.com/package/datakable)
[![types: TypeScript](https://img.shields.io/npm/types/datakable?logo=typescript&logoColor=white)](https://www.npmjs.com/package/datakable)
[![license: MIT](https://img.shields.io/npm/l/datakable)](https://github.com/Ink01101011/datakable/blob/main/LICENSE)
[![GitHub stars](https://img.shields.io/github/stars/Ink01101011/datakable?style=social)](https://github.com/Ink01101011/datakable)

Type-safe generic data table for React: zero-config by default, headless when you need it.

- **One line to a working table.** `useDataTable({ data })` sorts, filters, searches and paginates,
  with columns derived from the data.
- **Type safety is the product.** Column keys are dot-paths of your row type; a typo, a `range`
  filter on a string column or an object column without a renderer is a compile error.
- **Never silent.** Every problem becomes a diagnostic with a stable `DK_*` code, the exact
  location (column, option or row), what the table did instead, and a concrete fix. The table keeps
  working on the last good snapshot. `explain()` / `explainRow(key)` answer "where did my rows go?".
- **Pay for what you use.** One entry per feature, an index-based pipeline, and development-only
  checks and message text stripped from production builds.

> The public API has been stable since 1.0 and follows semantic versioning. New in 2.3: faster
> search keystrokes and less memory for string sorts and `contains` filters, with no API change
> ([what's new in 2.3](docs/whats-new-in-2.3.md)). Guides, examples and troubleshooting live in
> the [documentation](docs/README.md); the design is in the
> [design spec](docs/superpowers/specs/2026-10-12-core-api-design.md).

## What you can rely on

Each point is checked by a test, a budget or a script in this repository.

- **At most 5 MB of table state at 100,000 rows.** CI fails when a memory scenario (filters,
  sorts, searches, zero-config tables) keeps more than 5 MB beyond the data:
  [`budgets/memory.budget.test.ts`](budgets/memory.budget.test.ts), 26 scenarios, the largest
  reading 4.73 MB. The scenarios, their readings and the combinations not held yet (#135) are
  listed in [Performance](docs/how-to-use/performance.md#budgets).
- **No task over 50 ms.** Building the search index and sorting strings at 100k rows run in
  slices: the release gate (`pnpm check:budgets`) fails a longest task over 50 ms, and a type,
  sort or page response at 10k rows of 100 ms or more, under a 4x CPU throttle
  ([`budgets/interaction.budget.test.ts`](budgets/interaction.budget.test.ts); shared CI runners
  print these timings instead of failing on them). In 16 runs of the 2.3.0 release gate on
  Node 22 the longest task read at most 48.9 ms (median of 5 processes): 32.0 to 34.0 ms sorting
  100k rows by name, 42.7 to 48.9 ms for the first query over 100k cells of 300 words.
- **A bundle size that cannot creep.** Each entry point has a gzip size limit that CI enforces
  ([`scripts/size-limits.mjs`](scripts/size-limits.mjs)); raising one needs a stated reason. In
  2.3.0, without React and the dependencies: 14.81 KB for `createTable` from `@datakable/core`,
  36.29 KB for `<DataTable />` with every feature
  ([all entries](docs/how-to-use/performance.md#budgets)).
- **Exact results.** What the table caches between keystrokes and data versions (search scores
  and words, collation ranks, `contains` folds) is tested against a table computed from scratch,
  over randomised sequences of edits. The search engine upgrade is tested against results
  recorded with the previous version
  ([`ex-search-2.2.test.ts`](packages/core/src/features/search/ex-search-2.2.test.ts)).
- **Typed, documented diagnostics.** Every `DK_*` code has a section in the
  [diagnostics reference](docs/how-to-fix/errors.md) with a real example, and a test fails when
  one is missing. Type errors are checked by type tests (`*.test-d.ts`).
- **Headless, React or server.** `datakable` loads and runs without React and under React Server
  Components (`pnpm check:pkg`), and CI loads the packed packages on Node 18.18, the lowest
  supported version.
- **Docs that compile.** Every TypeScript example in these docs and READMEs is compiled, and a
  test fails when a page and its example file differ.

## Quick start

```bash
npm install datakable react
```

Requires React `>=18`; the types need TypeScript `>=5.4`; in Node.js (SSR, tests), Node `>=18.18`.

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

**Bundler requirement:** DataKable reads `process.env.NODE_ENV` to strip development-only code. Vite,
webpack, Next.js, Rollup (with `@rollup/plugin-replace`) and esbuild (`--define`) all replace it.
Without a replacement, unbundled browser code throws `ReferenceError: process is not defined`, as
React and Redux do.

**Next.js app router:** only the modules of `<DataTable />` and `useDataTable` are marked
`"use client"`, so `createTable` also works on the server and a server component can render
`<DataTable />` with plain data props. Call `useDataTable`, or pass functions (cells, features, a
fetcher), from a client component (a `'use client'` file).

## Packages

| Package | Path | Purpose |
| --- | --- | --- |
| [`datakable`](packages/datakable/README.md) | `packages/datakable` | Main entry: `createTable` with the default preset (no React); `datakable/react` for `useDataTable` / `<DataTable />`; `datakable/core`, `datakable/messages` |
| [`@datakable/react`](packages/react/README.md) | `packages/react` | `useDataTable` hook (`"use client"` modules), no features by default |
| [`@datakable/core`](packages/core/README.md) | `packages/core` | Headless, framework-agnostic table: store, features, diagnostics. No React |
| `@datakable/docs` | `apps/docs` | Vite playground (private) |

`core`, `react` and `datakable` are released together with one version (Changesets fixed group).

## Development

Requires Node `>=22.12` and pnpm 10 (`corepack enable`).

```bash
pnpm install
pnpm docs          # playground, resolves packages from source (HMR)
pnpm dev           # tsup --watch for all packages
pnpm test          # vitest: unit + type tests (*.test-d.ts), runs on source
pnpm build         # tsup → dual ESM/CJS + .d.ts/.d.cts
pnpm typecheck     # per-package tsc (needs `pnpm build` first — packages resolve each other via dist)
pnpm lint          # biome
pnpm check:pkg     # publint --strict + are-the-types-wrong + catalog + consumer type check
```

Developing and testing the repo needs Node 22 (`.nvmrc`; vitest needs >= 22.12), while the
published packages support `engines.node` >= 18.18. The gate runs locally, not on GitHub:
`pnpm ci:local` runs every check CI ran (install, lint, build, typecheck, test, check:pkg,
check:catalog, check:budgets, audit) and then checks that floor by loading the packed tarballs on
Node 18. It refuses a Node other than the one in `.nvmrc`: budgets differ between V8 versions. The
CI workflow is kept, started by hand only (Actions → CI → Run workflow).

## Conventions

- **Build**: tsup, `format: ['esm','cjs']`, `exports` map with per-condition `types`, `sideEffects: false` (except `messages`).
- **TypeScript**: pinned to `~6.0`. TS 7 (native port) has no JS compiler API yet, which tsup's dts build needs.
- **Type tests**: put them in `*.test-d.ts` and use `expectTypeOf`. They are first-class, because type-safety is the product.
- **README examples**: every `ts` / `tsx` block in a README is a file in
  `packages/datakable/src/readme-examples/`, compiled by `pnpm typecheck`; `readme-examples.test.ts`
  fails when a README block and the files differ.
- **Versioning**: Changesets with a **fixed** group, so core/react/datakable always share one version.

## Releasing

1. `pnpm changeset` → describe the change → commit.
2. On `main`, the Release workflow opens a "Version Packages" PR; merging it publishes to npm.
3. Publishing uses **npm Trusted Publishing (OIDC)** with provenance, so no `NPM_TOKEN` secret is needed.
   Configure it per package on npmjs.com → Settings → Trusted Publisher (GitHub Actions, workflow `release.yml`).
   Each package must exist on npm first, so do the first publish of `@datakable/core` / `@datakable/react` manually with `--access public`.

## License

MIT © Supakit Kitjanabumrungsak
