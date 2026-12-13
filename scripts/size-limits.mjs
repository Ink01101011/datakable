// Bundle-size entries (spec §9.3), measured by `scripts/size.mjs` with the ONE standard method
// (R10): esbuild 0.27.7 `--bundle --minify --format=esm`, `process.env.NODE_ENV = "production"`,
// externals `ex-search`, `exsorted*`, `kk-debounce*`, `react`, `react-dom`; the entry is a one-line
// re-export of the named symbols from the BUILT dist entry a consumer imports (`dist/index.js`, or
// `dist/react.js` for `datakable/react`, #63); each inlined package.json `version` is replaced by
// a fixed placeholder (`VERSION_PLACEHOLDER`, #78), so a release bump never changes a size;
// size = gzip -9 of the output. 1 KB = 1024 B.
//
// Each entry carries two numbers:
// - `budget`: the §9.3 spec budget of that entry. An entry over it is printed as UNMET and raised
//   with the user — it is never raised here silently (§9.3 has per-entry budgets since 2026-10-13,
//   user decision after the F2–F4 measured reductions; spec §14).
// - `limit`: the RATCHET that CI enforces = the size measured when it was set plus at least 64 B
//   of headroom, rounded up to the next 0.25 KB: `ceil((measured + 64) / 256) * 256` (#78; until
//   2.0.2 it was the measured size rounded up to 0.5 KB, which could leave 0 B). Any growth past it
//   fails `pnpm check:size`. Lower it when the bundle shrinks; raising it needs a reason in the
//   commit message.
//
// Ratchets set at develop ca610e9 + T37 (Node 25.2.1, esbuild 0.27.7). gzip is Node's zlib at level
// 9 (as size-limit's file plugin): deterministic across OSes, unlike the `gzip` CLI (macOS `gzip -9`
// reads ~70 B smaller, which is where the R10 numbers came from).

const KB = 1024

// Every measured bundle is also RUN (`smoke`, #5): a size read off a bundle that throws is not a
// size. `smoke` is the body of an async function over the entry's imports (and `React`, `server` =
// react-dom/server); what it returns must equal `expect`. The rows are given unsorted (b, a).
const rows = `[{ id: 2, n: 'b' }, { id: 1, n: 'a' }]`
const sorted = `t.toggleSort('n'); return t.getRowModel().rows.map((r) => r.original.id).join(',')`
const coreFeatures = (extra = '') =>
  `const t = createTable({ data: ${rows}, rowKey: 'id', features: [columnFilters(), sorting(), pagination()${extra}] }); ${sorted}`
const initialSort = `initialState: { sorting: { by: [{ id: 'n', desc: false }] } }`

/**
 * §9.3 per-entry budgets (gzip; changed 2026-10-13, user decision after the F2–F4 measured
 * reductions; were core without search ≤ 15 KB for every core entry and preset + react ≤ 20 KB).
 * The entries with features changed again after #5 (user decision 2026-10-13): their earlier
 * budgets were measured on bundles that threw; they are now the measured working sizes.
 */
const budget = (kb, what) => ({ budget: kb * KB, spec: `§9.3 ${what} ≤ ${kb} KB` })

/** @type {{ name: string, pkg: 'core' | 'react' | 'datakable', entry?: 'react', import: string[], budget?: number, spec: string, limit: number, smoke: string, expect: string }[]} */
export default [
  {
    name: '@datakable/core: createTable',
    pkg: 'core',
    import: ['createTable'],
    ...budget(15, '@datakable/core createTable'),
    smoke: `const t = createTable({ data: ${rows}, rowKey: 'id' }); return t.getRowModel().rows.map((r) => r.original.id).join(',')`,
    expect: '2,1',
    // F3: 23 → 14.5 KB (14,553 B): schema / fetcher opt-in, dev-only option validation, version
    // and data checks, the feature runtime brought by defineFeature (§9.3, 2026-10-13).
    // RA (F1+F2+F3 merged): 14,759 B, F2's lazy `RowModel.rows`; stays 14.5 KB.
    // RB: 14.5 → 15 KB (14,981 B; F4 14,765 B): the production DK_INVALID_OPTION guard for an
    // unwrapped schema / fetcher (never silent, §8.6; user decision 2026-10-13): +216 B.
    // #78 (2.0.3): 15 → 14.75 KB, re-measured with the version pinned: 14,841 B (+263 B headroom).
    // 2.0.3 bug fixes (#86-#104; trimmed first, then raised as the owner allows for fixes): 15,094 B -> 15.00 KB (+266 B headroom).
    // 2.3.0 R5 (the runner hands a feature the table's background work, `ctx[IDLE]`): 15,127 -> 15,166 B (+39 B), within the ratchet (194 B left).
    // 2.3.0 R6 S1 + S5: 15,166 B, unchanged (neither the filter nor the slicer's background work is in this entry).
    // 2.4.0 #135 M135 (a filter's output an array of its own size, the index of every row held weakly; 681145e): 15,166 -> 15,218 B (+52 B), within the ratchet. #139 S139 (a pass of integer keys per string sort column; 16c4dc8): 15,218 -> 15,218 B (unchanged), within the ratchet. FIX1 (R1 F2: the five-character lookup made only for long texts): 15,218 -> 15,218 B (unchanged); 142 B left.
    limit: 15 * KB,
  },
  {
    name: '@datakable/core: createTable + columnFilters + sorting + pagination',
    pkg: 'core',
    import: ['createTable', 'columnFilters', 'sorting', 'pagination'],
    smoke: coreFeatures(),
    expect: '1,2',
    ...budget(24, '@datakable/core createTable + columnFilters + sorting + pagination'),
    // F3: 30 → 22 KB (22,198 B). RA merged: 22,394 B; stays 22 KB.
    // F4: 22 → 21.5 KB (21,662 B): option schemas and DK_DEP_INCOMPATIBLE in development only.
    // RB: 21,790 B with the production unwrapped-option guard; stays 21.5 KB.
    // #5 (user decision 2026-10-13): 21.5 → 24 KB (24,405 B). The earlier sizes were measured on a
    // bundle that threw (esbuild --minify dropped the feature runtime); this one runs (`smoke`).
    // #78 (2.0.3): 24 → 23.75 KB, re-measured with the version pinned: 24,248 B (+72 B headroom).
    // 2.0.3 bug fixes (#86-#104; trimmed first, then raised as the owner allows for fixes): 24,569 B -> 24.25 KB (+263 B headroom).
    // 2.1.0 perf work (#95 incremental ranks, #97, #98 cache release, #99 memo rows; user decision 2026-11-05): 25,054 B -> 24.75 KB.
    // 2.3.0 (#136 / #135 finished sliced jobs): 25,235 B, within the ratchet.
    // 2.3.0 #135 memory reductions (collation ranks at the narrowest width, ranks from 1, no distinct-string array in the rank state, one folded string per distinct `contains` cell text; owner rule, trimmed +220 -> +122 B first): 25,235 -> 25,357 B (+122 B) -> 25 KB.
    // 2.3.0 R2 N3-N5 (a sort reads collation ranks as one Float64Array copy; `contains` shares folded strings past 1,024 texts, repeats read from 1,024 sampled rows; a cleared `contains` filter drops its folded cells; owner rule, trimmed first: keptBytes in one try, a shorter repeat sample, no try/finally): 25,357 -> 25,536 B (+179 B), within the 25 KB above (24.75 KB, the limit before 2.3.0, could not be restored).
    // 2.3.0 R3 (speed back without the memory: a single-column sort reads collation ranks where they are, +108 B, 73 B of them for counting them itself; a `contains` filter over a repeating column keeps an id per row into its distinct folded texts and matches each text once per keystroke, a filter that is off holds its folded cells weakly, two small loops that V8 compiles within a keystroke, +274 B, 22 B of them for the fold that skips `normalize` where it cannot change the text; owner rule for a measured speed and memory win, trimmed first: the counting inside sortIntKeys instead of a sort function of its own, no conversion between the two shapes, the cells held by the feature's last run instead of a list of columns): 25,536 -> 25,918 B (+382 B) -> 25.5 KB.
    // 2.3.0 R4 P2 (first keystroke back on mostly distinct columns: a `contains` filter estimates the column's distinct texts from its 1,024 sampled cells and gives ids only when they are at most 45 % of the rows, +86 B; the rows of the most frequent text share one folded string in a column that keeps a string per row, +47 B; owner rule for a measured speed win, trimmed first: no Set of drawn rows, no change of shape in the middle of a run, the shared string set before the loop instead of a test inside it, +250 -> +133 B): 25,918 -> 26,051 B (+133 B), within the 25.5 KB above (61 B left).
    // 2.3.0 R5 (first keystroke back on columns of 5,000 to 45,000 texts and on mostly distinct columns with frequent values: a `contains` filter gives ids at once only to a column of few texts (64 among 1,024 sampled cells); any other column answers from a string per row and gets its ids afterwards, as background work of the table (`Slicer.idle`), which is the run of a column with ids over 8,192 rows at a time, up to three quarters of the rows distinct; the estimate of the distinct texts stays as a pre-check that starts no work on a column read as mostly distinct, +68 B; the work runs for every table but one deferred on the server, on timers that keep no Node process alive, +25 B; owner rule for a measured speed win with the memory kept, trimmed first: one driver for sliced and background tasks, the ids in the making kept as cells in their shape with ids, no loop of its own for the conversion, +317 -> +302 B before the pre-check; +29 B for sharing a frequent text's fold only from an eighth of the sampled cells; +26 B for work that keeps nothing once stopped, its timer cleared): 26,051 -> 26,501 B (+450 B), 133 B over 25.75 KB -> 26 KB, the smallest step that fits (123 B left).
    // 2.3.0 R6 S1 + S5 (before a run over a column that the sampled cells show as one of few texts, the filter looks at the first 2,048 rows of the run: more than 512 distinct texts among those without an id, and the column gives its ids up, answers from a string per row and gets its ids from the background work, offered by that run; first keystroke over 100k rows whose sampled cells hold one text and whose other cells are distinct: 19.1 -> 7.8 ms, 9.4 in 2.2.0; the loop of the ids is untouched and called once per run, +161 B; background work that throws is not started again for its key and keeps nothing, the column drops the ids it was making, +19 B, its development report being DK_INTERNAL: no new code, no text in production; owner decision 2026-11-25: both fixed before 2.3.0 ships, the smallest ratchet step accepted; trimmed first: no count and no test in the loop of the ids, no second loop for a run that gives up, no copy of rows, the report without a code of its own): 26,501 -> 26,681 B (+180 B), 57 B over 26 KB -> 26.25 KB, the smallest step that fits (199 B left).
    // 2.3.0 R7 T1 (the look reads 32 blocks of 64 rows spread over the run instead of its first 2,048 rows, so rare texts that sit together keep their ids; trimmed first: no Math.floor, the block start computed once per block, +39 -> +33 B): 26,681 -> 26,714 B (+33 B), within the 26.25 KB above; DataTable 37,085 -> 37,115 B, within its 36.25 KB (5 B left).
    // 2.3.0 R8 U2 (the filter's background work a plain property, asked after the run, instead of an accessor): 26,714 -> 26,712 B (-2 B); DataTable 37,115 -> 37,113 B (7 B left).
    // 2.4.0 #142 (ids made at once over a column whose sampled texts are long look a row's text up by its length and five of its characters in 1,024 slots, confirmed by `===`, before the Map: first `contains` keystroke over 100k rows of 50 texts of 218 characters, a string per row, faster than 2.2.0 again; owner decision 2026-12-13, the five ratchets raised; trimmed first: the lookup's result as `===` && id, -1 B; three characters read instead of five, -17 B, not taken: fewer slots for short texts): 26,763 -> 26,922 B (+159 B), 42 B over 26.25 KB -> 26.5 KB, the smallest step that fits (214 B left).
    // 2.4.0 #135 M135 (a filter's output an array of its own size, the index of every row held weakly; 681145e): 26,922 -> 26,965 B (+43 B), within the ratchet. #139 S139 (a pass of integer keys per string sort column; 16c4dc8): 26,965 -> 27,017 B (+52 B), within the ratchet. FIX1 (R1 F2: the five-character lookup made only for long texts): 27,017 -> 27,016 B (-1 B); 120 B left.
    limit: 26.5 * KB,
  },
  {
    name: '@datakable/core: createTable + columnFilters + sorting + pagination + search',
    pkg: 'core',
    import: ['createTable', 'columnFilters', 'sorting', 'pagination', 'search'],
    smoke: coreFeatures(', search()'),
    expect: '1,2',
    // §9.3 budgets core *without* search only: recorded and ratcheted, no spec budget.
    spec: 'none (§9.3 budgets core without search)',
    // F3: 34.5 → 27 KB (27,205 B). RA merged: 27,465 B; stays 27 KB.
    // F4: 27 → 23.5 KB (23,990 B): searchFn opt-in (withSearchFn), dev-only option schemas.
    // RB: 23.5 → 24 KB (24,152 B): the production guard for an unwrapped schema / fetcher /
    // searchFn (never silent, §8.6; user decision 2026-10-13): +162 B.
    // #5 (user decision 2026-10-13): 24 → 26.5 KB (26,785 B). The earlier sizes were measured on a
    // bundle that threw (esbuild --minify dropped the feature runtime); this one runs (`smoke`).
    // Diagnostics privacy fix (user decision 2026-11-04): 26.5 → 26.75 KB (27,184 B):
    // getDiagnostics() returns copies without context.cause (+46 B); 2.0.1 was already +1 B over.
    // #78 (2.0.3): stays 26.75 KB, re-measured with the version pinned: 27,184 B (+208 B headroom).
    // 2.0.3 bug fixes (#86-#104; trimmed first, then raised as the owner allows for fixes): 27,504 B -> 27.00 KB (+144 B headroom).
    // 2.1.0 perf work (#95 incremental ranks, #97, #98 cache release, #99 memo rows; user decision 2026-11-05): 27,881 B -> 27.5 KB.
    // 2.1.1 #95 incremental search re-match (owner rule: a fix may raise a ratchet it cannot trim; 2026-11-09): 28,001 -> 28,406 B (+405 B) -> 27.75 KB.
    // 2.1.1 #96 narrowing a longer query to the previous hits (canNarrow) + one read per row with ex-search 1.2.1 (owner rule; trimmed +99 -> +75 B first): 28,414 -> 28,489 B (+75 B) -> 28 KB.
    // 2.2.0 #96 (a) ex-search 2.1.1's word index kept per block of rows across keystrokes, items as a plain array-like (owner rule; trimmed +328 -> +176 B first): 28,518 -> 28,694 B (+176 B) -> 28.25 KB. Round 2 (one whole-value engine, quarter-slice runs; trimmed +77 -> +19 B): 28,713 B.
    // 2.2.0 release-gate fixes (R F1 word index kept up to a cap per data array + rows per slice by characters for long text; R F2 non-finite weight / threshold scored as 2.1.1; owner rule; trimmed first, core + search +617 -> +536 B): 28,742 -> 29,281 B (+539 B) -> 28.75 KB. Second review (R2 N1 search state within a 2 MiB allowance per data array, scores as 2-byte codes; N4 hits ranked in time slices; the index counted from whitespace, -201 B): 29,320 B.
    // 2.3.0 #136 ex-search 2.2.0 (its dictionaries of repeating keys counted in the word-index allowance; whole-value matching with an engine per call over that call's rows; owner rule; first version +111 B, trimmed to +73 B, then +50 B for the per-call engine, which took 4 ms off a narrowed keystroke): 29,357 -> 29,480 B (+123 B) -> 29 KB.
    // 2.3.0 #135 finished sliced jobs: 29,500 B. #135 memory reductions (as core without search) + R F2 (an unknown `_dicts` shape counted as Infinity): 29,500 -> 29,669 B (+169 B), within the ratchet.
    // 2.3.0 R2 N3-N5 (a sort reads collation ranks as one Float64Array copy; `contains` shares folded strings past 1,024 texts, repeats read from 1,024 sampled rows; a cleared `contains` filter drops its folded cells; owner rule, trimmed first: keptBytes in one try, a shorter repeat sample, no try/finally): 29,669 -> 29,829 B (+160 B) -> 29.25 KB.
    // 2.3.0 R3 (as core without search: ranks counted where they are, `contains` ids and weakly held folded cells; owner rule, trimmed first): 29,829 -> 30,240 B (+411 B) -> 29.75 KB.
    // 2.3.0 R4 P2 (as core without search; trimmed first): 30,240 -> 30,376 B (+136 B), within the 29.75 KB above (88 B left).
    // 2.3.0 R5 (as core without search; trimmed first): 30,376 -> 30,837 B (+461 B), 117 B over 30 KB -> 30.25 KB, the smallest step that fits (139 B left).
    // 2.3.0 R6 S1 + S5 (as core without search; trimmed first): 30,837 -> 31,030 B (+193 B), 54 B over 30.25 KB -> 30.5 KB, the smallest step that fits (202 B left).
    // 2.4.0 #142 (as core without search; owner decision 2026-12-13): 31,177 -> 31,316 B (+139 B), 84 B over 30.5 KB -> 30.75 KB, the smallest step that fits (172 B left).
    // 2.4.0 #135 M135 (a filter's output an array of its own size, the index of every row held weakly; 681145e): 31,316 -> 31,389 B (+73 B), within the ratchet. #139 S139 (a pass of integer keys per string sort column; 16c4dc8): 31,389 -> 31,440 B (+51 B), within the ratchet. FIX1 (R1 F2: the five-character lookup made only for long texts): 31,440 -> 31,440 B (unchanged); 48 B left.
    limit: 30.75 * KB,
  },
  {
    name: 'datakable: createTable (default preset)',
    pkg: 'datakable',
    import: ['createTable'],
    ...budget(27, 'datakable createTable'),
    smoke: `const t = createTable({ data: ${rows}, rowKey: 'id' }); ${sorted}`,
    expect: '1,2',
    // F3: 34.5 → 27.5 KB (27,697 B). RA merged: 27,966 B; stays 27.5 KB.
    // F4: 27.5 → 24 KB (24,419 B): searchFn opt-in (withSearchFn), dev-only option schemas,
    // version registry and DK_DEP_INCOMPATIBLE in development only.
    // RB: 24 → 24.5 KB (24,599 B): the production guard for an unwrapped schema / fetcher /
    // searchFn (never silent, §8.6; user decision 2026-10-13): +180 B.
    // #5 (user decision 2026-10-13): 24.5 → 27 KB (27,227 B). The earlier sizes were measured on a
    // bundle that threw (esbuild --minify dropped the feature runtime); this one runs (`smoke`).
    // #78 (2.0.3): stays 27 KB, re-measured with the version pinned: 27,476 B (+172 B headroom).
    // 2.0.3 bug fixes (#86-#104; trimmed first, then raised as the owner allows for fixes): 27,819 B -> 27.25 KB (+85 B headroom).
    // 2.1.0 perf work (#95 incremental ranks, #97, #98 cache release, #99 memo rows; user decision 2026-11-05): 28,177 B -> 27.75 KB.
    // 2.1.1 #95 incremental search re-match (owner rule: a fix may raise a ratchet it cannot trim; 2026-11-09): 28,286 -> 28,671 B (+385 B) -> 28 KB.
    // 2.1.1 #96 no word split with fuzzyMaxDistance 0 (owner rule; three spellings tried, all +7 B): 28,671 -> 28,678 B (+7 B) -> 28.25 KB.
    // 2.1.1 #96 narrowing (canNarrow), within the ratchet: 28,678 -> 28,757 B (+79 B).
    // 2.2.0 #96 (a) ex-search 2.1.1's word index kept per block of rows across keystrokes, items as a plain array-like (owner rule; trimmed +355 -> +169 B first): 28,785 -> 28,954 B (+169 B) -> 28.5 KB. Round 2: 28,980 B.
    // 2.2.0 release-gate fixes (R F1 word index kept up to a cap per data array + rows per slice by characters for long text; R F2 non-finite weight / threshold scored as 2.1.1; owner rule; trimmed first, core + search +617 -> +536 B): 29,027 -> 29,635 B (+608 B) -> 29 KB. Second review (as core + search): 29,657 B.
    // 2.3.0 #136 ex-search 2.2.0 (as core + search; owner rule, trimmed first, as core + search): 29,687 -> 29,795 B (+108 B) -> 29.25 KB.
    // 2.3.0 #135 finished sliced jobs: 29,815 B. #135 memory reductions + R F2 (as core + search; owner rule, trimmed first): 29,815 -> 29,976 B (+161 B) -> 29.5 KB.
    // 2.3.0 R2 N3-N5 (as core + search): 29,976 -> 30,150 B (+174 B), within the 29.5 KB above (29.25 KB, the limit before 2.3.0, could not be restored).
    // 2.3.0 R3 (as core without search; owner rule, trimmed first): 30,150 -> 30,540 B (+390 B) -> 30 KB.
    // 2.3.0 R4 P2 (as core without search; trimmed first): 30,540 -> 30,687 B (+147 B), within the 30 KB above (33 B left).
    // 2.3.0 R5 (as core without search; trimmed first): 30,687 -> 31,135 B (+448 B), 159 B over 30.25 KB -> 30.5 KB, the smallest step that fits (97 B left).
    // 2.3.0 R6 S1 + S5 (as core without search; trimmed first): 31,135 -> 31,333 B (+198 B), 101 B over 30.5 KB -> 30.75 KB, the smallest step that fits (155 B left).
    // 2.4.0 #142 (as core without search; owner decision 2026-12-13): 31,479 -> 31,618 B (+139 B), 130 B over 30.75 KB -> 31 KB, the smallest step that fits (126 B left).
    // 2.4.0 #135 M135 (a filter's output an array of its own size, the index of every row held weakly; 681145e): 31,618 -> 31,677 B (+59 B), within the ratchet. #139 S139 (a pass of integer keys per string sort column; 16c4dc8): 31,677 -> 31,737 B (+60 B), within the ratchet. FIX1 (R1 F2: the five-character lookup made only for long texts): 31,737 -> 31,730 B (-7 B); 14 B left.
    limit: 31 * KB,
  },
  {
    name: 'datakable/react: useDataTable (default preset + react hook)',
    pkg: 'datakable',
    // 2.0 (#63): the hook moved from the `datakable` root to `datakable/react`.
    entry: 'react',
    import: ['useDataTable'],
    ...budget(28.5, 'datakable useDataTable'),
    smoke: `const C = () => useDataTable({ data: ${rows}, rowKey: 'id', ${initialSort} }).rowModel.rows.map((r) => r.original.id).join(','); return server.renderToString(React.createElement(C))`,
    expect: '1,2',
    // F3: 36.5 → 29 KB (29,436 B). RA merged: 29 → 29.5 KB (29,708 B): F2's lazy `RowModel.rows`
    // + search without a kept projection (§9.3 memory, every 100k-row scenario ≤ 5 MB): +272 B.
    // F4: 29.5 → 26 KB (26,141 B): as createTable, and createDeferred no longer imports the
    // request machinery.
    // RB: 26,317 B with the production unwrapped-option guard (+176 B); stays 26 KB.
    // #5 (user decision 2026-10-13): 26 → 28.5 KB (28,938 B). The earlier sizes were measured on a
    // bundle that threw (esbuild --minify dropped the feature runtime); this one runs (`smoke`).
    // Diagnostics privacy fix (user decision 2026-11-04): 28.5 → 28.75 KB (29,208 B, +50 B):
    // getDiagnostics() returns copies without context.cause. The §9.3 spec (28.5 KB) is unmet
    // by 24 B; the user accepted that gap. The smallest correct variant measured was 29,193 B.
    // #78 (2.0.3): stays 28.75 KB, re-measured with the version pinned: 29,207 B (+233 B headroom).
    // 2.0.3 bug fixes (#86-#104; trimmed first, then raised as the owner allows for fixes): 29,544 B -> 29.00 KB (+152 B headroom).
    // 2.1.0 perf work (#95 incremental ranks, #97, #98 cache release, #99 memo rows; user decision 2026-11-05): 29,913 B -> 29.5 KB.
    // 2.1.1 #95 incremental search re-match (owner rule: a fix may raise a ratchet it cannot trim; 2026-11-09): 30,034 -> 30,422 B (+388 B) -> 29.75 KB.
    // 2.1.1 #96 narrowing a longer query to the previous hits (canNarrow) + one read per row with ex-search 1.2.1 (owner rule; trimmed +93 -> +76 B first): 30,428 -> 30,504 B (+76 B) -> 30 KB.
    // 2.2.0 #96 (a) ex-search 2.1.1's word index kept per block of rows across keystrokes, within the ratchet: 30,529 -> 30,705 B (+176 B). Round 2 (trimmed +112 -> +12 B): 30,717 B, within the ratchet.
    // 2.2.0 #123 search option fuzzyMaxRows (new API: the effective distance per data version, and the kept scores keyed by it; owner rule, trimmed +53 -> +43 B first): 30,717 -> 30,760 B (+43 B) -> 30.25 KB.
    // 2.2.0 release-gate fixes (R F1 word index kept up to a cap per data array + rows per slice by characters for long text; R F2 non-finite weight / threshold scored as 2.1.1; owner rule; trimmed first, core + search +617 -> +536 B): 30,760 -> 31,359 B (+599 B) -> 30.75 KB. Second review (as core + search): 31,389 B.
    // 2.3.0 #136 ex-search 2.2.0 (as core + search; owner rule, trimmed first, as core + search): 31,420 -> 31,524 B (+104 B) -> 31 KB.
    // 2.3.0 #135 finished sliced jobs: 31,543 B. #135 memory reductions + R F2 (as core + search): 31,543 -> 31,711 B (+168 B), within the ratchet.
    // 2.3.0 R2 N3-N5 (as core + search): 31,711 -> 31,879 B (+168 B) -> 31.25 KB.
    // 2.3.0 R3 (as core without search; owner rule, trimmed first): 31,879 -> 32,289 B (+410 B) -> 31.75 KB.
    // 2.3.0 R4 P2 (as core without search; trimmed first): 32,289 -> 32,419 B (+130 B), within the 31.75 KB above (93 B left).
    // 2.3.0 R5 (as core without search; trimmed first): 32,419 -> 32,866 B (+447 B), 98 B over 32 KB -> 32.25 KB, the smallest step that fits (158 B left).
    // 2.3.0 R6 S1 + S5 (as core without search; trimmed first): 32,866 -> 33,070 B (+204 B), 46 B over 32.25 KB -> 32.5 KB, the smallest step that fits (210 B left).
    // 2.4.0 #142 (as core without search; owner decision 2026-12-13): 33,210 -> 33,354 B (+144 B), 74 B over 32.5 KB -> 32.75 KB, the smallest step that fits (182 B left).
    // 2.4.0 #135 M135 (a filter's output an array of its own size, the index of every row held weakly; 681145e): 33,354 -> 33,397 B (+43 B), within the ratchet. #139 S139 (a pass of integer keys per string sort column; 16c4dc8): 33,397 -> 33,456 B (+59 B), within the ratchet. FIX1 (R1 F2: the five-character lookup made only for long texts): 33,456 -> 33,460 B (+4 B); 76 B left.
    limit: 32.75 * KB,
  },
  {
    name: 'datakable/react: DataTable (default preset + <DataTable />)',
    pkg: 'datakable',
    // 2.0 (#63): the component moved from the `datakable` root to `datakable/react`.
    entry: 'react',
    import: ['DataTable'],
    ...budget(32.5, 'datakable DataTable'),
    smoke: `const html = server.renderToString(React.createElement(DataTable, { data: ${rows}, rowKey: 'id', ${initialSort} })); return html.indexOf('>a<') < html.indexOf('>b<') && html.includes('>b<') ? 'a before b' : html`,
    expect: 'a before b',
    // R11: 39 → 39.5 KB for T34's per-cell error boundaries + the hook's inline-data loop fix.
    // F3: 39.5 → 32 KB (32,675 B). RA merged: 32 → 32.5 KB (32,925 B): F2's lazy `RowModel.rows`
    // (§9.3 memory): +250 B.
    // F4: 32.5 → 29 KB (29,393 B): as useDataTable.
    // RB: 29,506 B with the production unwrapped-option guard (+113 B); stays 29 KB.
    // #5 (user decision 2026-10-13): 29 → 31.5 KB (31,916 B). The earlier sizes were measured on a
    // bundle that threw (esbuild --minify dropped the feature runtime); this one runs (`smoke`).
    // Issues #14-#62 (user decision 2026-10-14): 31.5 → 32.5 KB (32,863 B). After the SIZE savings
    // and moving production diagnostic prose to the messages, the remaining growth is the a11y,
    // hydration and render-fault fixes (#16 #18 #23 #26 #54-#60); cutting every a11y fix would
    // still leave it ~180 B over.
    // #78 (2.0.3): 32.5 → 32.25 KB, re-measured with the version pinned: 32,908 B (+116 B headroom).
    // 2.0.3 bug fixes (#86-#104; trimmed first, then raised as the owner allows for fixes): 33,441 B -> 32.75 KB (+95 B headroom).
    // 2.1.0 perf work (#95 incremental ranks, #97, #98 cache release, #99 memo rows; user decision 2026-11-05): 33,916 B -> 33.25 KB.
    // 2.1.1 #95 incremental search re-match (owner rule: a fix may raise a ratchet it cannot trim; 2026-11-09): 34,037 -> 34,425 B (+388 B) -> 33.75 KB.
    // 2.1.1 #96 fuzzy-0 split skip + narrowing (canNarrow), within the ratchet: 34,425 -> 34,508 B (+83 B).
    // 2.2.0 #96 (a) ex-search 2.1.1's word index kept per block of rows across keystrokes, items as a plain array-like (owner rule; trimmed first): 34,541 -> 34,725 B (+184 B) -> 34 KB. Round 2: 34,752 B.
    // 2.2.0 release-gate fixes (R F1 word index kept up to a cap per data array + rows per slice by characters for long text; R F2 non-finite weight / threshold scored as 2.1.1; owner rule; trimmed first, core + search +617 -> +536 B): 34,777 -> 35,365 B (+588 B) -> 34.75 KB (34.5 KB left it 34 B over). Second review (as core + search): 35,394 B.
    // 2.3.0 #136 ex-search 2.2.0 (as core + search), within the ratchet: 35,425 -> 35,541 B (+116 B).
    // 2.3.0 #135 finished sliced jobs: 35,560 B. #135 memory reductions + R F2 (as core + search; owner rule, trimmed first): 35,560 -> 35,717 B (+157 B) -> 35 KB.
    // 2.3.0 R2 N3-N5 (as core + search): 35,717 -> 35,883 B (+166 B) -> 35.25 KB (34.75 KB, the limit before 2.3.0, could not be restored).
    // 2.3.0 R3 (as core without search; owner rule, trimmed first): 35,883 -> 36,276 B (+393 B) -> 35.5 KB.
    // 2.3.0 R4 P2 (as core without search; owner rule for a measured speed win, trimmed first): 36,276 -> 36,429 B (+153 B), 77 B over 35.5 KB -> 35.75 KB, the smallest step (179 B left). Without the shared string it is 36,369 B, 17 B over.
    // 2.3.0 R5 (as core without search; trimmed first): 36,429 -> 36,882 B (+453 B), 18 B over 36 KB -> 36.25 KB, the smallest step that fits (238 B left).
    // 2.3.0 R6 S1 + S5 (as core without search; trimmed first): 36,882 -> 37,085 B (+203 B), within the 36.25 KB above (35 B left).
    // 2.3.0 FIX10 #135 (`contains` ids made at once start at two bytes when the sample estimates more than 255 texts: the next keystroke 0.4 ms instead of 2.1 on Node 22; owner rule for a measured speed win, trimmed first: no trim reaches 36.25 KB, the largest, dropping the width test of the widening, saves 25 B and copies the ids once more mid-run): 37,113 -> 37,163 B (+50 B), 43 B over 36.25 KB -> 36.5 KB, the smallest step that fits (213 B left).
    // 2.4.0 #142 (as core without search; owner decision 2026-12-13): 37,232 -> 37,382 B (+150 B), 6 B over 36.5 KB -> 36.75 KB, the smallest step that fits (250 B left).
    // 2.4.0 #135 M135 (a filter's output an array of its own size, the index of every row held weakly; 681145e): 37,382 -> 37,436 B (+54 B), within the ratchet. #139 S139 (a pass of integer keys per string sort column; 16c4dc8): 37,436 -> 37,487 B (+51 B), within the ratchet. FIX1 (R1 F2: the five-character lookup made only for long texts): 37,487 -> 37,486 B (-1 B); 146 B left.
    limit: 36.75 * KB,
  },
]
