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
  names the other way takes 1.0 ms instead of 6.2 ms in 2.2.0.
- **Typing into a `contains` filter.** A column whose texts repeat matches each distinct text once
  per keystroke instead of each row, so the keystrokes after the first are faster than in 2.2.0.
  The first keystroke is faster too on the columns measured, except in the cases listed under
  [What you may notice](#what-you-may-notice).

## What keeps less memory

- **A sorted string column** keeps its collation ranks in 1, 2 or 4 bytes per row, by its number
  of distinct strings (8 bytes per row in 2.2.0), and no longer keeps an array of its distinct
  strings.
- **A `contains` filter over a column whose texts repeat** keeps an id per row (1, 2 or 4 bytes)
  into one folded (lower-case, NFC) string per distinct text, instead of a folded string per row:
  over 100k rows of six distinct texts the filter keeps 1.69 MB with its column's values, instead
  of 5.41 MB. A column of few distinct texts gets its ids within the first keystroke. Any other
  column answers its first keystroke from a folded string per row and gets its ids afterwards, in
  background work of the table between keystrokes (see
  [What you may notice](#what-you-may-notice)). So does a column that looks like one of few texts
  in the 1,024 cells the table samples and holds many: the keystroke first looks at 2,048 rows
  spread over the column, and with more than 512 distinct texts among them (one row in four)
  the column gives its ids up (7.0 ms against 9.8 ms in 2.2.0 when every sampled cell holds one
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
  keystroke's search and sort results: 0.63 MB at 82,535 hits over 100k rows.

## Held to the 5 MB budget

CI fails when a memory scenario keeps more than 5 MB at 100,000 rows, beyond the data itself
([Performance](how-to-use/performance.md#budgets) lists every scenario and its reading). 2.3.0
adds these scenarios over the zero-config 10-column table (strings, nullable numbers, booleans,
dates, arrays and nested objects):

| Scenario (100k rows) | Reading in 2.3.0 |
| --- | --- |
| Range filter, sort by a number column, two broad one-word keystrokes | 3.90 MB |
| Sort by a number column, two broad one-word keystrokes | 3.64 MB |
| The same table plus one 30-word text column, range filter, sort by a number column, two one-word keystrokes | 3.81 MB |
| Range filter and a `contains` filter over six cities, sort by a number column, two one-word keystrokes | 4.44 MB (7.86 MB in 2.2.0) |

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
| Range filter, sort by a string column of 100k distinct values, a one-word query | 5.03 MB | 6.37 MB |
| Range and `contains` filters, the same sort, two keystrokes | 5.60 MB | 10.29 MB |
| Range and `contains` filters, a sort by two string columns, a one-word query | 5.67 MB | 10.73 MB |
| A `contains` filter over 40,000 distinct mixed-case texts, a range filter, a sort by a number column, two keystrokes | 6.38 MB | 8.24 MB |
| The same over 65,000 distinct mixed-case texts | 7.47 MB | 8.14 MB |
| A `contains` filter over six cities and one over 100k distinct e-mail addresses, the same steps | 5.38 MB | 8.40 MB |

The first three are budget scenarios that are measured but not enforced; the others are measured
the same way in a script of their own ([Performance](how-to-use/performance.md#budgets) gives the
method). If your table is in one of these cases and memory matters, sort by a number column, or
move the work to the server ([Server mode](how-to-use/server-mode.md)).

## What you may notice

- **Background work after a `contains` keystroke.** For a column that does not have its ids yet,
  the table makes them after the keystroke: the work starts 32 ms later and runs between other
  tasks in slices of 8 ms (over 100k rows of 20,000 texts, 3 slices and 11.2 ms in all). It
  changes no result: a keystroke that arrives first is answered from the folded strings. It stops
  when the filter is cleared or replaced, when the data changes and at `destroy()`. Until the ids
  replace the strings, both are kept for a moment: one filter over 100k rows of 40,000 texts holds
  8.12 MB then, and 3.16 MB once the ids are made (the strings alone: 5.74 MB). That moment grows
  with the rows: at 500,000 rows of 25,000 to 200,000 texts a filter held about 23 MB more then
  than afterwards. The work also runs
  in Node, on timers that keep no process alive; a table that `useDataTable` or `<DataTable />`
  renders on the server starts none, so a server render leaves no timer behind. A test that
  asserts there is no pending timer after a `contains` keystroke will see one. The work calls
  none of your code; if it ever throws (a bug in DataKable, or an allocation that fails), the
  column keeps its folded strings, no result changes, and development reports it once per table
  as [`DK_INTERNAL`](how-to-fix/errors.md#dk_internal).
- **Cases where a `contains` keystroke is not faster than in 2.2.0:**
  - the first keystroke over a few texts when each row holds a string of its own (built per row,
    or parsed from JSON): about as long as in 2.2.0 for short texts (six values parsed from JSON
    over 100k rows: 7.2 ms, 7.0 ms in 2.2.0), and slower for longer ones. Over 100k rows of 50
    texts built per row it is 9 % slower for texts of 18 characters (9.6 ms against 8.8 ms), 11 %
    for 56 characters (16.2 ms against 14.6 ms), and 40.2 ms against 26.2 ms for 218 characters
    (34.1 ms against 24.6 ms parsed from JSON). The next keystrokes are faster (0.3 ms against
    4.6 ms for the 218-character texts). Tracked for a later release;
  - the second keystroke over a column whose rare texts, a few hundred each held by one row, sit
    in its last rows next to a few frequent texts (about the last 256 to 340 of 100k rows): the
    cells the table samples read only two or three of them, so the ids start at 1 byte and are
    widened midway, and that keystroke takes 1.8 ms against 1.2 ms in 2.2.0 (the first and third
    are faster). Tracked for a later release;
  - a filter typed back after a garbage collection folds its column again, because a cleared
    filter now lets go of its folded cells: 4.0 ms for 100k distinct texts, where 2.2.0 kept them
    and took 1.2 ms, and 2.2 ms for six cities (2.1 ms in 2.2.0). Typed back before a collection,
    it finds them: 0.7 ms for those 100k texts;
  - a filter emptied (`''`) and typed back after a collection: 4.0 ms for 100k distinct texts,
    2.9 ms in 2.2.0.
- **A sort by two string columns at 500,000 rows** runs as one task over the 50 ms budget, as in
  2.2.0: 62.7 ms (71.6 ms in 2.2.0) on Node 22. On Node 26 it is slower than in 2.2.0 (102.0 ms
  against 82.5 ms) and is tracked for a later release; see
  [Performance](how-to-use/performance.md#budgets).

## The numbers

Measured on Node 22 (the Node of CI), on the built packages in production mode, 100,000 rows,
medians of fresh processes.

**Search**, a steady one-word keystroke compared with datakable 2.1.1, the release before the
word index:

| Searched columns (100k rows) | Faster than 2.1.1 by |
| --- | --- |
| One column of short values | about 44 % |
| 4 columns of two- or three-word text from a 400-word vocabulary | about 47 % |
| 4 such columns from 9 words (values that repeat) | about 36 % |
| One column of distinct 30-word cells / 100-word cells | about 53 % / 54 % |

The first one-word query takes 11–23 % less than in 2.1.1 on the 4-column text, and 10 % less on
one column of short values. A query with spaces over the 4 columns is about 40 % faster than in
2.1.1. More on what search keeps and why in
[Search](how-to-use/search.md#how-it-works).

**Sorting and `contains`**, 9 fresh processes per version, with the table in the browser phase:

| Step (100k rows) | 2.3.0 | 2.2.0 |
| --- | --- | --- |
| Re-sort a sorted column of 100k distinct names the other way | 1.0 ms | 6.2 ms |
| `contains` over six cities, first / next keystroke | 4.3 / 1.1 ms | 9.0 / 2.4 ms |
| `contains` over 20,000 texts parsed from JSON, first / next keystroke | 4.7 / 2.4 ms | 7.3 / 3.2 ms |
| `contains` over 100k distinct e-mail addresses, first keystroke | 7.4 ms | 10.0 ms |
| `contains` over distinct texts parsed from JSON, 1 % of the rows holding one text, first keystroke | 5.1 ms | 7.5 ms |
| `contains` with half of the rows holding "N/A", first keystroke | 4.9 ms | 6.8 ms |

**Memory**, what the table keeps beyond the data: the budget scenarios and #135 combinations in
the tables above; one `contains` filter over six distinct texts (1.69 MB, 5.41 MB in 2.2.0) and
over a column with half of the rows holding "N/A" (3.68 MB, 4.99 MB in 2.2.0); and the 0.63 MB
that each broad keystroke after the first kept in 2.2.0 with a sort active (82,535 hits over 100k
rows).

## See also

- [Performance](how-to-use/performance.md) — the budgets, every memory scenario and how the table
  meets them.
- [Search](how-to-use/search.md), [Sorting](how-to-use/sorting.md) and
  [Column filters](how-to-use/column-filters.md) — the features this release changed.
- [Memory and speed with many rows](how-to-fix/large-data.md) — troubleshooting.
- [Documentation index](README.md)
