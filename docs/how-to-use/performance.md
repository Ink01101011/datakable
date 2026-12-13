# Performance

DataKable is built for low-end devices: the CPU time, memory and bundle bytes it uses are your
users' cost. This page lists the budgets DataKable is held to, how the table meets them (so you
know what is cheap and what is not), and what to do in your app to keep it fast: stable
references, pagination or server mode for large data, and imports that bundle only what you use.

## Budgets

These are acceptance targets of the [design spec](../superpowers/specs/2026-10-12-core-api-design.md)
(§9.3), checked by `pnpm check:budgets` against the built packages in production mode. Every
memory and timing figure on this page is measured on Node 22, the Node of CI (`.nvmrc`); other
Node versions ship other V8 versions, which keep strings and compile loops differently, so their
readings differ (on Node 26, for example, a string used as a `Map` key is shared with every equal
string, and data then shrinks while the table is built). CI fails on
the memory and batch budgets and on the size limits below; the two timing budgets fail the release
gate, run on the maintainer's machine, while shared CI runners (several times slower and noisy)
print them without failing.

| Budget | Target |
| --- | --- |
| Pipeline memory at 100k rows, excluding the data itself | ≤ 5 MB in the combinations listed below (paginated, unpaginated, with a client search) |
| Interaction (type, sort, page) on 10k rows, client mode, 4x CPU throttle | < 100 ms |
| Longest task while building the search projection for 100k rows | ≤ 50 ms |
| Interceptor overhead per column batch vs a raw loop | ≤ +10% |

Bundle sizes are held by a limit per entry in
[`scripts/size-limits.mjs`](../../scripts/size-limits.mjs), a ratchet that CI enforces: an entry
that grows past it fails, and raising one needs a stated reason. The spec's targets are printed
next to them by `pnpm size`, not enforced; the entries with features are above them. Sizes of
2.4.0 (gzip, `pnpm check:size`):

| Entry | Size | Limit (CI) | Spec target |
| --- | --- | --- | --- |
| `@datakable/core` `createTable` | 14.86 KB | 15 KB | ≤ 15 KB |
| `@datakable/core` `createTable` + `columnFilters` + `sorting` + `pagination` | 26.38 KB | 26.5 KB | ≤ 24 KB |
| `@datakable/core` the same + `search` | 30.70 KB | 30.75 KB | none |
| `datakable` `createTable`, default preset | 30.99 KB | 31 KB | ≤ 27 KB |
| `datakable/react` `useDataTable`, default preset + hook | 32.68 KB | 32.75 KB | ≤ 28.5 KB |
| `datakable/react` `<DataTable />`, default preset + component | 36.61 KB | 36.75 KB | ≤ 32.5 KB |

The 5 MB promise covers exactly the combinations of this table, each held by a scenario of
`budgets/memory.budget.test.ts` that fails CI above 5 MB; a sort by a string column of many
distinct values together with a `contains` filter is outside it (see "Outside the 5 MB promise"
below; spec §9.3, owner decision 2026-12-13). Measured on the built packages in Node 22,
production mode, with the default preset, median of 5 runs of the file:

| Scenario (100k rows) | Measured |
| --- | --- |
| Filter + sort, paginated / unpaginated (90k visible rows) | 1.52 / 1.51 MB |
| Filter + sort + a client search: a query with spaces / a one-word query | 2.29 / 3.41 MB |
| The same one-word query above `fuzzyMaxRows` (no word index) | 2.20 MB |
| Sort by a string column (100k distinct strings) / by one string column, then another (no filter, no query) | 1.95 / 2.91 MB |
| Zero-config 10-column table: a search / a one-word search | 2.36 / 2.93 MB |
| Zero-config 10-column table, filter + sort by a number column + one one-word query | 4.29 MB |
| Zero-config 10-column table, filter + sort by a number column + two broad one-word keystrokes / sort only | 3.46 / 3.65 MB |
| The same plus one 30-word column, filter + sort by a number column + two one-word keystrokes | 3.37 MB |
| Zero-config 10-column table, range and `contains` filters + sort by a number column + two one-word keystrokes | 3.85 MB |
| Zero-config 10-column table, range filter + sort by a string column of 100k distinct values + one one-word query | 4.58 to 4.61 MB (4.62 MB run alone) |
| One column of 30 / 100 words per cell, one-word queries | 2.08 / 2.49 MB |
| Filter + sort by a number column + one-word queries over 4 columns of two- or three-word text, a broad / a selective query | 3.34 / 3.00 MB |
| The same over one 30-word column, a broad / a selective query | 3.33 / 2.88 MB |
| The same, data internalized first: 4 columns, a broad / a selective / a query with spaces; one 30-word column | 3.30 / 2.96 / 2.55; 3.34 MB |
| The same, data internalized first, over name / city / status columns: one-word queries / queries with spaces | 2.87 / 2.88 MB |

A reading is taken one task after the scenario's last step, as a page is between two
interactions (owner decision 2026-12-13, #135). Since 2.4.0 the index of every row (4 bytes per
row, 0.38 MB at 100k rows) is held weakly once a filter has removed rows, and a weakly held array
stays to the end of the task that last read it; in Node the table does not slice its work, so a
reading in the scenario's own task counted that array although the table no longer held it.
Earlier releases read in that task: on the same build, the scenarios with a filter that removes
rows read 0.36 to 0.40 MB lower now than they did there (filter + sort, paginated: 1.89 MB
there), the others the same within 0.02 MB. The lower numbers come from when the reading is
taken, not from a change of the table.

The readings are taken with warm code: each scenario runs five times on its own data of the same
shape and size before the reading, then once on 64 rows, and those tables are released first. A
reading is what the table keeps, not the one-time cost of compiling the library's code and
building its module state, which a page pays once whatever the table holds: 0.44 to 1.08 MB for a
scenario run on its own (the harness fails a scenario whose warm-up leaves more than 1.25 MB), and
0.48 MB for the first table of a process, built on 64 rows and destroyed
(`budgets/first-table.budget.test.ts`, limit 0.75 MB). The same file then builds and destroys a
table of 100k rows and one of 200k rows, each on data of its own: they leave 0.37 MB and
0.09 MB (in 5 runs; limits 0.5 and 0.25 MB), so state that grows with the largest data a
page has shown cannot go unnoticed. The run on 64 rows makes a reading count
what only the most recent table keeps. V8 is told to keep the bytecode of functions that have not
run for a while (`--no-flush-bytecode`), so that a reading cannot depend on how many collections
the earlier scenarios forced. A scenario run on its own and the same scenario run after the others
in the file agree within 0.11 MB (3 runs each, for every scenario of the file, enforced or not).
No reading waits for background work: the `contains` filters of these scenarios are over six
cities, a column that gets its ids within its first keystroke (see "What changed" below).

The readings marked "data internalized first" are taken on data whose strings were internalized
first, so that they show what the table keeps, not the data shrinking while the table is built
(V8 shares equal strings once ex-search keys a map by them). Data that arrives as parsed JSON is
not internalized, and reads higher: for the zero-config 10-column table with filter, sort and two
broad keystrokes, 4.81 MB instead of 3.97 MB in the same measurement outside the budget harness
(warm code, 2 fresh processes each).

**Outside the 5 MB promise.** Two kinds of combination are not covered by it (#135).

A sort by a string column of many distinct values together with a `contains` filter, with or
without a second string sort column (spec §9.3, owner decision 2026-12-13). These two
combinations are budget scenarios that are measured but not enforced (skipped), over the
zero-config 10-column table, 100k rows, data internalized first, read like the table above
(Node 22, made live in a scratch copy: 3 runs of the whole file, where (d) reads 5.08 MB and (f)
4.99 MB each time, and 3 runs of the #135 scenarios (d) to (g) alone):

| Combination (100k rows) | Measured |
| --- | --- |
| Range and `contains` filters + sort by a string column of 100k distinct values + two keystrokes | 4.98 to 5.01 MB |
| Range and `contains` filters + a sort by two string columns + a one-word query | 5.08 to 5.14 MB |

The first reads at or under 5 MB but with no margin for a budget, so it is not enforced either.
What such a table keeps is no copy that is cheap to rebuild: of the sort, one pointer per row to
the column's values (0.76 MB, read again by the ranks of the next data array) and its ranks
(0.38 MB); of the `contains` filter, the column's values and an id per row; of the search, its
scores. In 2.2.0 the same two combinations read 10.21 and 10.69 MB (warm code, outside the
harness, data internalized first; measured for #135 in commit `681145e`).

A `contains` filter over a column of many distinct texts that differ from their lower case (each
folded text is then a string of its own), together with a query and a sort. The enforced scenario
above filters six cities. With the `contains` filter on another column of the same table, a range
filter, a sort by a number column and two one-word keystrokes, 100k rows:

| The `contains` filter is over | Measured | In 2.2.0 |
| --- | --- | --- |
| 5,000 distinct mixed-case texts | 4.66 MB | 8.20 MB |
| 40,000 distinct mixed-case texts | 6.38 MB | 8.24 MB |
| 65,000 distinct mixed-case texts | 7.47 MB | 8.14 MB |
| Six cities, and a second `contains` filter over 100k distinct lower-case e-mail addresses | 5.38 MB | 8.40 MB |

These are not budget scenarios. They are measured the way the harness measures, in a script of
their own: one fresh process per reading, the built package in production mode, the scenario run
five times on data of its own and once on 64 rows before the baseline, the data's strings
internalized first, the reading taken with the table alive (3 runs each, within 0.01 MB).
Each table is read 150 ms after its last step: the column's ids are then made (see below; read
at once instead, while the column still keeps a string per row, they are 8.13, 8.17, 8.10 and
5.37 MB). With data that is not internalized they read 6.19, 7.33, 8.35 and 6.22 MB (2.2.0:
9.70, 9.19, 9.02 and 9.24 MB).

What changed in 2.4.0:

- Search now runs on ex-search 2.3.0. A searched column whose values repeat is scored from the
  byte it keeps per row and its cells are not read again after the first one-word query of a
  data array, so a steady one-word keystroke at 100k rows takes 42.2 ms instead of 61.6 ms over
  4 columns of two- or three-word text with 18 distinct values each, 37.1 ms instead of 46.1 ms
  over a column of distinct text, a status and a city, and 7.9 ms instead of 15.8 ms over one
  column of one short word out of 300. Over 4 columns with about 3,300 distinct values each,
  where no column repeats within a block of rows, nothing is skipped and it reads 1 to 3 %
  higher (86.9 ms against 85.5 ms, 95.8 against 93.8 ms for a query with more hits). The first query takes 177 ms instead of 184 ms on the first
  shape and as long as before on the last (189 against 187 ms). The same rows in the same
  order; the memory readings were taken again with that change and were within 0.02 MB of
  2.3.0's. Node 22, production build, medians of 11 fresh
  processes run in turn for each version: `node scripts/perf/compare.mjs
  scripts/perf/search-keystroke.mjs 11 v230=<a directory with datakable@2.3.0 installed>
  head=packages/datakable -- <shape>`. See [Search](search.md#how-it-works).

- A table with a column filter keeps less (#135). The rows a filter lets through are kept in an
  array of their own size (it was sized for every row: 0.22 MB less at 100k rows when the
  filters keep 41k of them), and the index of every row, which only the first step of the
  pipeline reads (4 bytes per row, 0.38 MB at 100k rows), is held weakly: once a filter has
  removed rows nothing holds it, and it is built again when a filter changes (one write per
  row). Tables of the same data array still share it while one of them shows every row. The
  26 enforced scenarios then read 1.89 to 4.67 MB (1.93 to 4.74 MB before), read in the
  scenario's own task; read one task later, as the table above is, the 27 now enforced read
  1.51 to 4.61 MB. That index costs a `contains` keystroke when a garbage collection has
  taken it since the keystroke before: the keystroke builds it again first (one write per row,
  0.6 to 0.75 ms over 100k rows in a build that timed it).

  **The second `contains` keystroke in 2.4.0** (the one place these figures are stated; other
  pages refer here). The cost is #135's memory change, not #142: the index of every row is
  built again, about 0.4 ms at 100k rows (0.37 to 0.46 ms; 0.42 to 0.44 ms in the release
  review of 2026-12-13), measured as the difference from the same build with the index held as
  in 2.3.0. It shows on the second keystroke:
  - over six cities shared by the rows: 2.00 to 2.03 ms against 1.52 to 1.57 ms in 2.3.0
    (4.10 ms in 2.2.0); the build with the index held reads 1.59 ms. The readings are bimodal:
    in a run of 41 processes 2.4.0 read about 2.0 ms in 35 of them, 2.3.0 in none;
  - over three statuses with a text of its own in each of the last 3,000 rows: 2.05 to 2.10 ms
    against 1.51 to 1.61 ms (3.39 ms in 2.2.0);
  - over 50 texts of 218 or 18 characters whose rows share one string per text: 2.24 to 2.28
    and 2.26 to 2.28 ms against 1.59 to 1.66 and 1.57 to 1.63 ms (13.80 and 5.18 ms); there
    0.15 to 0.3 ms more comes with #142's lookup (below).

  It does not show (no difference from 2.3.0 measurable) over six cities built per row (1.55
  to 1.65 ms against 1.49 to 1.56 ms), three statuses with a text of its own in the last 280
  rows, all-distinct texts, 50 texts built per row (218 or 18 characters), or with a sort
  active. The third keystroke takes as long as in 2.3.0 on every shape, and every shape stays
  faster than 2.2.0. This cost is known and accepted for 2.4.0 (owner decision 2026-12-13) and
  will be tracked in a follow-up issue. (Node 22.22.3, one keystroke 5 ms after the other,
  medians of fresh processes run in turn for each build: runs of 21 processes at load average
  3.9 to 5.7; the release review of 2026-12-13, runs of 21, 41 and 31 processes at load
  average 3.2 to 4.4; and for six cities a run of 21 processes for this page, with 2.2.0, at
  load average 2.9 to 3.1. `node scripts/perf/compare.mjs scripts/perf/contains-keystroke.mjs
  21 v220=<a directory with datakable@2.2.0 installed> v230=<the same with 2.3.0>
  head=packages/datakable -- c6 5`, with `d6`, `e280`, `e3000`, `j50`, `j50k`; the share of
  each change from builds of 2.4.0 with that change reverted.)

  Copying the rows a filter lets through into an array of their own size costs nothing
  measurable there (a build without the copy read the same, in a run at load average 7.5 to
  12.8). No other
  interaction is slower: at 100k rows a sort by a string column of distinct values (longest
  task 11.8 ms against 11.7 ms before), adding a second string column to it (18.9 against
  18.8 ms), a re-sort after a new data array (23.6 against 24.4 ms), a one-word keystroke with
  the sort on (9.5 against 10.0 ms) and a new bound of a range filter with the sort and the
  query on (8.0 against 8.9 ms) are within the spread of 21 fresh processes each; at 500,000
  rows of this probe (every name its own, six cities) the two-column sort takes 81.4 against
  80.0 ms and the longest slice of the re-sort
  24.5 against 24.2 ms on Node 22, 76.9 against 78.6 ms and 22.8 against 23.1 ms on Node 26
  (11 processes each, ranges overlapping). `node scripts/perf/compare.mjs
  scripts/perf/sort-probe.mjs 21 base=<the commit before> head=packages/datakable -- 100000`.

- A sort by several string columns calls no comparator any more (#139). From 10,000 rows each
  string column of the sort has collation ranks, and the sort makes one pass of integer keys
  per column, the last column first: each pass keeps the order of the pass before among rows
  with the same key, which is the order of comparing column by column. Each pass is the sort of
  a single column (usually a count of the ranks). At 500,000 rows (every name its own, six
  cities) adding the city to a sort by name is one task of 32.3 ms (112.0 ms in 2.3.0, 88.5 ms
  in 2.2.0), within the 50 ms task budget for the first time, and a sort by city descending,
  then name, 10.7 ms (133.6 and 96.1 ms); at 100k rows 9.1 ms (23.3 and 18.8 ms) and 1.7 ms
  (23.0 and 16.1 ms). On Node 26 the 500,000-row readings are 27.8 ms (103.5 and 86.6 ms) and
  12.2 ms (129.9 and 91.1 ms). Same rows, same order.

  Why 2.3.0 was slower than 2.2.0 there: these readings are taken after one sort by a number
  column and a string column. 2.3.0 compared ranks with a comparator of their own, apart from
  the one for numbers; once a sort had called both through the same call, every later
  multi-column sort paid for telling them apart, on Node 22 as on Node 26. Without that first
  sort 2.3.0 read 80.5 ms and 2.2.0 81.3 ms (31.4 ms now). A sort by a number column and a
  string column still compares; ranks reach the number comparator again, as in 2.2.0: 99.2 ms
  (128.9 ms in 2.3.0, 98.5 ms in 2.2.0). On Node 26 that sort takes 97.5 ms against 95.1 ms in
  2.2.0 and 124.9 ms in 2.3.0, ranges overlapping with 2.2.0's (93.4 to 99.9 against 88.8 to
  109.4 ms; 21 processes, load average 4.3 to 5.0; on Node 22 in the same session 102.3 against
  111.2 ms).

  The longest slice of a re-sort after a new data array (3 rows edited, the sort by name on) is
  unchanged at 21.5 ms (21.3 ms in 2.3.0; 2.2.0 did it in one task of 102.4 ms). When the array
  arrives with no sort on and every string is ranked again, 2.4.0, 2.3.0 and 2.2.0 read 25.9,
  25.6 and 25.7 ms, ranges overlapping: no difference measurable (22.4, 22.0 and 26.1 ms on
  Node 26, 11 processes). Node 22, production build, medians of 21 fresh processes run in turn for each
  version (11 for the readings without the first sort): `node scripts/perf/compare.mjs
  scripts/perf/sort-two-columns.mjs 21 v220=<a directory with datakable@2.2.0 installed>
  v230=<one with 2.3.0> head=packages/datakable -- 500000 6 mixed` (`cold` in place of `mixed`
  for the last reading).

What changed in 2.3.0:

- A sorted string column keeps 1, 2 or 4 bytes per row for its collation ranks (was 8) and no
  array of its distinct strings. A sort by one such column counts the ranks where they are.
  At 500,000 rows a sort by one string column and then another runs as one task of 62.7 ms
  (71.6 ms in 2.2.0, over the 50 ms task budget in both), and the longest slice of a re-sort
  after new data takes 14.8 ms (15.1 ms), medians of 11 processes. On Node 26 both read slower
  than in 2.2.0 when 2.3.0 was released: 102.0 ms against 82.5 ms, and 29.8 ms against 21.9 ms,
  for the same time in all. 2.4.0 found the cause of the first (not Node 26 but the sorts that
  ran before it) and removed it; the second was not seen again in 2.3.0 or in 2.4.0, on either
  Node: see "What changed in 2.4.0" above.
- A `contains` filter keeps the folded text of its column's cells (lower case, NFC), so that a
  keystroke folds nothing, in one of two shapes. With ids, each row keeps an id (1 byte for up
  to 255 distinct texts, 2 up to 65,535, 4 above) into one folded string per distinct text, and
  a keystroke matches each distinct text once. Ids made within the first keystroke start at 2
  bytes when the cells the table samples suggest more than 255 texts (their rare texts stand
  for many), so that the run does not widen them midway, which on Node 22 cost the next
  keystroke: over 100k rows of three statuses with a text of its own in each of the last 3,000,
  that keystroke takes 0.4 ms (2.1 ms when they were widened, 1.5 ms in 2.2.0). A column of a
  few hundred rare texts that the sample reads once each keeps a byte per row more than its
  texts need. On a column of few texts the keystroke after the first may compile its loop
  again (V8 drops the loop compiled within the first keystroke when a path is first taken late
  in that run, or when a full collection falls between the two keystrokes): over 100k rows of
  three statuses with a text of its own in each of the last 280 or 3,000 rows, the second
  keystroke takes 1.68 and 2.05 ms in 2.4.0 (1.64 and 1.51 ms in 2.3.0; the 3,000-row one pays
  the index of every row built again, see 2.4.0 above) and the third 0.29 and 0.32 ms (2.2.0:
  3.4 to 3.6 ms each; Node 22, medians of 21 processes, one keystroke 5 ms after the other;
  tracked in #143). Without, each row keeps its folded string
  (8 bytes per row and the strings), as every column did in 2.2.0.
- A column of few texts (at most 64 among 1,024 cells read at pseudo-random rows) gets its ids
  within its first keystroke: over 100k rows of six cities that keystroke takes 4.3 ms
  (9.0 ms in 2.2.0) and the next 1.1 ms (2.4 ms), both measured for 2.3.0 (2.4.0's second
  keystroke there: see 2.4.0 above). Those are six strings shared by the
  rows; when each row holds a string of its own (built per row, or parsed from JSON), a lookup
  in a map reads the whole text on Node 22. Since 2.4.0 (#142) a column whose sampled texts are
  longer than 15 characters on average looks a row's text up first by its length and five of
  its characters, among the rows it has just read, and takes that row's id only when the two
  texts are equal. Over 100k rows of 50 texts built per row the first keystroke takes 9.6 ms
  for texts of 18 characters (12.9 ms in 2.2.0, 12.7 ms in 2.3.0), 6.7 ms for 56 characters
  (14.2 ms; 6.6 ms), 13.4 ms for 218 characters (28.8 ms; 40.5 ms) and 13.4 ms parsed from
  JSON (27.6 ms; 38.1 ms), the next 0.3 to 0.4 ms (3.3 to 14.7 ms in 2.2.0); six values built
  per row 8.2 ms (11.2 ms; 7.9 ms). Where the rows of a text share one string of 18 or 218
  characters, the first keystroke takes 0.7 to 0.8 ms longer than in 2.3.0 (7.5 ms against 6.7
  ms; 2.2.0: 13.8 and 27.3 ms). (Node 22, medians of 31 processes, one keystroke 5 ms after the
  other, 2.4.0.) The next keystroke there takes 0.6 to 0.7 ms longer than in 2.3.0 (2.2.0:
  13.80 and 5.18 ms; figures and runs in "The second `contains` keystroke in 2.4.0" above):
  about 0.4 ms is the index of every row built again (#135), and 0.15 to 0.3 ms comes with the
  lookup by five characters, although that keystroke looks no text up (every row has its id).
  The likely cause, seen in V8's optimisation traces but not proven: the second keystroke
  compiles the filter loop again, and with the lookup inlined into it that compile takes about
  0.1 ms longer (1.38 to 1.46 ms against 1.29 to 1.33 ms, 5 processes each, release review of
  2026-12-13). A column of short texts (six cities) makes no lookup; its second keystroke pays
  only the index built again (see 2.4.0 above). If the
  1,024 cells show few texts in a column that holds many, the keystroke finds out before it filters: it looks at 2,048 rows of its run, in
  32 blocks of 64 rows spread over it, and with more than 512 distinct texts among them (one
  row in four) the column gives its ids up, answers from a folded string per row and leaves the
  ids to the background work, as any other column does. With every sampled cell holding one
  text and the other 99,000 cells distinct, the first keystroke takes 7.0 ms (9.8 ms in
  2.2.0; 19.7 ms when the ids were kept), and the table holds 6.59 MB once the background work
  has run, where keeping the ids would hold 7.08 MB (6.58 MB in 2.2.0), and 6.66 MB until it
  runs (6.63 MB in 2.2.0); with the other cells holding
  one of 20,000 texts, 7.4 ms (10.9 ms), and the next keystroke 0.7 ms (1.5 ms), as on
  any column whose ids come from the background work. A column of up to 512 texts keeps its
  ids whatever the order of its rows, and so does a column whose rare texts sit in at most
  about one row in four, wherever they sit: three statuses with a text of its own in each of
  the first 3,000 of 100k rows (data sorted with the free-text rows first) take 3.7 ms for the
  first keystroke (6.8 ms in 2.2.0) and 0.5 ms for the next. A column whose first 2,048 rows
  repeat one text and whose later rows are distinct gives its ids up too: 7.0 ms (9.7 ms in
  2.2.0), holding 6.55 MB once the work has run where keeping the ids would hold 6.97 MB
  (6.54 MB in 2.2.0), and 6.62 MB until it runs (6.58 MB). (Heap growth in Node over 100k rows from the
  unfiltered table to three keystrokes, the data's own strings included: on Node 22 they do not
  shrink while the table is built; medians of 9 processes, with the keystrokes in one task for
  the readings before the work runs.)
- Any other column answers its first keystroke from one folded string per row, the fastest pass
  over cells that are not folded yet, and gets its ids afterwards. Making them within that
  keystroke looks every cell up in a map: over 100k rows of 20,000 texts it took 9.7 ms,
  where the keystroke now takes 4.7 ms (7.3 ms in 2.2.0). The ids are made by background work
  of the table: it starts 32 ms after the keystroke, runs between other tasks in slices of 8 ms
  (3 slices and 11.2 ms in all for those 100k rows, the longest 8.6 ms; with a CPU four times
  slower 5 slices, the longest 10.3 ms), changes no result, and stops when the filter is
  cleared or replaced, when the data changes and at `destroy()`. A keystroke that arrives first
  is answered from the strings. Until the ids replace them, both are kept: over 100k rows of 40,000 texts the filter
  holds 8.12 MB at that moment and 3.16 MB afterwards, where the strings alone were 5.74 MB
  (2.29 MB afterwards for 20,000 texts; texts parsed from JSON). That moment grows with the rows:
  at 500,000 rows of 25,000 to 200,000 texts a filter held about 23 MB more then than
  afterwards. A table that defers its async work on the server
  (`createDeferred`, which `useDataTable` uses) starts no such work there: a server render
  leaves no timer behind. In Node the timers keep no process alive.
- The timings of the two entries above and the next are medians of 9 fresh processes each, the
  second keystroke typed 80 ms after the first; but for the six cities, each row holds a string
  of its own, as rows parsed from JSON do. Three keystrokes within one task leave the work no
  time: the second and third are then answered from the strings (1.0 and 1.8 ms over those
  20,000 texts; 1.3 and 2.8 ms in 2.2.0).
- A column keeps its strings for good when more than three quarters of its rows hold a text of
  their own: with ids, a later keystroke would be no faster there. The work stops counting at
  that point, and a column that the 1,024 cells show as mostly distinct (e-mail addresses with
  a placeholder in up to a fifth of the rows) starts none. That reading is an
  estimate: of columns of 100k rows drawn at random from d texts (200 columns each), all get
  their ids up to d = 40,000, 95 % at 65,000 (51 % of the rows distinct), 75 % at 100,000
  (63 %) and 58 % at 130,000 (70 %), and the others keep their strings. With 1 % of 100k rows
  holding one text and the others distinct, the first keystroke takes 5.1 ms (7.5 ms in
  2.2.0). When one text holds at least an eighth of those cells, its rows share one folded
  string from the first keystroke: with half of the rows holding "N/A" that keystroke takes
  4.9 ms (6.8 ms in 2.2.0) and the filter keeps 3.68 MB once its ids are made
  (4.99 MB in 2.2.0).
- One `contains` filter over 100k rows of 16-character mixed-case texts keeps, with the column's
  values (kept by the column cache, as for any column a filter, sort or search has read),
  3.72 MB less than in 2.2.0 for 6 distinct texts (1.69 MB instead of 5.41 MB),
  3.56 MB less for 1,024, 3.40 MB less for 5,000, 2.56 MB less for 25,000 and
  1.66 MB less for 50,000 texts, each in two rows; 100k distinct texts read the same
  5.41 MB as in 2.2.0. Measured in a script, one process per reading and 3 readings
  each: a 20,000-row table first (warm code), the texts internalized (used as property keys)
  before the baseline, and the reading taken 150 ms after the second keystroke (the ids are made), with
  the table alive.
- A `contains` filter that is cleared, or replaced by another kind, holds its folded cells only
  weakly from there: the next full garbage collection frees them, and a filter typed back before
  that finds them and folds nothing (0.7 ms for 100k distinct texts). Typed back after a
  collection, it folds its column again: 4.0 ms for 100k distinct texts (1.2 ms in
  2.2.0, which kept the folded cells as long as the data), 2.2 ms for six cities (2.1 ms). A filter whose value is empty keeps
  the ids and their strings, and lets go of strings kept per row in the same way; cleared before
  its ids are made, a column lets go of them half made. Emptied, then typed back after a
  collection, a filter over 100k distinct texts takes 4.0 ms (2.9 ms in 2.2.0).

Sizes are measured with esbuild, minified, `process.env.NODE_ENV = "production"`, gzip; React and
DataKable's own dependencies (`exsorted`, `ex-search`, `kk-debounce`) are external. Core with
`search` as well is measured but has no budget. `datakable/styles.css` is about 1 kB gzip and is
optional. Contributors run the checks with:

```sh
pnpm build
pnpm size           # print the size of each entry
pnpm check:budgets  # sizes against their limits, then the memory and interaction budgets
```

## How the table stays fast

- **An index pipeline.** Every step (filter, search, sort, paginate) reads and returns a
  `Uint32Array` of row indices; your row objects are never copied or wrapped while the pipeline
  runs. Each step is memoised on its input and its own state slice, so changing the page does not
  filter or sort again, and typing in search does not re-run the filters.
- **`Row` objects only for what you read.** `getRowModel().rows` holds the visible rows (the
  current page), and builds each `Row` the first time you read it. An unpaginated table of 90k rows
  does not create 90k objects until you iterate them.
- **A column cache.** A column's values are read once per `data` reference, lazily, only for the
  columns a step needs (a filter, a sort, search). An all-number column is stored as a
  `Float64Array`. The cache is keyed by the data array in a `WeakMap`, so it is released with the
  data.
- **Search** builds its matcher once per data and columns (not per keystroke) and matches a chunk
  of rows at a time. A searchable key column of strings, numbers or booleans without `format` is
  read from the rows and stringified while matching: search keeps no copy of it (no values array,
  no formatted strings). An accessor column of primitives reads the column cache's values the same
  way. A column with `format`, or a date, array or object column given a `search` weight, keeps
  its formatted strings in the column cache (repeated strings share one copy): those are the
  columns whose memory grows with the row count. Without any `search` weight, only the columns of
  primitives are searched (see [Search](search.md)), so a zero-config table keeps no copy of
  its values for search (a query that is applied keeps 10 bytes per row, plus the word index
  and repeated-value ids within its allowance: see [Search](search.md)): 0.46 MB in all, before a query, for 100k rows of ten mixed-type fields (strings, nullable numbers,
  booleans, dates, arrays, nested objects), measured in Node 22, production build, warm code.
- **Sorting** picks a stable algorithm per sort from one scan of the keys (`algorithm: 'auto'`):
  integer and date keys go to tim / counting / radix sort, and from 10k rows a string column is
  sorted by precomputed collation ranks instead of calling `Intl.Collator` per comparison. The
  ranks take 1, 2 or 4 bytes per row, and a sort by one such column counts them where they are:
  re-sorting 100k distinct names the other way takes 1.0 ms (6.2 ms in 2.2.0). See
  [Sorting](sorting.md).
- **`contains` filters** fold each cell once per data array (lower case, NFC) and keep the folded
  cells, so a keystroke folds nothing. A column whose texts repeat keeps an id per row into one
  folded string per distinct text and matches each distinct text once per keystroke; a column of
  mostly distinct texts keeps a folded string per row. A cleared filter's cells are freed by the
  next full garbage collection. See "What changed in 2.3.0" above and
  [Column filters](column-filters.md#what-a-contains-filter-keeps).
- **Time-slicing.** Work that can take more than 50 ms on large data (the search projection,
  including formatting the searchable columns, and the collation ranks) runs in slices of a few
  milliseconds, yielding through `scheduler.yield()` (or `setTimeout` where it is missing,
  `DK_ENV_FALLBACK`). Meanwhile the row model keeps the previous
  rows with `status: 'pending'`, and it updates when the work is done. When the last slice ran
  past its time, the pipeline run that applies the result waits for the next task instead of
  lengthening that one. Slicing only happens in the browser after the first row model; the server
  and the first render compute synchronously. The background work of a `contains` filter (its
  ids, see above) is not part of the row model: it runs on timers after the run, in Node too,
  and not for a table deferred on the server.
- **Cell callbacks per column, not per cell.** Your `format`, `accessor`, filter `fn` and `sortBy`
  run in one `column:batch` per column per pipeline run, with an inline `try/catch`; interceptors
  and the error boundary see one call per column (when search formats a column time-sliced, one
  call per batch of 512 rows). Failures are recorded as numbers, reported once per column, and
  text is built only when something failed.
- **Bounded memory.** The diagnostics buffer keeps 100 entries, the tracer keeps the last run
  (counts, never rows), and `getInvalidRows()` stores indices and issues, not copies.
- **Development-only machinery.** Option validation, data checks, version checks, the tracer and
  the diagnostic text are removed from production builds.

## What you can do

### Keep `data` and `columns` stable

The caches and memoised steps are keyed by reference: a new `data` array means a new ingest (row
keys, schema, column cache), and a new `columns` array means the column cache and the search
matcher are rebuilt. In React, hoist `columns` out of the component (or `useMemo` them) and
memoise derived data:

```ts
// Only what is imported is bundled: the bare table, and the two features this table uses.
import { createTable } from '@datakable/core'
import { pagination } from '@datakable/core/pagination'
import { sorting } from '@datakable/core/sorting'

type Order = { id: string; total: number; placedAt: Date }
declare const orders: Order[]

const table = createTable({
  data: orders,
  rowKey: 'id',
  features: [sorting(), pagination({ pageSize: 50 })],
})
table.toggleSort('placedAt')
```

In development, `DK_UNSTABLE_COLUMNS` / `DK_UNSTABLE_OPTION` warn when a new array with the same
shape arrives on every render. See [React](react.md).

### Change data with a new array

The table notices new data by reference. Mutating the array you passed and passing it again keeps
the old caches and the old rows (development reports `DK_DATA_MUTATED`):

```tsx
import { type ColumnDef, DataTable } from 'datakable/react'
import type { ReactNode } from 'react'
import { useMemo } from 'react'

type Order = { id: string; total: number; status: 'open' | 'paid' }

// Columns compared by reference: hoisted, so every render passes the same array.
const columns: ColumnDef<Order, ReactNode>[] = [
  { key: 'id', header: 'Order' },
  { key: 'total', header: 'Total', format: (v) => v.toFixed(2) },
  { key: 'status', header: 'Status' },
]

export function Orders({ orders, onlyOpen }: { orders: Order[]; onlyOpen: boolean }) {
  // Derived data memoised: a new array only when its inputs change, so the table re-ingests
  // (and rebuilds its caches) only then.
  const data = useMemo(
    () => (onlyOpen ? orders.filter((o) => o.status === 'open') : orders),
    [orders, onlyOpen],
  )
  return <DataTable data={data} rowKey="id" columns={columns} />
}
```

### Page large tables, or let the server do the work

- **Paginate.** Rendering is usually the most expensive part, and the table only builds the rows
  you show. With `pagination()` the DOM stays at one page, whatever the data size.
- **Use server mode for very large data.** Client mode keeps the whole data set in memory and
  filters, searches and sorts it in the browser; the budgets above are measured up to 100k rows.
  Beyond that, or when the data is not on the client, set `mode: 'server'` on the features and
  load pages with a `fetcher`. See [Server mode](server-mode.md).
- **Search the columns that matter.** Give the searchable columns a `search` weight; when one
  column declares a weight, only the columns with one are searched. Each weighted date, array or
  `format` column keeps a formatted string per row. See [Search](search.md).
- **Read `DK_PERF_HINT`.** In development, the tracer reports a pipeline step that took longer
  than 50 ms, with its numbers and a suggestion, and a time slice over 50 ms. `explain()` shows the
  time per step (time-sliced work: the total over its runs). See
  [Diagnostics](diagnostics.md).

### Bundle only what you use

- `datakable`'s `createTable` and `datakable/react`'s `useDataTable` and `<DataTable />` install the
  default preset (all five features). If you need fewer features, pass `features` (which replaces
  the preset), or import the bare table from `@datakable/core` and one entry per feature, so the
  others are not bundled:

```ts
import { createTable } from 'datakable'

type Order = { id: string; total: number }
declare const initial: Order[]
declare const incoming: Order

const table = createTable({ data: initial, rowKey: 'id' })

// Pass a new array: the caches are per data reference, so the table sees the change.
table.setOptions({ data: [...table.getData(), incoming] })

// Not this: the same array mutated keeps the old caches (DK_DATA_MUTATED in development).
// initial.push(incoming); table.setOptions({ data: initial })
```

- Schema validation, the server source and the async `searchFn` engine are opt-in imports:
  `withSchema` (`@datakable/core/schema`), `withFetcher` (`@datakable/core/server`) and
  `withSearchFn` (`@datakable/core/search-async`). A table that does not use them does not bundle
  them.
- Let your bundler replace `process.env.NODE_ENV` (Vite, webpack, Next.js, Rollup with
  `@rollup/plugin-replace`, esbuild with `--define`), so production builds drop the development
  checks and the message text. See [Getting started](getting-started.md).
- Import `datakable/messages` only when you need the diagnostic text in production: it adds the
  text of every code back to the bundle.
- `datakable/styles.css` is optional; without it DataKable adds no CSS.

The full list of import paths is on [Entry points](entry-points.md).

## Pitfalls

- **A new `columns` or `data` array on every render** rebuilds the caches each time:
  [`DK_UNSTABLE_COLUMNS`](../how-to-fix/errors.md#dk_unstable_columns),
  [`DK_UNSTABLE_OPTION`](../how-to-fix/errors.md#dk_unstable_option).
- **Mutating `data` in place** leaves the table on stale rows:
  [`DK_DATA_MUTATED`](../how-to-fix/errors.md#dk_data_mutated).
- **A slow step** (a heavy `format`, a big client search): [`DK_PERF_HINT`](../how-to-fix/errors.md#dk_perf_hint)
  names it, and the column slot most of its time went to (`columns[0].format`); make that cheaper,
  or consider server mode or fewer searchable columns.
- **`status: 'pending'` after a big change** is time-sliced work in progress, not a hang; the
  previous rows stay on screen until it finishes.
- **`scheduler.yield` missing** in an older browser falls back to `setTimeout`:
  [`DK_ENV_FALLBACK`](../how-to-fix/errors.md#dk_env_fallback).
- **No bundler replacement for `process.env.NODE_ENV`**: unbundled browser code throws
  `ReferenceError: process is not defined`, and a build that does not set it to `"production"`
  ships the development checks.

## See also

- [Sorting](sorting.md) — the sort algorithms and `sorting({ debug: true })`.
- [Search](search.md) — search weights and typing strategies.
- [Server mode](server-mode.md) — moving filter, search, sort and paging to the server.
- [Entry points](entry-points.md) — what each import path brings.
- [Diagnostics](diagnostics.md) — `explain()`, the tracer and `DK_PERF_HINT`.
- [`@datakable/core` features](../../packages/core/README.md#features)
- [Large data](../examples/large-data.md) — the recipe.
- [Memory and speed with many rows](../how-to-fix/large-data.md) and [the bundle is too
  big](../how-to-fix/bundle-too-big.md) — troubleshooting.
