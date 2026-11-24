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

/**
 * The folded cells of one column (`contains`), in one of two shapes:
 * - `ids` set, a column whose texts repeat ({@link sample}): `ids[r]` is the id of row `r`'s text
 *   (0: not folded yet; 1, 2 or 4 bytes per row by their number) and `texts[id]` its folded
 *   string, one per distinct text. A keystroke matches each distinct text once and reads its
 *   id per row (0.4-0.6 ms at 100k rows of six cities; a string per row took 1.0-1.8 ms and
 *   0.8 MB of pointers);
 * - `ids` undefined, a column of mostly distinct texts: `texts[r]` is row `r`'s folded string.
 *   The rows of the text the sample read most often (a placeholder such as "N/A" in a column
 *   of e-mail addresses) share one string, set when the column is first filtered: at 100k rows,
 *   half of them "N/A", 4.26 MB instead of 5.41, with no lookup (the first keystroke 5.6 ms;
 *   8.1 in 2.2.0).
 */
interface Folds {
  ids?: Uint8Array | Uint16Array | Uint32Array
  readonly texts: (string | undefined)[]
}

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

/** Cells {@link sample} reads. */
const SAMPLE = 1024

/**
 * Ids are for a column expected to hold at most this share of its rows as distinct texts
 * ({@link sample}). Measured on columns drawn at random from d texts, 60 columns each: at 100k
 * rows all of them get ids up to d = 20,000, 98 % at 30,000, 87 % at 40,000, 57 % at 50,000
 * (43 % of the rows distinct), 22 % at 65,000 (51 %) and none at 100,000 (63 %); at 1M rows all
 * of them up to 65,000 and 97 % at 100,000 (10 %).
 */
const FEW = 0.45

/**
 * Reads {@link SAMPLE} cells of `values` at pseudo-random rows (MINSTD, a fixed seed: evenly or
 * golden-ratio spaced rows step in phase with a periodic column and see no repeat; a text read
 * again at the row it was first read at is no repeat). Returns `true` when the texts repeat
 * enough to give them ids ({@link Folds}), else the text read most often if one was read twice.
 *
 * The ids pass looks every cell up in a Map and adds each distinct text to it. On a column of
 * mostly distinct texts that doubled the first keystroke (R4 P2: 100k rows, 1 % of them one
 * text, 18.1 ms against 10.1 with a string per row; half of them one text, 10.2 against 8.2).
 * So the distinct texts of the whole column are estimated first. The cells whose text the
 * sample read once stand for the rows of rare texts; the texts it read exactly twice tell how
 * many rare texts there are, as in Chao's estimator: about `once² / (2 * twice)`, each rare row
 * holding one of them at random. No text read twice means that the rare ones are all
 * different: 1 % or 50 % of the rows holding one text is read as 99 % or 50 % distinct. Ids
 * when the estimate is at most {@link FEW} of the rows.
 */
function sample(values: ColumnValues): string | true | undefined {
  const n = values.length
  /** Per text: the row it was read at (once), or minus the number of rows (-2, -3, ...). */
  const at = new Map<string, number>()
  let x = 1
  let cells = 0
  let top: string | undefined
  let most = 0
  for (let i = 0; i < SAMPLE; i++) {
    x = (x * 48_271) % 2_147_483_647
    const r = x % n
    const v = values[r]
    if (typeof v === 'string') {
      const p = at.get(v)
      if (p !== r) {
        cells++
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
  // The rows of rare texts, and how many texts they hold.
  const rare = (n * once) / cells
  const pool = (once * once) / (2 * twice)
  // (No rare text, or no string at all: NaN, which is not above the limit, and ids.)
  return (twice ? pool * (1 - Math.exp(-rare / pool)) : rare) > FEW * n ? top : true
}

function contains(fv: unknown, values: ColumnValues): Compiled {
  const was = folded.get(values)?.deref()
  if (empty(fv)) return was?.ids ? { kind: 'off', keep: was } : OFF
  if (typeof fv !== 'string') return bad('contains', 'string', fv)
  const needle = fold(fv)
  let f = was as Folds
  if (!was) {
    const top = sample(values)
    f =
      top === true
        ? { ids: new Uint8Array(values.length), texts: [undefined] }
        : { texts: new Array<string | undefined>(values.length) }
    // The rows of the most frequent text share its folded string (the loop below is as it was).
    if (top && top !== true) {
      const low = fold(top)
      for (let r = 0; r < values.length; r++) if (values[r] === top) f.texts[r] = low
    }
    folded.set(values, new WeakRef(f))
  }
  const texts = f.texts
  return {
    kind: 'test',
    expected: 'string',
    keep: f,
    // A whole cell that is not a string, or an element of an array cell.
    test: (e) => (typeof e !== 'string' ? BAD : fold(e).includes(needle) ? MATCH : NO),
    // Two loops, each small: V8 compiles a small hot loop within a keystroke or two (the two
    // in one took five keystrokes to reach its optimizing compiler, at 1.3 ms instead of 1.0).
    run: f.ids
      ? (rows, n, out, other) => {
          let ids = f.ids as Uint8Array | Uint16Array | Uint32Array
          /** Per id, this needle: 1 no match, 2 match (0: not tested yet). */
          const hit = new Uint8Array(values.length + 1)
          /** Cell text → its id, for the rows this run folds. */
          const seen = new Map<string, number>()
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
              id = seen.get(v) as number
              if (!id) {
                id = texts.push(fold(v)) - 1
                seen.set(v, id)
                // One byte per row up to 255 texts, two up to 65,535.
                if (id === 256) f.ids = ids = new Uint16Array(ids)
                if (id === 65_536) f.ids = ids = new Uint32Array(ids)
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
      : (rows, n, out, other) => {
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
        },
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
