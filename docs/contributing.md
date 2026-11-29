# Contributing

How to work on the DataKable repository: the commands, the conventions every change follows, and
how a release is made. The short version, with the local gate, is in the
[README](../README.md#contributing). For the docs themselves, see
[Contributing to the docs](README.md#contributing-to-the-docs).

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

The whole gate runs locally with `pnpm ci:local`; what it covers is in the
[README](../README.md#contributing).

## Conventions

- **Build**: tsup, `format: ['esm','cjs']`, `exports` map with per-condition `types`, `sideEffects: false` (except `messages`).
- **TypeScript**: pinned to `~6.0`. TS 7 (native port) has no JS compiler API yet, which tsup's dts build needs.
- **Type tests**: put them in `*.test-d.ts` and use `expectTypeOf`. They are first-class, because type-safety is the product.
- **README examples**: every `ts` / `tsx` block in a README is a file in
  `packages/datakable/src/readme-examples/`, compiled by `pnpm typecheck`; `readme-examples.test.ts`
  fails when a README block and the files differ.
- **Versioning**: Changesets with a **fixed** group, so core/react/datakable always share one version.
- **README hero**: `node scripts/readme-hero.mjs` rebuilds the images in `docs/assets/` from
  `docs/eval-data/2.3.0-node22.jsonl` (it needs `rsvg-convert` for the PNGs). Every number in the
  image comes from that file; measure again with `docs/eval-data/sort-name-probe.mjs` before you
  change one.

## Releasing

1. `pnpm changeset` → describe the change → commit.
2. On `main`, the Release workflow opens a "Version Packages" PR; merging it publishes to npm.
3. Publishing uses **npm Trusted Publishing (OIDC)** with provenance, so no `NPM_TOKEN` secret is needed.
   Configure it per package on npmjs.com → Settings → Trusted Publisher (GitHub Actions, workflow `release.yml`).
   Each package must exist on npm first, so do the first publish of `@datakable/core` / `@datakable/react` manually with `--access public`.

## See also

- [Documentation index](README.md)
- [Performance](how-to-use/performance.md) — the budgets the gate checks.
