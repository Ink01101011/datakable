# What's new in 2.4

<picture>
  <source media="(prefers-color-scheme: light)" srcset="assets/sort-two-columns-2.4-light.png">
  <img src="assets/sort-two-columns-2.4.png" alt="Bar chart: at 500,000 rows, adding the city to a sort by name takes one task of 89.0 ms in DataKable 2.2.0, 111.0 ms in 2.3.0 and 30.6 ms in 2.4.0. A sort by age, then name, in the same runs: 98.7, 128.2 and 99.8 ms." width="100%">
</picture>

**A big table sorted by two text columns no longer stalls the page, the first letter typed into a
`contains` filter over a few long texts is fast again, search is faster where values repeat, and a
filtered table keeps less memory.**

The chart: at 500,000 rows, adding the city to a sort by name takes one task of 30.6 ms in 2.4.0,
against 111.0 ms in 2.3.0 and 89.0 ms in 2.2.0; a sort by age, then name, measured in the same
runs, takes 99.8 ms, as in 2.2.0 (98.7 ms; 128.2 ms in 2.3.0). This page says what changed for
you, what it costs, and what is still not better. The full list of changes is in the
[changelog](../packages/datakable/CHANGELOG.md).

## In plain words

- **Sorting by two text columns is more than three times faster than in 2.3.0.** At 500,000 rows it
  now fits in one 50 ms task, so the page keeps responding while it sorts.
- **Typing the first letter into a `contains` filter** over a column of a few long texts (a
  product description, a long status) takes a third of the time it took in 2.3.0, and less than
  in 2.2.0.
- **Search keystrokes are faster** over columns whose values repeat (a status, a city), by about
  a third over four such columns.
- **A table with a filter keeps less memory**, and the 5 MB memory promise now says exactly which
  combinations it covers.

## What is not better

- **A sort by a number column and a text column** at 500,000 rows takes 99.8 ms on Node 22, as
  in 2.2.0 (98.7 ms): one task over the 50 ms budget. It is faster than 2.3.0 (128.2 ms). On
  Node 26 it takes 97.5 ms against 95.1 ms in 2.2.0 and 124.9 ms in 2.3.0, ranges overlapping:
  no difference from 2.2.0 measurable (21 processes, measured again for this page).
- **Columns of few long texts that share one string per text** (rows built from the same
  constants): the first `contains` keystroke takes 0.7 to 0.8 ms longer than in 2.3.0, and the
  next 0.6 to 0.7 ms longer (2.24 to 2.28 ms against 1.59 to 1.66 ms at 100k rows). It is still
  faster than 2.2.0 (13.80 ms).
- **The second `contains` keystroke after a garbage collection** first builds the index of every
  row again, which the table no longer keeps once a filter has removed rows (#135, not #142):
  about 0.4 ms at 100k rows. Over six cities shared by the rows it takes 2.00 to 2.03 ms against
  1.52 to 1.57 ms in 2.3.0 (4.10 ms in 2.2.0); over three statuses with a text of its own in
  each of the last 3,000 rows 2.05 to 2.10 ms against 1.51 to 1.61 ms (3.39 ms in 2.2.0). It
  does not show over six cities built per row, all-distinct texts, texts built per row, or with
  a sort active; the third keystroke takes as long as in 2.3.0, and every shape stays faster
  than 2.2.0. Known and accepted for 2.4.0 (owner decision 2026-12-13), to be tracked in a
  follow-up issue. Every shape and run:
  [Performance](how-to-use/performance.md#budgets), "The second `contains` keystroke in 2.4.0".
- **Search over columns that do not repeat within a block of rows** (about 3,300 distinct values
  per column over 100k rows): a keystroke reads 1 to 3 % higher than in 2.3.0, within the spread
  of the runs.
- **The second `contains` keystroke over a column of few texts** can compile its loop again
  (issue [#143](https://github.com/Ink01101011/datakable/issues/143), still open): 2.4.0 adds tests
  for it but no change.
- **Two memory combinations stay outside the 5 MB promise** at 100k rows: a sort by a text column
  of many distinct values together with a `contains` filter (4.98 to 5.01 MB, no margin), and the
  same with a second text sort column (5.08 to 5.14 MB). A `contains` filter over many distinct mixed-case
  texts with a query and a sort is also not covered (6.38 and 7.47 MB in the last measurement).
- **A row object changed in place in the same array** (not supported): from 1,024 rows, a
  searched column whose values repeat now keeps scoring the row's old value until a new array
  arrives; under 1,024 rows the new value is still seen. 2.3.0 compared that one cell with its
  current value. Development's
  [`DK_DATA_MUTATED`](how-to-fix/errors.md#dk_data_mutated) compares a sample of 16 rows, so it
  may not report such a change. Pass a new array when rows change.
- **Bundles grew** by 43 to 159 B gzip per change (see [Sizes](#sizes)).

## What you need to do

Nothing. 2.4.0 is a minor release: there is no breaking change, every option keeps its default,
and the table returns the same rows in the same order as 2.3.0. Upgrade the packages you use:

```sh
npm install datakable@2.4.0
```

`datakable`, `@datakable/core` and `@datakable/react` are released together with one version, so
upgrade all of the ones you have installed. If your app changes row objects in place without
passing a new array, pass a new array (see above).

## For developers

Every figure below is Node 22 unless it says Node 26, production build, medians of fresh
processes run in turn for each version. The figures of the sort by two text columns, of the
`contains` keystroke after the first, of the sort by a number and a text column on Node 26 and of
the two memory combinations outside the promise were measured again for this page (see
[The numbers](#the-numbers)); the others are quoted from the commit named next to them and from
[Performance](how-to-use/performance.md#budgets).

### A sort by several text columns makes a pass of integer keys per column (#139)

From 10,000 rows each text column of a sort has collation ranks, and the sort makes one stable
pass of integer keys per column, the last column first, instead of calling a comparator per
comparison. 2.3.0 was slower than 2.2.0 there once a sort by a number column and a text column had
run: it compared ranks and numbers with two comparators through one call. A sort by a number
column and a text column still compares, with one comparator again, as in 2.2.0.

- **Gain:** at 500,000 rows (every name its own, six cities), name then city 30.6 ms (111.0 ms in
  2.3.0, 89.0 ms in 2.2.0); city descending then name 7.2 ms (134.0 and 98.6 ms). At 100k rows
  9.1 ms (23.3 and 18.8 ms; commit `16c4dc8`). On Node 26 the 500,000-row figure is 27.8 ms
  (103.5 and 86.6 ms; `16c4dc8`).
- **Cost:** none measured: age then name 99.8 ms (128.2 ms in 2.3.0, 98.7 ms in 2.2.0); on
  Node 26 97.5 ms (124.9 and 95.1 ms, ranges overlapping with 2.2.0's); no more
  memory kept (`16c4dc8`); +60 B gzip on the default preset (`16c4dc8`).
- **Not reproduced:** the second figure of #139 (the longest slice of a re-sort after new data,
  slower in 2.3.0 on Node 26) was not seen in 2.3.0 or 2.4.0 on either Node (`16c4dc8`). In the
  run of this page, with the sort by name on, that slice reads 21.5 ms in 2.4.0 and 21.2 ms in
  2.3.0, ranges overlapping: no difference measurable. 2.2.0 read 42.6 ms, and did it in one task
  of 102 to 134 ms in 9 of the 21 processes.

### A `contains` filter looks a long text up by five of its characters first (#142)

A column whose sampled texts are longer than 15 characters on average looks a row's text up
first by its length and five of its characters, among the rows it has just read, and takes that
row's id only when the two texts are equal; otherwise the map decides, as before. Results are
exact.

- **Gain:** first keystroke over 100k rows of 50 texts, a string per row (commit `dd3ef91`, 31
  processes): 218 characters 13.4 ms (40.5 ms in 2.3.0, 28.8 ms in 2.2.0); 218 characters parsed
  from JSON 13.4 ms (38.1 and 27.6 ms); 18 characters 9.6 ms (12.7 and 12.9 ms); 56 characters
  6.7 ms (6.6 and 14.2 ms).
- **Cost:** where the rows of a text share one string, the first keystroke takes 7.5 ms against
  6.7 ms in 2.3.0 (2.2.0: 13.8 to 27.3 ms; `dd3ef91`). The next takes 2.24 to 2.28 ms against
  1.59 to 1.66 ms for 218 characters and 2.26 to 2.28 against 1.57 to 1.63 ms for 18 (2.2.0:
  13.80 and 5.18 ms; runs of 21 and 31 processes): 0.15 to 0.3 ms of that comes with this
  change, likely because the second keystroke compiles the filter loop again with the lookup
  inlined (about 0.1 ms longer; seen in V8's traces, not proven); the rest is the index of every
  row built again (#135, below). Over short texts (six cities) the run makes neither the lookup
  nor its 1,024 slots; the second keystroke there pays only #135's index built again (below).
  +139 to +159 B gzip; five size limits raised to the smallest step that fits, by owner decision
  (`dd3ef91`); making the lookup only for long texts changed the entries by -7 to +4 B.

### Search runs on ex-search 2.3.0

A searched column whose values repeat is scored from the byte it keeps per row, and its cells are
not read again after the first one-word query of a data array.

- **Gain** (commit `17c0bbc`, 11 processes, 100k rows, steady one-word keystroke): 4 columns of
  two- or three-word text with 18 distinct values each 42.2 ms (61.6 ms in 2.3.0); a column of
  distinct text, a status and a city 37.1 ms (46.1 ms); one column of one short word out of 300
  7.9 ms (15.8 ms).
- **Cost:** over 4 columns of about 3,300 distinct values each, 86.9 ms against 85.5 ms, and
  95.8 against 93.8 ms for a query with more hits (1 to 3 %, ranges overlapping; compared with
  2.3.0 only). Memory within 0.02 MB of 2.3.0. The in-place change described above.

### A filtered table keeps less memory; the 5 MB promise states its scope (#135)

The rows a filter lets through are kept in an array of their own size, and the index of every
row (4 bytes per row) is held weakly once a filter has removed rows, and built again when a filter
changes (commit `681145e`). A memory reading is now taken one task after the scenario's last step,
as a page is between two interactions, and the promise covers the combinations the budget test
enforces (spec §9.3, owner decision; commit `b0797f9`).

- **Gain:** at 100k rows, 0.38 MB less with any filter that removes rows, and a further 0.22 MB
  when the filters keep 41k rows (`681145e`). 27 scenarios are enforced, reading 1.51 to 4.61 MB,
  including a range filter with a sort by a text column of 100k distinct values and a one-word
  query (4.58 to 4.61 MB; 4.62 MB run alone), which 2.3.0 measured but did not enforce. See
  [Performance](how-to-use/performance.md#budgets).
- **Cost:** a `contains` keystroke that comes after a garbage collection builds the index of
  every row again first: about 0.4 ms (0.37 to 0.46) at 100k rows, measured against the same
  build with the index held as in 2.3.0 (21 processes, measured again for this page). The second
  keystroke takes 2.00 to 2.03 ms against 1.52 to 1.57 ms in 2.3.0 over six cities shared by the
  rows, and 2.05 to 2.10 ms against 1.51 to 1.61 ms over three statuses with a text of its own
  in each of the last 3,000 rows; accepted for 2.4.0, see "What is not better" above. Sort, re-sort after new data, a search keystroke with the
  sort on and a new range bound take as long as before at 100k and 500k rows (21 and 11
  processes, no difference measurable; `681145e`). +43 to +73 B gzip (`681145e`).
- **Outside the promise** (measured, not enforced; `b0797f9`): range and `contains` filters with
  a sort by a text column of 100k distinct values, 4.98 to 5.01 MB (10.21 MB in 2.2.0); the same
  with two text sort columns and a one-word query, 5.08 to 5.14 MB (10.69 MB; measured again for
  this page: 5.08 MB in each of 3 runs of the whole file, 5.13 to 5.14 MB with only the #135
  scenarios run). The mixed-case `contains` combinations were not
  measured again for 2.4.0: 6.38 and 7.47 MB in [What's new in 2.3](whats-new-in-2.3.md#not-held-to-the-budget-yet).

### Second `contains` keystroke (#143, open)

Tests only (commit `17f2779`): exactness of `contains` across the widths of its ids, and probe
shapes for #143. The second keystroke on a column of few texts still compiles the run's loop
again when the loop compiled inside the first one is gone by then. At 100k rows of three
statuses with a text of its own in each of the last 280 or 3,000 rows, the second keystroke
takes 1.68 and 2.05 ms (1.64 and 1.51 ms in 2.3.0, 3.51 and 3.39 ms in 2.2.0; 21 processes, one
keystroke 5 ms after the other, measured again for this page); the 3,000-row one pays the
index of every row built again (#135, above). In the case #143 reports, 2.3.0 measured 1.8 ms
against 1.2 ms in 2.2.0 ([What's new in 2.3](whats-new-in-2.3.md#what-you-may-notice)); 2.4.0
does not fix it.

### Docs (#144)

The package READMEs are shorter: their examples moved to the
[package references](README.md#package-reference), compiled and checked like every docs example. A test
checks that the See it work transcript of the four READMEs, and the diagram of the root README,
match a run of [`see-it-work.mjs`](examples/see-it-work.mjs). The 2.3.0 chart's data step is
committed ([`run-sort-name-probe.mjs`](eval-data/run-sort-name-probe.mjs)) and its PNGs weigh about 275 KB
instead of about 830 KB.

### Sizes

The size limits and the current size of every entry are in
[Performance](how-to-use/performance.md#budgets). This release adds +51 to +60 B (`16c4dc8`),
+43 to +73 B (`681145e`) and +139 to +159 B (`dd3ef91`) gzip to the entries with features, and
-7 to +4 B with the five-character lookup made only for long texts. The default preset
(`datakable` `createTable`) is 31,730 B, 14 B under its limit.

## The numbers

| Claim | Data | Setup |
| --- | --- | --- |
| Sort by two text columns, 500k rows (chart and #139 section) | [`eval-data/2.4.0-node22.jsonl`](eval-data/2.4.0-node22.jsonl) | 2026-12-13, Node 22.22.3, 21 processes per version run in turn, load average 2.9 to 4.8 |
| `contains` first keystroke (#142) | commit `dd3ef91` | Node 22, 31 processes |
| `contains` second keystroke (#142, #135, #143) | `node scripts/perf/compare.mjs scripts/perf/contains-keystroke.mjs 21 v220=<2.2.0> v230=<2.3.0> head=packages/datakable -- <shape> 5` (shapes `e280`, `e3000`, `j50`, `j50k`, `c6`, `d6`); the share of #135 from a build of 2.4.0 with the index of every row held as in 2.3.0 | 2026-12-13, Node 22.22.3, 21 processes per build run in turn, load average 3.9 to 5.7; the release review's runs of 21, 41 and 31 processes (load average 3.2 to 4.4); `c6` with 2.2.0, 21 processes (load average 2.9 to 3.1) |
| Sort by a number and a text column on Node 26 | `node scripts/perf/compare.mjs scripts/perf/sort-two-columns.mjs 21 v220=<2.2.0> v230=<2.3.0> head=packages/datakable -- 500000 6 mixed` | 2026-12-13, Node 26.13.0, 21 processes, load average 4.3 to 5.0 |
| Search keystrokes | commit `17c0bbc`, [Search](how-to-use/search.md#how-it-works) | Node 22, 11 processes |
| Memory (#135) | commits `681145e`, `b0797f9`; [`budgets/memory.budget.test.ts`](../budgets/memory.budget.test.ts) | Node 22, 5 runs of the file; the two combinations outside the promise, made live in a scratch copy, 3 runs of the file and 3 of the #135 scenarios alone (2026-12-13) |

The chart's data were taken with
`node scripts/perf/compare.mjs --out docs/eval-data/2.4.0-node22.jsonl scripts/perf/sort-two-columns.mjs 21 v220=<2.2.0> v230=<2.3.0> head=packages/datakable -- 500000 6 mixed`,
against `datakable`, `@datakable/core` and `@datakable/react` installed from npm at each version
and this repository's build of 2.4.0 (commit `b0797f9`). The spec
([`assets/sort-two-columns-2.4.json`](assets/sort-two-columns-2.4.json)) is written from the data
by [`eval-data/chart-2.4.0.mjs`](eval-data/chart-2.4.0.mjs), which names the drawing command. Not
measured for this page: Node 26 for the sort by two text columns (quoted from `16c4dc8`),
browsers, and memory of the sort (quoted from `16c4dc8`).

## See also

- [Performance](how-to-use/performance.md) — the budgets, every memory scenario and how the table
  meets them.
- [Sorting](how-to-use/sorting.md), [Column filters](how-to-use/column-filters.md) and
  [Search](how-to-use/search.md) — the features this release changed.
- [What's new in 2.3](whats-new-in-2.3.md) — the release before.
- [Documentation index](README.md)
