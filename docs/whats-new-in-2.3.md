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
  ranks. A sort by one such column now counts the ranks where they are, so sorting it the other
  way, or again after a filter changes, is faster than in 2.2.0.
- **Typing into a `contains` filter.** A column whose texts repeat matches each distinct text once
  per keystroke instead of each row, so the keystrokes after the first are faster than in 2.2.0.

## What keeps less memory

- **A sorted string column** keeps its collation ranks in 1, 2 or 4 bytes per row, by its number
  of distinct strings (8 bytes per row in 2.2.0), and no longer keeps an array of its distinct
  strings.
- **A `contains` filter over a column whose texts repeat** keeps an id per row (1, 2 or 4 bytes)
  into one folded (lower-case, NFC) string per distinct text, instead of a folded string per row.
  A column of few distinct texts gets its ids within the first keystroke. Any other column answers
  its first keystroke from a folded string per row and gets its ids afterwards, in background work
  of the table between keystrokes (see [What you may notice](#what-you-may-notice)). A column
  where more than about three quarters of the rows hold a text of their own (e-mail addresses,
  names) keeps a folded string per row, as in 2.2.0.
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
| Sort by a number column, two broad one-word keystrokes | 3.63 MB |
| The same table plus one 30-word text column, range filter, sort by a number column, two one-word keystrokes | 3.79 MB |

The readings are now taken with warm code: each scenario runs five times on its own data first,
so a reading is what the table keeps and does not depend on which scenarios ran before it.

## Not held to the budget yet

Issue [#135](https://github.com/Ink01101011/datakable/issues/135) stays open for two kinds of
combination, at 100,000 rows. Both kept more than 5 MB in 2.2.0 as well, and still do:

- **A sort by a string column of many distinct values, together with a filter and a query.**
  Three such combinations are written as budget scenarios that are measured but not enforced.
- **A `contains` filter over a column of many distinct mixed-case texts, together with a query and
  a sort.** Each distinct folded text is then a string of its own.

[Performance](how-to-use/performance.md#budgets) gives the measured readings of each. If your
table is in one of these cases and memory matters, sort by a number column, or move the work to
the server ([Server mode](how-to-use/server-mode.md)).

## What you may notice

- **Background work after a `contains` keystroke.** For a column that does not have its ids yet,
  the table makes them shortly after the keystroke, in short slices between other tasks. The work
  changes no result: a keystroke that arrives first is answered from the folded strings. It stops
  when the filter is cleared or replaced, when the data changes and at `destroy()`. A table that
  `useDataTable` or `<DataTable />` renders on the server starts none, so a server render leaves
  no timer behind. A test that counts pending timers can see one after a `contains` keystroke.
- **A `contains` filter typed back after a garbage collection** folds its column again, because a
  cleared filter now lets go of its folded cells. That one keystroke is slower than in 2.2.0,
  which kept them. Typed back before a collection, the filter finds them and folds nothing.

## The numbers

Measured on the built packages in production mode, 100,000 rows.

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
faster than in 2.1.1. More on what search keeps and why in [Search](how-to-use/search.md#how-it-works).

**Memory**, what the table keeps beyond the data: the three new budget scenarios above (3.88,
3.63 and 3.79 MB), and the 0.65 MB that each broad keystroke after the first kept in 2.2.0 with
a sort active (82,535 hits over 100k rows).

## See also

- [Performance](how-to-use/performance.md) — the budgets, every memory scenario and how the table
  meets them.
- [Search](how-to-use/search.md), [Sorting](how-to-use/sorting.md) and
  [Column filters](how-to-use/column-filters.md) — the features this release changed.
- [Memory and speed with many rows](how-to-fix/large-data.md) — troubleshooting.
- [Documentation index](README.md)
