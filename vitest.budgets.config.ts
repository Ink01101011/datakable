import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

// §9.3 budgets against the BUILT packages (T37): `pnpm check:budgets`, after `pnpm build`. Not part
// of `pnpm test` (which runs against source with no build).
//
// - production mode (`NODE_ENV=production`): the code a user ships, dev checks off;
// - one fork, files one after another, each file in a fresh process (`isolate`): the timing
//   budgets never share a heap or JIT state with the memory budgets (#130);
// - `--expose-gc`: memory is measured after full collections;
// - `--no-flush-bytecode` (R3 M1, owner decision 2026-11-24): V8 drops the bytecode of a function
//   that has not run for 6 collections (`--bytecode-old-age`) and compiles it again on its next
//   call; a memory reading forces at least 4. Whether the library's bytecode was in a scenario's
//   baseline, in its reading or in both then depended on what had run before: the third review
//   read "one searched column of 100 words per cell" at 1.15-2.45 MB in file order from run to
//   run and 2.56 MB alone. With the flag the code stays, in the baseline and in the reading
//   alike. Measured with it and five warm-up runs (budgets/measure.ts): every memory scenario
//   alone and in file order within 0.09 MB (3 runs each), that scenario 2.45 and 2.43-2.44 MB.
const dist = (path: string) => fileURLToPath(new URL(`./packages/${path}`, import.meta.url))

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@datakable\/core$/, replacement: dist('core/dist/index.js') },
      { find: /^@datakable\/react$/, replacement: dist('react/dist/index.js') },
      { find: /^datakable$/, replacement: dist('datakable/dist/index.js') },
    ],
  },
  test: {
    name: 'budgets',
    include: ['budgets/**/*.budget.test.ts'],
    environment: 'node',
    env: { NODE_ENV: 'production' },
    pool: 'forks',
    execArgv: ['--expose-gc', '--no-flush-bytecode'],
    fileParallelism: false,
    isolate: true,
    testTimeout: 60_000,
    // The measurements are the point: print them for passing tests too.
    silent: false,
  },
})
