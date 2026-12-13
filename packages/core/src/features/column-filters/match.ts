import type { ColumnValues } from '../../pipeline/types'
import { FILTER_KINDS } from './codes'

/** Result of testing one value: a match, no match, or a value of the wrong type (non-match). */
export const NO = 0
export const MATCH = 1
export const BAD = 2
export type Outcome = typeof NO | typeof MATCH | typeof BAD

/**
 * Tests one non-nullish value. `r` is the row index when the value is the whole cell, `-1` for an
 * element of an array cell (per-row caches apply to whole cells only).
 */
export type Test = (value: unknown, r: number) => Outcome

/** A runtime filter, as read from state (runtime JSON ignores the types). */
export interface RawFilter {
  readonly type?: unknown
  readonly value?: unknown
  readonly fn?: unknown
}

export type Compiled =
  /** Inactive: the step skips it. */
  | { readonly kind: 'off'; readonly keep?: unknown }
  /** A value test with what it accepts (for `DK_FILTER_TYPE_MISMATCH`). */
  | {
      readonly kind: 'test'
      readonly test: Test
      readonly expected: string
      /** `contains`, also when off: what the feature holds until its next run (folded cells). */
      readonly keep?: unknown
      /**
       * `contains`, asked after the run: background work for the table to start
       * ({@link toIds}), if any. (A function, not an accessor: an object with a getter cost the
       * first keystroke of a column of rare texts first 0.5 to 0.7 ms at 100k rows, R8 U2.)
       */
      readonly later?: () => (() => Iterator<unknown, unknown, undefined>) | undefined
      /**
       * `contains`: filters `rows[0..n)` into `out` itself and returns the count. A cell that is
       * not a string goes to `other` (true: it matches).
       */
      readonly run?: (
        rows: Uint32Array,
        n: number,
        out: Uint32Array,
        other: (v: unknown, r: number) => boolean,
      ) => number
    }
  | {
      readonly kind: 'custom'
      readonly fn: (v: unknown, fv: unknown, row: unknown) => unknown
      readonly value: unknown
    }
  /** Malformed filter value: matches nothing; reported once with `source: 'filter'`. */
  | {
      readonly kind: 'bad'
      readonly filter: string
      readonly expected: string
      readonly received: string
    }

const OFF: Compiled = { kind: 'off' }

/** A short type name for diagnostics: `null`, `array`, `Date`, else `typeof`. Never a value. */
export const typeName = (v: unknown): string =>
  v === null ? 'null' : Array.isArray(v) ? 'array' : v instanceof Date ? 'Date' : typeof v

/** `undefined`, `null` and `''` leave a filter (or a range bound) inactive (§6.1). */
const empty = (v: unknown) => v === undefined || v === null || v === ''

/** A UTF-16 code unit from U+0300: below it, every string is already in NFC. */
const MARKS = /[\u0300-\uffff]/

/**
 * Case-insensitive, NFC-normalised form for `contains` (Thai combining marks compare correctly).
 * `normalize` is skipped where it cannot change the string (it took half the time of a fold).
 */
export const fold = (s: string) => {
  const l = s.toLowerCase()
  return MARKS.test(l) ? l.normalize('NFC') : l
}

type Ids = Uint8Array | Uint16Array | Uint32Array

/**
 * The folded cells of one column (`contains`), in one of two shapes:
 * - `ids` set: `ids[r]` is the id of row `r`'s text (0: not folded yet; 1, 2 or 4 bytes per row
 *   by their number) and `texts[id]` its folded string, one per distinct text. A keystroke
 *   matches each distinct text once and reads its id per row;
 * - `ids` undefined: `texts[r]` is row `r`'s folded string.
 *
 * A column of few texts gets ids at once ({@link begin}). Any other column answers with a
 * string per row first, which is what a keystroke over cells not folded yet does fastest, and
 * gets its ids from those strings afterwards, between keystrokes ({@link toIds}). So does a
 * column that {@link begin} misread as one of few texts, from the run that finds out
 * ({@link atOnce}).
 */
interface Folds {
  ids?: Ids | undefined
  texts: (string | undefined)[]
  /** With ids: every row has been read (each string cell has its id), by a run or by {@link toIds}. */
  all?: boolean
  /** With ids made at once: the sampled texts are long ({@link begin}), see {@link byIds}. */
  long?: boolean
  /**
   * A string per row: the ids in the making ({@link toIds}: the cells up to row `r` in the
   * shape with ids, and the id of each text met so far in `seen`), `0` when the column keeps
   * its strings (too many distinct texts for ids to pay).
   */
  to?: (Folds & { seen: Map<string, number>; r: number }) | 0 | undefined
}

/** One byte per row up to 255 texts, two up to 65,535 (or from the start, {@link begin}). */
const wide = (ids: Ids, id: number): Ids =>
  id === 256 && ids.BYTES_PER_ELEMENT === 1
    ? new Uint16Array(ids)
    : id === 65_536
      ? new Uint32Array(ids)
      : ids

/**
 * Folded cells per column-values array: the column cache returns the same array for the same data
 * and column, so typing into a `contains` filter folds each cell once.
 *
 * Held weakly here; the feature holds those of the filters of its last run (`Compiled.keep`). So
 * a filter that is cleared or replaced lets go of them: the next full garbage collection frees
 * them (R2 N5: a cleared filter kept them), and a filter typed back before that finds them (R3
 * M4: folding 100k distinct texts again took 7.5 ms, six cities 2.6 ms). A filter whose value is
 * empty keeps the ids and their strings (at most 4 bytes per row), not strings per row (8 bytes
 * per row and the strings).
 */
const folded = new WeakMap<ColumnValues, WeakRef<Folds>>()

const isNaNValue = (v: unknown) => typeof v === 'number' && Number.isNaN(v)

const bad = (filter: string, expected: string, received: unknown): Compiled => ({
  kind: 'bad',
  filter,
  expected,
  // `number(NaN)`, as `describeValue` names it: "a number, expects a number" would read as a bug.
  received: isNaNValue(received) ? 'number(NaN)' : typeName(received),
})

function equals(fv: unknown): Compiled {
  if (empty(fv)) return OFF
  if (fv instanceof Date) {
    const t = fv.getTime()
    return {
      kind: 'test',
      expected: 'Date',
      test: (e) => (e instanceof Date ? (e.getTime() === t ? MATCH : NO) : BAD),
    }
  }
  // NaN equals nothing (`NaN !== NaN`): reported, not a silent empty table (#91).
  if (isNaNValue(fv)) return bad('equals', 'not-nan', fv)
  const type = typeof fv
  if (type === 'object' || type === 'function' || type === 'symbol') {
    return bad('equals', 'prim-or-date', fv)
  }
  return {
    kind: 'test',
    expected: type,
    test: (e) => (typeof e === type ? (e === fv ? MATCH : NO) : BAD),
  }
}

/** Cells {@link begin} reads. */
const SAMPLE = 1024

/** A column gets ids at once when {@link begin} reads at most this many texts. */
const FEW = 64

/**
 * Ids are made ({@link toIds}) while a column's distinct texts are at most this share of its
 * rows. Beyond, a later keystroke over ids is no faster than over a string per row (at 100k
 * rows of texts drawn at random, 67 to 73 % of them distinct: 1.5-1.6 ms against 1.3-1.5).
 */
const MOST = 0.75

/**
 * Reads {@link SAMPLE} cells of `values` at pseudo-random rows (MINSTD, a fixed seed: evenly or
 * golden-ratio spaced rows step in phase with a periodic column and see no repeat; a text read
 * again at the row it was first read at is no repeat) and returns the shape that the column's
 * folded cells start in ({@link Folds}):
 * - `1` or `2`, at most {@link FEW} texts read: ids at once (their lookups are few and cheap; a
 *   run that finds many texts all the same gives the ids up, {@link atOnce}), of two bytes when
 *   the texts read once stand for more than 255 texts in the column (as the estimate below, each
 *   rare row a text of its own), else of one. (FIX10: widened from one byte to two in the run,
 *   at the column's 256th text, the run's compiled loop was thrown away on Node 22 and compiled
 *   again by the next keystroke: 100k rows, 3,000 texts of their own in the last rows, 2.0 ms
 *   against 1.2 to 1.45 in 2.2.0. A column of a few hundred rare texts that the sample reads
 *   once each keeps a byte per row more than its texts need.) `3` and `4` are `1` and `2` for
 *   texts of more than {@link LONG} characters on average among the cells read (#142).
 * - else a string per row, with the text read most often if it holds at least an eighth of the
 *   cells (its rows then share one string; finding them is a pass over the column, 0.7 to
 *   1.5 ms at 100k rows, which a rarer text does not repay in folds saved) and whether the
 *   column looks mostly distinct. If not, its ids are made afterwards ({@link toIds}); if so,
 *   no work is started (100k e-mail addresses with a placeholder in 5 % of the rows, counted
 *   up to 75,000 texts only to give up, answered the third keystroke in 1.26 ms instead of
 *   1.07).
 *
 * "Mostly distinct" is an estimate of the distinct texts of the whole column. The cells whose
 * text the sample read once stand for the rows of rare texts; the texts it read exactly twice
 * tell how many rare texts there are, as in Chao's estimator: about `once² / (2 * twice)`, each
 * rare row holding one of them at random. No text read twice means that the rare ones are all
 * different. Read too high, a column keeps its strings (as in 2.2.0); read too low (frequent
 * values among distinct ones fill the "twice" count), it is counted exactly by {@link toIds}:
 * the estimate decides no keystroke's speed.
 */
function begin(values: ColumnValues): 1 | 2 | 3 | 4 | [top: string | undefined, distinct: boolean] {
  const n = values.length
  /** Per text: the row it was read at (once), or minus the number of rows (-2, -3, ...). */
  const at = new Map<string, number>()
  let x = 1
  let cells = 0
  let top: string | undefined
  let most = 0
  let chars = 0
  for (let i = 0; i < SAMPLE; i++) {
    x = (x * 48_271) % 2_147_483_647
    const r = x % n
    const v = values[r]
    if (typeof v === 'string') {
      const p = at.get(v)
      if (p !== r) {
        cells++
        chars += v.length
        const c = p === undefined ? r : p < 0 ? p - 1 : -2
        at.set(v, c)
        if (c < most) {
          most = c
          top = v
        }
      }
    }
  }
  let once = 0
  let twice = 0
  for (const c of at.values()) {
    if (c >= 0) once++
    else if (c > -3) twice++
  }
  if (at.size <= FEW)
    return (((n * once) / cells + at.size - once > 255 ? 2 : 1) + (chars > LONG * cells ? 2 : 0)) as
      | 1
      | 2
      | 3
      | 4
  // The rows of rare texts, and how many texts they hold.
  const rare = (n * once) / cells
  const pool = (once * once) / (2 * twice)
  return [
    most * -8 < cells ? undefined : top,
    (twice ? pool * (1 - Math.exp(-rare / pool)) : rare) > MOST * n,
  ]
}

/** Rows that {@link toIds} gives their ids between two looks at the clock. */
const STEP = 8192

type Run = NonNullable<Extract<Compiled, { kind: 'test' }>['run']>

/**
 * Before a run over a column with ids that may meet rows without one, {@link atOnce} looks at
 * {@link FIRST} of its rows, 32 blocks of 64 spread over the run: more than {@link BAIL}
 * distinct texts among those without an id (one row in four), and the column gives its ids up.
 * The sample
 * ({@link begin}) misread it, and a lookup and a new id per row cost more than a string per row
 * (R6 S1). Up to 512 texts (8 × {@link FEW}) a column keeps its ids whatever the order of its
 * rows. One row in four is four times what the sample allows (64 texts in 1,024 cells): a
 * column of a few frequent values with rare texts in 3 to 5 % of its rows keeps its ids, with
 * which its keystrokes are faster (three values and 3,031 rare texts over 100k rows parsed from
 * JSON: 3.9, 0.5 and 0.4 ms; given up at 256 ids and made afterwards, 5.6, 0.9 and 0.5 ms).
 * Spread, not the first rows (R7 T1): rare texts that sit together, as in data sorted with the
 * free-text rows first, are about as many among the rows looked at as in the run, so where they
 * sit does not decide (they were all the first rows of such a column, which gave its ids up),
 * and a column whose first rows repeat one text is not taken for one of few texts (R7 T2). In
 * blocks of rows next to each other: single rows evenly spaced stepped in phase with a column
 * whose every 50th row is a text of its own (at 102,400 rows), saw only those and gave the ids
 * up; and single rows at pseudo-random positions cost the first keystroke more than blocks do
 * (100k rows, 3,000 texts of their own in the middle rows, the others one of two texts built
 * per row: 6.45 ms, against 5.91 in blocks and 5.88 with no look, the ids kept each time).
 */
const FIRST = 2048
const BAIL = 512

/**
 * Texts longer than this on average (in the sample) are looked up by {@link byIds}'s `find`
 * first: by their length and five of their characters, in {@link SLOTS} slots that each keep the
 * last row read there, that row's id taken only when its text is equal (`===`), else the `Map`.
 * A `Map` lookup reads the whole text of a string that V8 12.4 has not internalized (#142: 100k
 * rows of 50 texts of 218 characters, a string per row, first keystroke 40.5 ms with the `Map`
 * alone, 13.4 ms with `find`, 28.8 ms in 2.2.0; rows that share one string per text pay `find`
 * on top of a cheap `Map` lookup, 7.5 ms against 6.7; Node 22, medians of 31 processes).
 */
const LONG = 15
const SLOTS = 1024

/** {@link byIds}'s `find`, made only for a column of long texts ({@link LONG}). */
const finder = (values: ColumnValues) => {
  const at = new Uint32Array(SLOTS)
  return (v: string, r: number, ids: Ids) => {
    const l = v.length
    const q = l >> 2
    const h =
      (((((l * 31 + v.charCodeAt(0)) * 31 + v.charCodeAt(q)) * 31 + v.charCodeAt(l >> 1)) * 31 +
        v.charCodeAt(l - 1 - q)) *
        31 +
        v.charCodeAt(l - 1)) &
      (SLOTS - 1)
    const p = at[h] as number
    at[h] = r
    return values[p] === v && (ids[p] as number)
  }
}

/** The run of a `contains` filter over a column with a string per row ({@link Folds}). */
const byRow =
  (texts: (string | undefined)[], values: ColumnValues, needle: string): Run =>
  (rows, n, out, other) => {
    let k = 0
    for (let i = 0; i < n; i++) {
      const r = rows[i] as number
      let s = texts[r]
      if (s === undefined) {
        const v = values[r]
        if (typeof v !== 'string') {
          if (other(v, r)) out[k++] = r
          continue
        }
        texts[r] = s = fold(v)
      }
      if (s.includes(needle)) out[k++] = r
    }
    return k
  }

/**
 * The run of a `contains` filter over a column with ids ({@link Folds}): `seen` maps the cell
 * texts that this run (or, for {@link toIds}, this job) has given an id; `pre` are strings
 * already folded per row, to take instead of folding again.
 *
 * (R6 S1: this loop is as it was, and a run calls it once. A count of the ids it makes and
 * one test of it, in the loop, cost the later keystrokes of a column whose ids come from
 * {@link toIds} 0.13 ms each over 100k rows of 20,000 texts, 0.84 and 1.18 ms against 0.69
 * and 1.02. The whole of what a run does when it gives up, in the loop or after it in this
 * function, cost the first keystroke 0.4 to 0.8 ms on columns that give nothing up, six cities
 * 4.1 ms against 3.7. Two calls per run, 4,096 rows and then the others, cost a filter over
 * six cities typed back after a collection 1.2 ms, 2.76 against 1.56.)
 */
const byIds =
  (
    f: Folds,
    values: ColumnValues,
    needle: string,
    seen: Map<string, number>,
    pre?: (string | undefined)[],
  ): Run =>
  (rows, n, out, other) => {
    const texts = f.texts
    let ids = f.ids as Ids
    /** Per id, this needle: 1 no match, 2 match (0: not tested yet). */
    const hit = new Uint8Array(values.length + 1)
    const find = f.long ? finder(values) : undefined
    let k = 0
    for (let i = 0; i < n; i++) {
      const r = rows[i] as number
      let id = ids[r] as number
      if (!id) {
        const v = values[r]
        if (typeof v !== 'string') {
          if (other(v, r)) out[k++] = r
          continue
        }
        // (A Map key becomes an internalized string in V8: the cell text, never a folded one,
        // on which `includes` then took twice as long until the next collection.)
        id = find?.(v, r, ids) || (seen.get(v) as number)
        if (!id) {
          id = texts.push(pre?.[r] ?? fold(v)) - 1
          seen.set(v, id)
          f.ids = ids = wide(ids, id)
        }
        ids[r] = id
      }
      // Each distinct text is matched once per run.
      let h = hit[id] as number
      if (!h) hit[id] = h = (texts[id] as string).includes(needle) ? 2 : 1
      if (h > 1) out[k++] = r
    }
    return k
  }

/**
 * A keystroke's run over a column with ids that may meet rows without one (no run has read
 * every row yet, {@link Folds.all}). It first looks at the texts of those of {@link FIRST} of
 * its rows, in blocks spread over the run, that have no id. Few: the run is {@link byIds}. More than
 * {@link BAIL}: the column goes to a string per row, those of the ids made so far included (no
 * text is folded twice), the run is {@link byRow}, and the column gets its ids as any other
 * does ({@link toIds}, offered after this run).
 */
const atOnce =
  (f: Folds, values: ColumnValues, needle: string): Run =>
  (rows, n, out, other) => {
    const texts = f.texts
    const ids = f.ids as Ids
    const look = new Set<string>()
    // 32 blocks of 64 rows of the run, spread evenly over it, or all of its rows. A block starts
    // where `j` is a multiple of 64, at row `b + j` of the run, and reads up to `b + j + 63`, which
    // is below `n`. (`(n - 64) * j` passes 2^31 from about 1.08M rows: harmless, it stays an exact
    // integer as a double far beyond any length an array can have, and only the result, which is
    // below `n`, is truncated by `| 0`.)
    for (let j = 0, m = Math.min(n, FIRST), b = 0; j < m; j++) {
      if (n > m && !(j & 63)) b = (((n - 64) * j) / m - j) | 0
      const r = rows[b + j] as number
      if (!ids[r]) {
        const v = values[r]
        if (typeof v === 'string') look.add(v)
      }
    }
    if (look.size > BAIL) {
      const per = new Array<string | undefined>(values.length)
      // The folds of the ids that earlier runs made (a first run has made none): a loop over
      // the column, for a keystroke behind a filter that then lets many rows in.
      if (texts.length > 1) for (let r = 0; r < per.length; r++) per[r] = texts[ids[r] as number]
      f.texts = per
      f.ids = undefined
      return byRow(per, values, needle)(rows, n, out, other)
    }
    // Every row read: each cell that is a string has its id, and the next runs are `byIds`.
    f.all = n === values.length
    return byIds(f, values, needle, new Map())(rows, n, out, other)
  }

/**
 * The job that gives a column of one folded string per row its ids, in slices between keystrokes
 * (R5: made within the first keystroke, a lookup per row cost that keystroke 10 to 17 ms where a
 * string per row takes 5 to 8). It is the run of a column with ids ({@link byIds}) over
 * {@link STEP} rows at a time, with the needle of the keystroke that asked: the loop that the
 * next keystroke runs is then compiled when it arrives (run for the first time by that
 * keystroke, it took 1.8 ms instead of 0.8). It takes the strings already folded and folds a
 * text only if no run has met it. A keystroke that arrives first is answered from the strings,
 * which stay complete until the ids replace them. Past {@link MOST} distinct texts the column
 * keeps its strings. The feature stops the job when no filter uses `f` any more; started again,
 * it goes on from where it was.
 */
export function* toIds(
  f: Folds,
  values: ColumnValues,
  needle: string,
): Generator<undefined, void, undefined> {
  const n = values.length
  // (Never `0` here: no job is made for a column that keeps its strings.)
  f.to ||= { ids: new Uint8Array(n), texts: [undefined], seen: new Map(), r: 0 }
  const to = f.to
  const run = byIds(to, values, needle, to.seen, f.texts)
  const rows = new Uint32Array(STEP)
  while (f.to === to) {
    let m = 0
    while (m < STEP && to.r < n) rows[m++] = to.r++
    // (Kept in place: nothing reads what matched. A cell that is not a string keeps no id.)
    try {
      run(rows, m, rows, () => false)
    } catch (e) {
      // A bug or a failed allocation (R6 S5): the column keeps its strings, which are complete,
      // and the ids that were being made go. The table reports it (`Slicer.idle`).
      f.to = 0
      throw e
    }
    if (to.texts.length > MOST * n) f.to = 0
    else if (to.r === n) {
      // The ids and their strings replace the strings per row.
      f.ids = to.ids as Ids
      f.texts = to.texts
      f.all = true
      f.to = undefined
    }
    // (Not after the last step: suspended there until its next slice, the job kept the strings
    // that the ids had just replaced.)
    else yield
  }
}

function contains(fv: unknown, values: ColumnValues): Compiled {
  const was = folded.get(values)?.deref()
  if (empty(fv)) return was?.ids ? { kind: 'off', keep: was } : OFF
  if (typeof fv !== 'string') return bad('contains', 'string', fv)
  const needle = fold(fv)
  let f = was as Folds
  if (!was) {
    const shape = begin(values)
    if (typeof shape === 'number') {
      const n = values.length
      f = {
        ids: shape & 1 ? new Uint8Array(n) : new Uint16Array(n),
        texts: [undefined],
        long: shape > 2,
      }
    } else {
      f = { texts: new Array<string | undefined>(values.length) }
      if (shape[1]) f.to = 0
      // The rows of a frequent text (an empty one too) share its folded string, and the loop
      // below is as it was. (Here, not in `begin`: this function runs at every keystroke and
      // its loops are compiled; in a function called once per data they were not, which cost
      // the first keystroke 0.5 ms.)
      const top = shape[0]
      if (top !== undefined) {
        const low = fold(top)
        for (let r = 0; r < values.length; r++) if (values[r] === top) f.texts[r] = low
      }
    }
    folded.set(values, new WeakRef(f))
  }
  const texts = f.texts
  return {
    kind: 'test',
    expected: 'string',
    keep: f,
    // (Called after the run: one that gave its ids up has a string per row by then.)
    later: () => (f.ids || f.to === 0 ? undefined : () => toIds(f, values, needle)),
    // A whole cell that is not a string, or an element of an array cell.
    test: (e) => (typeof e !== 'string' ? BAD : fold(e).includes(needle) ? MATCH : NO),
    // Two loops, each small: V8 compiles a small hot loop within a keystroke or two (the two
    // in one took five keystrokes to reach its optimizing compiler, at 1.3 ms instead of 1.0).
    run: f.ids
      ? f.all
        ? byIds(f, values, needle, new Map())
        : atOnce(f, values, needle)
      : byRow(texts, values, needle),
  }
}

function inList(fv: unknown): Compiled {
  if (fv === undefined || fv === null) return OFF
  if (!Array.isArray(fv)) return bad('in', 'array', fv)
  const prims = new Set<unknown>()
  const times = new Set<number>()
  const types = new Set<string>()
  for (const item of fv as unknown[]) {
    if (item === undefined || item === null) continue
    if (item instanceof Date) times.add(item.getTime())
    else if (typeof item === 'object' || typeof item === 'function') {
      return bad('in', 'prims-or-dates', item)
    } else prims.add(item)
    types.add(typeName(item))
  }
  if (types.size === 0) return OFF
  const hasDate = times.size > 0
  return {
    kind: 'test',
    expected: [...types].join(' | '),
    test: (e) => {
      if (e instanceof Date) return hasDate ? (times.has(e.getTime()) ? MATCH : NO) : BAD
      return types.has(typeof e) ? (prims.has(e) ? MATCH : NO) : BAD
    },
  }
}

type Family = 'number' | 'Date'

/**
 * A range bound: absent, its family + comparable value, or malformed. NaN is malformed: every
 * comparison with it is false, so it would hide every row without a report (#91).
 */
function bound(v: unknown): { family: Family; at: number | bigint } | null | false {
  if (empty(v)) return null
  if ((typeof v === 'number' && !Number.isNaN(v)) || typeof v === 'bigint')
    return { family: 'number', at: v }
  if (v instanceof Date && !Number.isNaN(v.getTime())) return { family: 'Date', at: v.getTime() }
  return false
}

const NUMERIC = 'number | bigint'

function range(fv: unknown): Compiled {
  if (fv === undefined || fv === null) return OFF
  if (typeof fv !== 'object' || Array.isArray(fv) || fv instanceof Date) {
    return bad('range', '{ min?, max? }', fv)
  }
  const { min: rawMin, max: rawMax } = fv as { min?: unknown; max?: unknown }
  const min = bound(rawMin)
  const max = bound(rawMax)
  // `expected` prose keys (diagnostics/prose.ts).
  if (min === false) return bad('range', 'range-bound', rawMin)
  if (max === false) return bad('range', 'range-bound', rawMax)
  if (!min && !max) return OFF
  const family = (min || max) as { family: Family }
  if (min && max && min.family !== max.family) {
    return bad('range', `same-type|${min.family}`, rawMax)
  }
  // Mixed number / bigint comparisons are exact in JS (`3n >= 2.5`).
  const lo = min ? (min.at as number) : undefined
  const hi = max ? (max.at as number) : undefined
  const inside = (x: number) => (lo === undefined || x >= lo) && (hi === undefined || x <= hi)
  if (family.family === 'Date') {
    return {
      kind: 'test',
      expected: 'Date',
      test: (e) => (e instanceof Date ? (inside(e.getTime()) ? MATCH : NO) : BAD),
    }
  }
  return {
    kind: 'test',
    expected: NUMERIC,
    test: (e) =>
      typeof e === 'number' || typeof e === 'bigint' ? (inside(e as number) ? MATCH : NO) : BAD,
  }
}

/** Compiles one column's filter for this run (cold: once per active filter per run). */
export function compile(filter: unknown, values: ColumnValues): Compiled {
  if (filter === undefined || filter === null) return OFF
  if (typeof filter !== 'object') return bad('(none)', '{ type, value }', filter)
  const f = filter as RawFilter
  switch (f.type) {
    case 'equals':
      return equals(f.value)
    case 'contains':
      return contains(f.value, values)
    case 'in':
      return inList(f.value)
    case 'range':
      return range(f.value)
    case 'custom':
      return typeof f.fn === 'function'
        ? {
            kind: 'custom',
            fn: f.fn as (v: unknown, fv: unknown, row: unknown) => unknown,
            value: f.value,
          }
        : bad('custom', 'fn: (value, filterValue, row) => boolean', f.fn)
    default:
      return {
        kind: 'bad',
        filter: typeof f.type === 'string' ? f.type : '(none)',
        expected: FILTER_KINDS.join(' | '),
        received: 'unknown filter kind',
      }
  }
}
