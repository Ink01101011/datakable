# What's new in 2.3

DataKable 2.3.0 makes search keystrokes faster, makes string sorts and `contains` filters keep
less memory, and holds more combinations of filters, sorts and searches to the 5 MB memory budget
at 100,000 rows. This page says what changed for you, what you need to do, and what is still not
held to the budget. The full list of changes is in the
[changelog](../packages/datakable/CHANGELOG.md).

## What you need to do

Nothing. 2.3.0 is a minor release: there is no API change and no breaking change, every option
keeps its default, and the table returns the same rows in the same order as 2.2.0. Upgrade the
packages you use:

```sh
npm install datakable@2.3.0
```

`datakable`, `@datakable/core` and `@datakable/react` are released together with one version, so
upgrade all of the ones you have installed.

## What gets faster

- **Search keystrokes.** Search now runs on ex-search 2.2.0. A searched column whose values repeat
  (a status, a city, a category) is scored once per distinct value instead of once per row, and
  fuzzy matching is faster. A steady one-word keystroke is faster than in 2.2.0 and 2.1.1
  ([the numbers](#the-numbers)). The results are the same rows in the same order as before: the
  upgrade is tested against search results recorded with the previous ex-search (2.1.1).
- **Re-sorting a string column.** From 10,000 rows a string column is sorted by its collation
  ranks. A sort by one such column now counts the ranks where they are: sorting 100k distinct
  names the other way takes 1.0 ms instead of 4.5 ms in 2.2.0.
- **Typing into a `contains` filter.** A column whose texts repeat matches each distinct text once
  per keystroke instead of each row, so the keystrokes after the first are faster than in 2.2.0.
  The first keystroke is faster too on the columns measured, except in the two cases listed
  under [What you may notice](#what-you-may-notice).

## What keeps less memory

- **A sorted string column** keeps its collation ranks in 1, 2 or 4 bytes per row, by its number
  of distinct strings (8 bytes per row in 2.2.0), and no longer keeps an array of its distinct
  strings.
- **A `contains` filter over a column whose texts repeat** keeps an id per row (1, 2 or 4 bytes)
  into one folded (lower-case, NFC) string per distinct text, instead of a folded string per row:
  over 100k rows of six distinct texts the filter keeps 1.69 MB with its column's values, instead
  of 5.40 MB. A column of few distinct texts gets its ids within the first keystroke. Any other
  column answers its first keystroke from a folded string per row and gets its ids afterwards, in
  background work of the table between keystrokes (see
  [What you may notice](#what-you-may-notice)). So does a column that looks like one of few texts
  in the 1,024 cells the table samples and holds many: the keystroke first looks at 2,048 rows
  spread over the column, and with more than 512 distinct texts among them (one row in four)
  the column gives its ids up (7.6 ms against 9.2 ms in 2.2.0 when every sampled cell holds one
  text and the other 99,000 cells are distinct). A column where more than about three quarters of
  the rows hold a text of their own (e-mail addresses, names) keeps a folded string per row, as in
  2.2.0. The table estimates this from 1,024 sampled cells, so some columns from about half of
  the rows distinct keep their strings too: 5 % of random columns at 51 % distinct, 42 % at 70 %
  ([Performance](how-to-use/performance.md#budgets)).
- **A `contains` filter that is cleared**, or replaced by another kind of filter, now lets go of
  its folded cells: the next full garbage collection frees them. In 2.2.0 they stayed as long as
  the data.
- **Search and sort work that has finished** no longer keeps the pipeline run that started it.
  With a sort active, each broad one-word keystroke after the first used to keep the previous
  keystroke's search and sort results: 0.65 MB at 82,535 hits over 100k rows.

## Held to the 5 MB budget

CI fails when a memory scenario keeps more than 5 MB at 100,000 rows, beyond the data itself
([Performance](how-to-use/performance.md#budgets) lists every scenario and its reading). 2.3.0
adds these scenarios over the zero-config 10-column table (strings, nullable numbers, booleans,
dates, arrays and nested objects):

| Scenario (100k rows) | Reading in 2.3.0 |
| --- | --- |
| Range filter, sort by a number column, two broad one-word keystrokes | 3.88 MB |
| Sort by a number column, two broad one-word keystrokes | 3.61 MB |
| The same table plus one 30-word text column, range filter, sort by a number column, two one-word keystrokes | 3.78 MB |
| Range filter and a `contains` filter over six cities, sort by a number column, two one-word keystrokes | 4.41 MB (7.86 MB in 2.2.0) |

The readings are now taken with warm code: each scenario runs five times on its own data first,
so a reading is what the table keeps and does not depend on which scenarios ran before it.

## Not held to the budget yet

Issue [#135](https://github.com/Ink01101011/datakable/issues/135) stays open for two kinds of
combination over the zero-config 10-column table, at 100,000 rows: a sort by a string column of
many distinct values together with a filter and a query, and a `contains` filter over a column of
many distinct mixed-case texts together with a query and a sort. They kept more than 5 MB in
2.2.0 and still do, with less memory than in 2.2.0:

| Combination (100k rows) | 2.3.0 | 2.2.0 |
| --- | --- | --- |
| Range filter, sort by a string column of 100k distinct values, a one-word query | 5.01 MB | 6.35 MB |
| Range and `contains` filters, the same sort, two keystrokes | 5.55 MB | 10.28 MB |
| Range and `contains` filters, a sort by two string columns, a one-word query | 5.65 MB | 10.72 MB |
| A `contains` filter over 40,000 distinct mixed-case texts, a range filter, a sort by a number column, two keystrokes | 6.34 MB | 8.28 MB |
| The same over 65,000 distinct mixed-case texts | 7.43 MB | 8.13 MB |
| A `contains` filter over six cities and one over 100k distinct e-mail addresses, the same steps | 5.31 MB | 8.33 MB |

The first three are budget scenarios that are measured but not enforced; the others are measured
the same way in a script of their own ([Performance](how-to-use/performance.md#budgets) gives the
method). If your table is in one of these cases and memory matters, sort by a number column, or
move the work to the server ([Server mode](how-to-use/server-mode.md)).

## What you may notice

- **Background work after a `contains` keystroke.** For a column that does not have its ids yet,
  the table makes them after the keystroke: the work starts 32 ms later and runs between other
  tasks in slices of 8 ms (over 100k rows of 20,000 texts, 2 slices and 10.0 ms in all). It
  changes no result: a keystroke that arrives first is answered from the folded strings. It stops
  when the filter is cleared or replaced, when the data changes and at `destroy()`. Until the ids
  replace the strings, both are kept for a moment: one filter over 100k rows of 40,000 texts holds
  6.61 MB then, and 1.64 MB once the ids are made (the strings alone: 5.73 MB). That moment grows
  with the rows: at 500,000 rows of 25,000 to 200,000 texts a filter held about 24–35 MB more then
  than afterwards. The work also runs
  in Node, on timers that keep no process alive; a table that `useDataTable` or `<DataTable />`
  renders on the server starts none, so a server render leaves no timer behind. A test that
  asserts there is no pending timer after a `contains` keystroke will see one. The work calls
  none of your code; if it ever throws (a bug in DataKable, or an allocation that fails), the
  column keeps its folded strings, no result changes, and development reports it once per table
  as [`DK_INTERNAL`](how-to-fix/errors.md#dk_internal).
- **Two cases where a `contains` keystroke is not faster than in 2.2.0:**
  - the first keystroke over a few values when each row holds a string of its own, as rows parsed
    from JSON do: 6.2 ms for six values over 100k rows, as in 2.2.0;
  - a filter typed back after a garbage collection folds its column again, because a cleared
    filter now lets go of its folded cells: 3.9 ms for 100k distinct texts, where 2.2.0 kept them
    and took 1.0 ms. Typed back before a collection, it finds them and takes 0.7 ms.
- **A sort by two string columns at 500,000 rows** is slower than in 2.2.0 (one task of 102.1 ms
  against 84.3 ms), and is tracked for a later release; see
  [Performance](how-to-use/performance.md#budgets).

## The numbers

Measured on the built packages in production mode, 100,000 rows, medians of fresh processes.

**Search**, a steady one-word keystroke compared with datakable 2.1.1, the release before the
word index:

| Searched columns (100k rows) | Faster than 2.1.1 by |
| --- | --- |
| One column of short values | about 46 % |
| 4 columns of two- or three-word text from a 400-word vocabulary | about 36 % |
| 4 such columns from 9 words (values that repeat) | about 50 % |
| One column of distinct 30-word cells / 100-word cells | about 46 % / 42 % |

The first one-word query takes 15–16 % less than in 2.1.1 on the 4-column text, and about as long
as in 2.1.1 on one column of short values. A query with spaces over the 4 columns is about 30 %
faster than in 2.1.1. More on what search keeps and why in
[Search](how-to-use/search.md#how-it-works).

**Sorting and `contains`**, 9 fresh processes per version, with the table in the browser phase:

| Step (100k rows) | 2.3.0 | 2.2.0 |
| --- | --- | --- |
| Re-sort a sorted column of 100k distinct names the other way | 1.0 ms | 4.5 ms |
| `contains` over six cities, first / next keystroke | 3.4 / 0.6 ms | 8.6 / 1.9 ms |
| `contains` over 20,000 texts parsed from JSON, first / next keystroke | 4.8 / 0.8 ms | 6.9 / 1.4 ms |
| `contains` over 100k distinct e-mail addresses, first keystroke | 7.7 ms | 10.6 ms |
| `contains` over distinct texts parsed from JSON, 1 % of the rows holding one text, first keystroke | 5.3 ms | 6.7 ms |
| `contains` with half of the rows holding "N/A", first keystroke | 4.2 ms | 6.4 ms |

**Memory**, what the table keeps beyond the data: the budget scenarios and #135 combinations in
the tables above; one `contains` filter over six distinct texts (1.69 MB, 5.40 MB in 2.2.0) and
over a column with half of the rows holding "N/A" (2.93 MB, 4.99 MB in 2.2.0); and the 0.65 MB
that each broad keystroke after the first kept in 2.2.0 with a sort active (82,535 hits over 100k
rows).

## See also

- [Performance](how-to-use/performance.md) — the budgets, every memory scenario and how the table
  meets them.
- [Search](how-to-use/search.md), [Sorting](how-to-use/sorting.md) and
  [Column filters](how-to-use/column-filters.md) — the features this release changed.
- [Memory and speed with many rows](how-to-fix/large-data.md) — troubleshooting.
- [Documentation index](README.md)
