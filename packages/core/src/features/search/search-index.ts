import { ExSearch } from 'ex-search'
import { getValue } from '../../column/get-value'
import { DEV } from '../../diagnostics/env'
import type { Emit } from '../../diagnostics/types'
import type { RowModelContext } from '../../feature/types'
import { nullishOf, type SlicedFormatting } from '../../pipeline/column-cache'
import { resolveColumns } from '../../pipeline/columns'
import { runJob } from '../../pipeline/slice'
import { detectCapability, hasCapability } from '../../versioning/capability'

/** Matcher settings (the client options of `search()`, defaults applied). */
export interface MatchConfig {
  readonly threshold: number
  readonly fuzzyMaxDistance: number
  readonly caseSensitive: boolean
}

/**
 * One projected row as ex-search reads it: `i` is the row index (results map back by it, never by
 * identity: ex-search returns copies), `c0`, `c1`, … the formatted values of the searchable
 * columns. Flat keys also sidestep ex-search's top-level-key limitation for nested paths. Items
 * are built while ex-search reads them and dropped after its call (§9.3 memory): none is kept.
 */
export type Item = Record<string, string | number> & { readonly i: number }

/** A match: the row index and its relevance (0–1, weight applied). */
export interface Hit {
  readonly i: number
  readonly score: number
}

/**
 * The scores of the last match of a table (#95), per data row: `h` the 53-bit hashes of the rows'
 * searched texts (the index's, `-1`: not hashed), `s` its score as a code into `t`: `t[0]` is
 * `NaN` (not matched), `t[1]` is `-1` (no hit), the others the distinct scores of the match. 10
 * bytes per row (R2 N1: a `Float64Array` of scores took 6 more; a match has a few hundred distinct
 * scores, exact in `t`; past 65,534 a score is stored as not matched, which only re-matches it).
 */
export interface Scores {
  /** The query. */
  readonly q: string
  /** The fuzzy distance, then the weights of the searched columns in key order. */
  readonly w: string
  readonly h: Float64Array
  readonly s: Uint16Array
  readonly t: readonly number[]
}

/** The matcher of one (data, columns) pair: references to column values, no per-row copy. */
export interface SearchIndex {
  /**
   * A time-sliced job (§9.1) matching `query` (trimmed, non-blank) against the rows `rows` (row
   * indices), in chunks: the hits in relevance order ({@link rankHits}). With `memo`, a row whose
   * searched texts hash like the same row of `memo.scores` (same position, or shifted by the
   * change in length: an insert or a delete) keeps its score and is not matched again (#95). On
   * the same data, a query that provably keeps no row the previous one dropped matches only the
   * previous hits (#96). `memo.scores` is then replaced by this match's.
   */
  match(
    rows: Uint32Array,
    query: string,
    memo?: { scores?: Scores },
  ): Generator<undefined, Uint32Array, undefined>
}

/** Rows per chunk between two `yield`s of a scan (one value per row). */
const CHUNK = 4096

/**
 * Cells (rows × searchable columns) matched per chunk between two `yield`s (#40): a table with
 * many searchable columns matches fewer rows per chunk, so a chunk stays a few milliseconds.
 */
const CELLS = 16_384

/**
 * Characters matched per chunk (R F1): long text (sentences, descriptions) matches fewer rows per
 * chunk, as many columns do. Shorter text is held by {@link CELLS} alone.
 */
const CHARS = 524_288

interface Key {
  readonly name: string
  readonly weight: number
}

/**
 * The formatted value of row `r` of one searchable column; `c`: the characters of its strings (a
 * column {@link scan} read), for the slice size.
 */
type Read = ((r: number) => string) & { c?: number }

// A throw (no `ExSearch`) counts as missing (hasCapability). `canNarrow` comes with
// `search(q, { within })` (1.2.1 / 2.1.0), which matching relies on.
const hasExSearch = () =>
  [ExSearch.prototype.search, ExSearch.prototype.setData, ExSearch.prototype.canNarrow].every(
    (f) => typeof f === 'function',
  )

/** Feature-detects ex-search once (§8.5); `false` → the contains fallback. */
export function probeExSearch(emit: Emit): boolean {
  // DK_DEP_INCOMPATIBLE is a development check (§8.5); the fallback is not.
  return DEV
    ? detectCapability(
        hasExSearch,
        {
          feature: 'search',
          dependency: 'ex-search',
          capability: "ExSearch (fuzzyMode: 'word')",
          supported: '^2.2.0',
          fallback: 'case-insensitive exact / prefix / substring matching (no fuzzy matching)',
        },
        emit,
      )
    : hasCapability(hasExSearch)
}

/**
 * A numeric column's formatted value without cached strings (#27): what the default formatter
 * shows, `String(v)`, or `''` for a `null` / `undefined` cell (stored as `NaN`, like a real `NaN`,
 * which shows `'NaN'`).
 */
function numberReader(values: Float64Array): Read {
  const nullish = nullishOf(values)
  return (r) => {
    const v = values[r] as number
    return !Number.isNaN(v) ? String(v) : nullish?.[r] ? '' : 'NaN'
  }
}

/**
 * One pass over a column's values (`get(r)` per row, time-sliced by `CHUNK` rows): their text as
 * the default formatter shows a primitive (`String(v)`, `''` when nullish), read while matching
 * (#27: no formatted copy per row). `false` at the first object or function (a `Date`, an array):
 * the column cache formats those. `undefined` when a read throws. The values are read in NFC (#30),
 * normalised here, never per keystroke: the rows whose value is not NFC (rare: NFD input from
 * macOS, Thai or Vietnamese keyboards) keep their NFC form in a sparse map. Only values with a code
 * unit from U+0300 (combining marks and up) can change. Counts the characters of the strings.
 */
function* scan(
  size: number,
  get: (r: number) => unknown,
): Generator<undefined, Read | false | undefined, undefined> {
  const over = new Map<number, string>()
  let c = 0
  try {
    for (let r = 0; r < size; r++) {
      const v = get(r)
      if (v !== null && (typeof v === 'object' || typeof v === 'function')) return false
      if (typeof v === 'string') c += v.length
      if (typeof v === 'string' && /[\u0300-\uffff]/.test(v)) {
        const n = v.normalize('NFC')
        if (n !== v) over.set(r, n)
      }
      if (r % CHUNK === CHUNK - 1) yield
    }
  } catch {
    return undefined
  }
  const read: Read = (r) => {
    const v = get(r)
    return v === null || v === undefined ? '' : String(v)
  }
  return Object.assign(over.size ? (r: number) => over.get(r) ?? read(r) : read, { c })
}

/**
 * Builds the matcher over the formatted values of the searchable columns (what the user sees), once
 * per data + columns, as a time-sliced job (§9.1): one column read per slice. Searchable columns are
 * those with a `search` weight > 0. When no column declares `search`, the columns of primitives
 * (strings, numbers, booleans, nullable) are searchable at weight 1, and a column of dates, arrays
 * or other objects is not (#27: it would keep a formatted string per row; it opts in with a
 * weight; `DK_SEARCH_COLUMN_SKIPPED` in development). `null` when nothing is searchable. Nothing
 * is copied per row (§9.3 memory): a key column of primitives without `format` is read from the
 * rows and stringified while matching (no values array, #27); an accessor column of primitives
 * reads the column cache's values the same way; only a column with `format` or an opted-in object
 * column (dates, arrays) keeps its formatted strings in the column cache. A key column whose read
 * throws goes through the column cache too, which reports it. The case is folded per chunk while
 * matching.
 */
export function* buildIndex(
  ctx: RowModelContext,
  config: MatchConfig,
  useExSearch: boolean,
): Generator<undefined, SearchIndex | null, undefined> {
  const cols = resolveColumns(ctx.columns)
  const declared = cols.list.some((c) => (c.def as { search?: unknown }).search !== undefined)
  const data = ctx.data
  const n = data.length
  const keys: Key[] = []
  const reads: Read[] = []
  for (const col of cols.list) {
    if (cols.byId.get(col.id) !== col) continue
    const w = (col.def as { search?: unknown }).search
    const weight = declared ? (typeof w === 'number' && w > 0 ? w : 0) : 1
    if (weight === 0) continue
    const path = col.format ? undefined : col.path
    let failed = false
    const onError = () => {
      failed = true
    }
    let read = path ? yield* scan(n, (r) => getValue(data[r], path, onError)) : undefined
    if (failed || (read === false && declared)) read = undefined
    if (read === undefined) {
      const values = ctx.getColumnValues(col.id)
      if (!values) continue
      yield // reading a column is a task of its own (#40)
      const numbers = values instanceof Float64Array
      if (numbers && !col.format) read = numberReader(values)
      else {
        // Zero-config: a column of objects is not searched, `format` or not (#27).
        const own =
          numbers || (declared && col.format) ? undefined : yield* scan(n, (r) => values[r])
        if (own === false && !declared) read = false
        else if (own && !col.format) read = own
        else {
          // Time-sliced in a table run (#40): dates or a heavy `format` are not one long task.
          const sliced = (ctx as RowModelContext & SlicedFormatting).formattedSliced
          const formatted = sliced ? yield* sliced(col.id) : ctx.getFormattedValues(col.id)
          if (!formatted) continue
          read = yield* scan(n, (r) => formatted[r])
        }
      }
    }
    if (!read) {
      if (DEV && read === false) {
        ctx.emit('DK_SEARCH_COLUMN_SKIPPED', { column: col.id, index: col.index })
      }
      continue
    }
    keys.push({ name: `c${keys.length}`, weight })
    reads.push(read)
    yield
  }
  if (keys.length === 0) return null
  // The memo key of the kept scores (#95): the weights, and the distance they were matched with
  // (#123: data crossing `fuzzyMaxRows` changes it; scores of the other mode are never reused).
  const w = `${config.fuzzyMaxDistance};${keys.map((k) => k.weight)}`
  /**
   * A 53-bit hash of row `r`'s searched texts (#95), cyrb53: two 32-bit lanes over the code units
   * plus one (1–65536), each text closed by a 0 (`charCodeAt` past the end is `NaN`, read as 0 by
   * `^`), so two different lists of texts hash different sequences; the lanes are mixed at the end.
   * A changed row is compared with at most two stored hashes: the chance that it keeps a stale
   * score (a collision) is at most 2·2⁻⁵³ ≈ 2.2·10⁻¹⁶ per changed row (accepted for #95).
   */
  const hash = (r: number) => {
    let a = 0xdeadbeef
    let b = 0x41c6ce57
    for (const read of reads) {
      const v = read(r)
      for (let j = 0; j <= v.length; j++) {
        const c = v.charCodeAt(j) + 1
        a = Math.imul(a ^ c, 2654435761)
        b = Math.imul(b ^ c, 1597334677)
      }
    }
    a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909)
    b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909)
    return 4294967296 * (2097151 & b) + (a >>> 0)
  }
  // Values (NFC already) are folded per chunk while matching; the query is normalised as well, so
  // NFC and NFD spellings match each other like in the `contains` filter (#30).
  const fold = (v: string) => (config.caseSensitive ? v : v.toLowerCase())
  const foldQuery = (q: string) => fold(q.normalize('NFC'))
  const at = (k: number, r: number) => fold((reads[k] as Read)(r))
  // The characters of the searched strings (numbers are short), for long text (CHARS).
  const chars = reads.reduce((sum, read) => sum + (read.c ?? 0), 1)
  /** Rows matched per slice. */
  const size = Math.max(16, Math.min(Math.max(256, CELLS / keys.length), (CHARS * n) / chars)) | 0
  /**
   * Rows per block (#96 a, word matching): half a slice, so building a block's word index (every
   * row read and split) and matching a run of it fit one slice (§9.1).
   */
  const block = size >> 1
  /** Rows matched between two `yield`s: a quarter slice, so a slice ends close to its deadline. */
  const run = size >> 2
  const matcher = (useExSearch ? exSearchMatcher : containsMatcher)(keys, at, config, n, block)
  /**
   * The hashes of this data version, computed on a row's first match (`-1`: not yet). The texts do
   * not depend on the query: a keystroke reuses them and hashes no row (#95).
   */
  const h = new Float64Array(n).fill(-1)
  return {
    *match(rows, query, memo) {
      const q = foldQuery(query)
      const prev = memo?.scores
      const old = prev?.q === query && prev.w === w ? prev : undefined
      const d = old ? old.h.length - n : 0
      // Same data (the scores hold this index's hashes), a narrowing query: a row the previous
      // match scored without a hit is not matched again; its hits and the rows it did not see
      // (`NaN`: filtered out then) are.
      const cut = !old && prev?.h === h && prev.w === w && matcher.narrows?.(foldQuery(prev.q), q)
      const s = new Uint16Array(n)
      const t = [Number.NaN, -1]
      const codes = new Map<number, number>()
      /** The code of score `v` in `t` (0: not matched, when `t` is full). */
      const code = (v: number) => {
        let c = codes.get(v)
        if (c === undefined && t.length < WORD_INDEX.codes) {
          c = t.push(v) - 1
          codes.set(v, c)
        }
        return c ?? 0
      }
      const hits: Hit[] = []
      /** Rows read since the last `yield`: matched, or read to build a block's word index. */
      let spent = 0
      // Runs of at most `run` rows of one block, in the order given (a filter's output: ascending),
      // a `yield` between two (the slice ends close to its deadline, §9.1).
      for (let k = 0; k < rows.length; ) {
        const b = Math.floor((rows[k] as number) / block)
        let e = k + 1
        while (e < rows.length && e - k < run && Math.floor((rows[e] as number) / block) === b) e++
        const cost = e - k + (matcher.cost?.(b, q, e - k) ?? 0)
        if (spent && spent + cost > run) {
          yield
          spent = 0
        }
        spent += cost
        const chunk = rows.subarray(k, e)
        k = e
        const miss: number[] = []
        for (const r of chunk) {
          let x = h[r] as number
          if (x < 0) {
            x = hash(r)
            h[r] = x
          }
          s[r] = 1
          if (cut) {
            if (prev.s[r] !== 1) miss.push(r)
            continue
          }
          if (!old) continue
          // Out of range reads `undefined`: never equal, never `>= -1` (like `NaN`: not matched).
          const j = old.h[r] === x ? r : old.h[r + d] === x ? r + d : -1
          const v = old.t[old.s[j] as number] as number
          if (v >= -1) {
            s[r] = code(v)
            if (v >= 0) hits.push({ i: r, score: v })
          } else miss.push(r)
        }
        // A new query (no scores to keep) matches the chunk as it is.
        const todo = old || cut ? Uint32Array.from(miss) : chunk
        if (todo.length) {
          for (const hit of matcher(b, todo, q)) {
            s[hit.i] = code(hit.score)
            hits.push(hit)
          }
        }
      }
      if (memo) memo.scores = { q: query, w, h, s, t }
      return yield* ranked(hits)
    },
  }
}

/**
 * The hits among `rows` (row indices, all in block `b`) for a folded query (`score` decides alone,
 * so parts match like the whole).
 */
type Matcher = ((b: number, rows: Uint32Array, query: string) => Hit[]) & {
  /**
   * Rows read, besides the `rows` rows matched, to build block `b`'s word index before `query` is
   * matched there. Missing: none.
   */
  cost?: (b: number, query: string, rows: number) => number
  /**
   * #96 (c): matching `next` within the hits of `prev` (both folded, as ex-search scores them)
   * provably equals matching every row. Missing: never.
   */
  narrows?: (prev: string, next: string) => boolean
}

/**
 * Search state allowance per data version (R F1, R2 N1), in bytes: `cap` for the per-row state
 * (`row` bytes per data row: the 8-byte hash and 2-byte score code of `Scores`, and up to 4 bytes of
 * output per hit) and the kept word indexes together. The word indexes get what the rows leave:
 * `cap - row * n`, none from about 150k rows up. A block whose index would take them over it is
 * matched without keeping one. `codes`: the size of a match's score table. An object so tests can
 * change them.
 *
 * Measured at 100k rows (budget harness, warm code), filter (age) + sort (age) + one-word queries:
 * the zero-config PVT shape holds 4.13 MB before any index (after `Scores` went from 16 to 10 bytes
 * per row), 4 columns of 2–3 words 3.69 MB, one 30-word column 3.91 MB; 2 MiB leaves the indexes
 * 0.66 MiB at 100k (1.32 MiB at 50k), so each stays under 5 MB.
 */
export const WORD_INDEX = { cap: 2_097_152, row: 14, codes: 65_536 }

/**
 * What a kept block's engine costs besides its index data and dictionaries (objects, typed-array
 * headers, its emptied items). #136, ex-search 2.2.0: an engine with a word index retains 1.5 to 2.6
 * KB more than its index data at 1,024 to 4,096 rows and 4.0 KB at 8,192 to 16,384 rows (the
 * former 1.5 KB was hidden by the old estimate's 27 % over-count of short cells). Over 100k rows the kept
 * blocks of four shapes retained 5 to 22 % less than they were counted (`keptBytes`). X230,
 * ex-search 2.3.0: an engine made with `immutableData` retains what one without it does (ten
 * shapes of 50,000 rows, word-index.gc.test.ts: within 0.2 KB of it, each read second).
 */
export const ENGINE_BYTES = 4096

/**
 * At least the bytes ex-search's word index (2.1.1, unchanged in 2.2.0 and 2.3.0) keeps for a cell `v`
 * (`buildWordIndex`), from its whitespace (`\s`, ex-search's set) and length: a varint header, the
 * first word's start, per later word its distance from the previous start plus the gap when it is
 * longer than one character, and the trailing whitespace length, each one byte up to 63
 * characters. The header and the first start take 2 bytes; a gap or a leading or trailing run of
 * `g` whitespace characters at most `g` (its distance byte and a varint of `g`). So the whitespace
 * count + 2, plus one per 64 characters for longer distances and headers. None without whitespace
 * (one word). Exact for two- or three-word cells with single spaces (#136: the former + 3 counted
 * them 27 % over); never below the layout (word-index.gc.test.ts, and 200,000 adversarial cells),
 * so what is kept stays under the allowance (R F1, R2 N1). The groups (16 bytes per 64 cells with
 * any) and the engine are counted by the caller.
 */
export const wordIndexBytes = (v: string): number => {
  const ws = v.length - v.replace(/\s/g, '').length
  return ws && ws + 2 + (v.length >> 6)
}

/** One of ex-search's dictionaries (2.2, its private `_dicts`): one id per row, the distinct texts. */
type Dict = { readonly ids: ArrayBufferView; readonly texts: readonly (string | null)[] }

/**
 * What a word engine keeps once its first search ran (#136), in bytes. `counted`: the engine and
 * the groups of its word index, then per key the bytes of its words. From ex-search 2.2 a key
 * whose texts repeat keeps a dictionary instead of words: its ids (one per row) and per distinct
 * text the text (2 bytes per character at most) and 48 bytes (array slot, state byte, score,
 * string header). The dictionaries are read from the engine (private, never written; its shape is
 * pinned by dicts-shape.test.ts), `null` there for a key without one. R F2: a field that is
 * missing, reshaped or throws counts `Infinity`, never less than is kept: the block is not kept
 * and is matched per call (same results, slower). Checked against retained memory in
 * word-index.gc.test.ts.
 */
export const keptBytes = (engine: ExSearch<Item>, counted: readonly number[]): number => {
  try {
    const dicts = (engine as unknown as { _dicts?: readonly (Dict | null)[] | null })._dicts
    return counted.reduce((sum, c, k) => {
      // `null`: no dictionary (`counted[0]` is the engine's own); not an array: throws or reshaped.
      const d = k && dicts !== null ? (dicts as readonly (Dict | null)[])[k - 1] : null
      return (
        sum +
        (d === null
          ? c
          : d && ArrayBuffer.isView(d.ids) && Array.isArray(d.texts)
            ? d.ids.byteLength + 48 * d.texts.length + 2 * d.texts.join('').length
            : Number.POSITIVE_INFINITY)
      )
    }, 0)
  } catch {
    return Number.POSITIVE_INFINITY
  }
}

/**
 * The keys (of `keys`) ex-search still reads from a row of a kept engine once its first search
 * ran: those without a dictionary. A key with one is scored from its ids alone (`fixed`: ex-search
 * 2.3's `immutableData`; read from the engine like {@link keptBytes} does, pinned by
 * dicts-shape.test.ts), and no cell of it is read again. An ex-search without the option (2.2)
 * has no `fixed`: every key.
 */
export const unfixed = (engine: ExSearch<Item>, keys: readonly number[]): number[] =>
  keys.filter(
    (k) => (engine as unknown as { _dicts?: { fixed?: unknown }[] })._dicts?.[k]?.fixed !== true,
  )

function exSearchMatcher(
  keys: readonly Key[],
  at: (k: number, r: number) => string,
  config: MatchConfig,
  n: number,
  size: number,
): Matcher {
  // R F2: ex-search 2.x rejects a non-finite weight or threshold, which 1.2.1 (datakable 2.1.1)
  // scored with. Such a config hands it finite stand-ins that keep every row (weight 1, threshold
  // -1), and its hits are scored as 1.2.1 did from their raw field scores (`run`).
  // Weights are > 0 here (buildIndex): Infinity is the non-finite one.
  const finite = Number.isFinite(config.threshold) && keys.every((k) => k.weight < Infinity)
  // Values and query are folded already (buildIndex).
  const base = {
    ...config,
    keys: (finite
      ? keys
      : keys.map((k) => ({ ...k, weight: k.weight < Infinity ? k.weight : 1 }))) as Key[],
    threshold: finite ? config.threshold : -1,
    caseSensitive: true,
    // DataKable re-ranks with exact scores and an index tie-break; tim keeps ex-search's own pass
    // stable and avoids radix's score quantisation.
    sortAlgorithm: 'tim' as const,
    // ex-search 2.3: no row of an engine's data changes while it has it (`Engine`).
    immutableData: true,
  }
  // A one-word query is measured against the whole value and each of its words, the best wins: a
  // typo of one word of a multi-word cell matches (#10). ex-search's `fuzzyMode: 'word'` does it
  // with its bounded matcher (#106). A query with whitespace is measured against whole values only,
  // as before (a single word is never that query), and is decided once per query, not per row (#96).
  // With `fuzzyMaxDistance: 0` no word can score (distance 0 is equality, which the exact and
  // contains tiers score already): values are not split at all, same results (#96).
  const words = (q: string) => config.fuzzyMaxDistance > 0 && !/\s/.test(q)
  /**
   * An engine and the data it reads: an array-like `{ length }` holding the `{ i, c0, … }` items of
   * one call's rows, row `r` at `r - start`, while the call runs, and none after it (§9.3 memory:
   * emptied, it keeps no element store). ex-search 2.1 read a row once per key and again for each
   * result (2.2: once): a plain object was read about twice as fast as a Proxy building each item
   * on read (and an array would keep 8 bytes per row); items from offset 0 up keep fast elements.
   *
   * X230, `immutableData` (ex-search 2.3, set in `base`): an engine's dictionaries are `fixed`. A
   * key with one is scored from the ids its first search made, no cell of it is read again, and a
   * row is read only for its other keys and to copy a hit. An engine made per call searches once,
   * with every row it matches in place: it reads each cell once, for the ids, instead of twice.
   * The engine of a kept block saw every row of the block on its first search; a later call
   * gives a row an item of `i` and the keys without a dictionary (`fill`), and neither reads nor
   * folds the cells of the others. That is sound because an index, and the engines in it, belong
   * to one data array (search.ts `indexFor`): a row that is edited, added, removed or moved
   * reaches the table in a new array, which gets a new index and new engines. A row changed in
   * place in the SAME array is not supported (DK_DATA_MUTATED), with or without the option: the
   * hashes, the kept scores and the word index are of the old texts too, until a new array.
   * ex-search 2.2 ignores the option (`unfixed` then lists every key).
   */
  type Engine = {
    items: Item[]
    engine: ExSearch<Item>
    /** A kept engine: the keys an item is given (`fixedKeys`). Not set: every key. */
    fill?: readonly number[]
  }
  const engine = (length: number, fuzzyMode: 'value' | 'word'): Engine => {
    const items = { length } as unknown as Item[]
    return { items, engine: new ExSearch<Item>({ ...base, fuzzyMode }).setData(items) }
  }
  const every = keys.map((_, k) => k)
  /** What the block being read keeps, in bytes (`run` with `count`): see {@link keptBytes}. */
  let counted: number[] = []
  /**
   * Rows `rows` matched by `e`, row `r` at `r - start` of its data (`start` -1: `read[j]` at `j`,
   * `rows` being `read`); `read`: the rows it reads. With
   * `count`, adds what ex-search's word index keeps for them to `counted`: each cell's bytes (to its
   * key) and 16 per 64 cells (by position in the engine's data) with any (to the engine's).
   */
  const run = (
    { items, engine, fill = every }: Engine,
    rows: Uint32Array,
    read: Uint32Array,
    start: number,
    q: string,
    count?: boolean,
  ) => {
    let group = -1
    for (let j = 0; j < read.length; j++) {
      const r = read[j] as number
      const o = { i: r } as Record<string, string | number>
      for (const k of fill) {
        const v = at(k, r)
        o[(keys[k] as Key).name] = v
        const c = count && wordIndexBytes(v)
        if (c) {
          const z = ((r - start) * keys.length + k) >>> 6
          counted[k + 1] = (counted[k + 1] as number) + c
          if (z !== group) counted[0] = (counted[0] as number) + 16
          group = z
        }
      }
      items[start < 0 ? j : r - start] = o as Item
    }
    try {
      // Results are copies of the items (`Omit<Item, …>` drops `i` from the type, not the value).
      const hits = engine.search(q, start < 0 ? {} : { within: rows.map((r) => r - start) })
      if (finite) return hits as unknown as Hit[]
      // 1.2.1's score: the best raw × weight (a NaN product, 0 × Infinity, never wins) / 100; a row
      // is kept unless below `threshold` (a NaN threshold keeps every row).
      return hits.flatMap((h) => {
        const score =
          h.fieldMatches.reduce((best, f, k) => {
            const v = f.rawScore * (keys[k] as Key).weight
            return v > best ? v : best
          }, -Infinity) / 100
        return score < config.threshold ? [] : [{ i: (h as unknown as Item).i, score }]
      })
    } finally {
      // `delete`: an `undefined` element would keep the element store. A dense engine is dropped.
      if (start >= 0) for (const r of read) delete items[r - start]
    }
  }
  // #96 (a): ex-search splits the values into words once per `setData`, on the first word-mode
  // search, and keeps the word offsets (its word index, about 1 byte per word of a multi-word cell:
  // `wordIndexBytes`). Only word matching has blocks: one word engine per block of rows, made on
  // first use; a block's words are split in one slice (§9.1) the first time a one-word query
  // matches there, and later keystrokes over this data version split nothing. Never `updateConfig`
  // on it: that drops the index. #136: from ex-search 2.2 an engine keeps, for a key whose texts
  // repeat, a dictionary instead of that key's words (one id per row, each distinct text scored
  // once per query): found on its first search, which reads every row of the block here, and
  // counted by `keptBytes`. ex-search 2.3 judges a key by the rows present at that search, not by
  // the length of the data: 1,024 rows or more, in at least one slot in eight, and one distinct
  // text per 16 of them at most (ex-search-2.3.test.ts pins it). Every row of a kept block is
  // present then, so a block gets the dictionaries 2.2 gave it.
  // R F1: what is kept grows with the text, not the row count, so a block is kept only while the
  // total stays within what `WORD_INDEX` leaves the indexes of this data version. One that would go over it is
  // `null`: each call matches its rows with an engine of its own, its index built over those rows
  // and dropped with it (2.1.1's way): the same results, its words split on every keystroke.
  const blocks: (Engine | null)[] = []
  /** Bytes kept by the engines in `blocks`. */
  let kept = 0
  /** Rows of the kept blocks; `-1` once a block did not fit (no new one is kept after it). */
  let rowsKept = 0
  const length = (b: number) => Math.min(size, n - b * size)
  const cap = () => WORD_INDEX.cap - WORD_INDEX.row * n
  // Decided before a block's index is built (FIX2 round 2): a block that would go over the cap at
  // the kept blocks' bytes per row, or any after one that did not fit, is matched the 2.1.1 way
  // instead of building an index to throw away.
  const over = (b: number) =>
    blocks[b] === null ||
    (!blocks[b] && (rowsKept < 0 || kept + (rowsKept ? (kept / rowsKept) * length(b) : 0) > cap()))
  const match: Matcher = (b, rows, q) => {
    const start = b * size
    // Whole values: an engine per call over its rows alone, row `rows[j]` at `j` (`start` -1): its
    // dictionaries are those of the rows it matches (1,024 or more, as ex-search 2.3 counts the
    // rows present). X230, measured on ex-search 2.3.0 (100k rows, 3 keys, two of them repeating,
    // runs of 1,024 rows, Node 22, median of 11 processes): an engine reused from call to call
    // (`setData` per call) takes as long (23.3 against 23.4 ms, 12.8 against 12.7 ms), and one
    // engine over every row, filled for the call, about twice as long (41.8 and 26.1 ms: it finds
    // no dictionary in a first search with holes and never looks again, and reads a sparse
    // array-like). `immutableData` on the engine per call: 20.7 against 22.5 ms, 10.9 against 12.4.
    if (!words(q)) return run(engine(rows.length, 'value'), rows, rows, -1, q)
    const known = blocks[b]
    if (known) return run(known, rows, rows, start, q)
    const k = engine(length(b), 'word')
    if (over(b)) return run(k, rows, rows, start, q)
    // A new word engine builds its word index in this call: it reads every row of the block.
    counted = [ENGINE_BYTES, ...keys.map(() => 0)]
    const read = Uint32Array.from({ length: length(b) }, (_, j) => start + j)
    const hits = run(k, rows, read, start, q, true)
    const bytes = keptBytes(k.engine, counted)
    const fits = kept + bytes <= cap()
    if (fits) {
      kept += bytes
      k.fill = unfixed(k.engine, every)
    }
    rowsKept = fits ? rowsKept + length(b) : -1
    blocks[b] = fits ? k : null
    return hits
  }
  match.cost = (b, q, m) => (!words(q) || blocks[b] ? 0 : over(b) ? m : length(b))
  // ex-search's `canNarrow`: fuzzy matching off, `prev` inside `next` and no weight that lets a row
  // reach `threshold` on `next` but not on `prev`; or the same query. Queries are compared as
  // DataKable scores them (trimmed, NFC, folded). The method, not the `canNarrow` export: a named
  // ESM import of an export an older ex-search lacks would stop the package loading before the
  // probe (which requires the method) could fall back.
  // Not with stand-ins for non-finite values: they do not score like the config.
  const narrowing = new ExSearch<Item>(base)
  match.narrows = (prev, next) => finite && narrowing.canNarrow(prev, next)
  return match
}

/** The fallback when ex-search is missing or incompatible: exact 1 · prefix 0.8 · substring 0.65. */
function containsMatcher(
  keys: readonly Key[],
  at: (k: number, r: number) => string,
  config: MatchConfig,
): Matcher {
  return (_, rows, q) => {
    const hits: Hit[] = []
    for (let j = 0; j < rows.length; j++) {
      const r = rows[j] as number
      let best = 0
      for (let k = 0; k < keys.length; k++) {
        const v = at(k, r)
        const raw = v === q ? 1 : v.startsWith(q) ? 0.8 : v.includes(q) ? 0.65 : 0
        const w = (keys[k] as Key).weight
        if (raw * w > best) best = raw * w
      }
      if (best > 0 && best >= config.threshold) hits.push({ i: r, score: best })
    }
    return hits
  }
}

/** Relevance order (§6.3): score descending, ties by original row index. */
const order = (a: Hit, b: Hit) => b.score - a.score || a.i - b.i

/** Hits sorted per slice (R2 N4: one sort of 100k hits is a 40 ms task under a 4x throttle). */
const RANK = 16_384

/**
 * Hits in relevance order (§6.3), enforced here so the order never depends on the matcher's own
 * ranking, in time slices: parts of {@link RANK} hits sorted, then merged two at a time, a `yield`
 * after each. `order` is a total order (row indices are unique), so the merge equals one sort.
 */
function* ranked(hits: Hit[]): Generator<undefined, Uint32Array, undefined> {
  const parts: Hit[][] = []
  for (let k = 0; k < hits.length; k += RANK) {
    parts.push(hits.slice(k, k + RANK).sort(order))
    yield
  }
  while (parts.length > 1) {
    const a = parts.shift() as Hit[]
    const b = parts.shift() as Hit[]
    const m: Hit[] = []
    let i = 0
    let j = 0
    while (i < a.length && j < b.length)
      m.push((order(a[i] as Hit, b[j] as Hit) < 0 ? a[i++] : b[j++]) as Hit)
    parts.push(m.concat(a.slice(i), b.slice(j)))
    yield
  }
  return Uint32Array.from(parts[0] ?? [], (h) => h.i)
}

/** {@link ranked} at once. */
export const rankHits = (hits: Hit[]): Uint32Array => runJob(() => ranked(hits))
