import { optionDiagnostics } from '../../catalog/codes'
import { defineOptions } from '../../catalog/options'
import { describeReturn } from '../../catalog/slots'
import type { SortAlgorithm } from '../../column/column-def'
import { compilePath, getValue } from '../../column/get-value'
import type { Path } from '../../column/path'
import { keepDiagnostics } from '../../diagnostics/catalog'
import { DEV } from '../../diagnostics/env'
import { proseArg } from '../../diagnostics/prose'
import { describeValue } from '../../diagnostics/redact'
import type { Emit } from '../../diagnostics/types'
import { defineFeature } from '../../feature/define'
import { type SliceFix, sliceGuard } from '../../feature/slice-guard'
import type { FeatureTypes, RowModelContext } from '../../feature/types'
import { CellFailures } from '../../intercept/cell-batch'
import { errorName } from '../../intercept/classify'
import { boundaryDiagnostics } from '../../intercept/codes'
import { type ResolvedColumn, resolveColumns } from '../../pipeline/columns'
import { envDiagnostics } from '../../pipeline/env-codes'
import { allRows } from '../../pipeline/indices'
import { PROBE, RELEASE, type Releasable } from '../../pipeline/release'
import { sliced } from '../../pipeline/slice'
import type { ColumnValues } from '../../pipeline/types'
import { type DataMode, modeOption } from '../../source/mode'
import { detectCapability, hasCapability } from '../../versioning/capability'
import { comparatorDiagnostics, sortingDiagnostics } from './codes'
import {
  defaultIndexComparator,
  type IndexComparator,
  RANK,
  type RankArray,
  sortFnIndexComparator,
  typeRank,
} from './compare'
import { collationRanks, type RankState } from './ranks'
import {
  chooseAuto,
  hasExsorted,
  type IntKeys,
  intKeys,
  needsIntKeys,
  sortIntKeys,
  sortWithComparator,
} from './strategy'

keepDiagnostics(
  sortingDiagnostics,
  comparatorDiagnostics,
  boundaryDiagnostics,
  optionDiagnostics,
  envDiagnostics,
)

/** One sort key: a column id (a path of the row type) and its direction. */
export type SortEntry<T> = { id: Path<T>; desc: boolean }

/** The `sorting` slice (§6.4): multi-column, earlier entries first. Empty = unsorted. */
export type SortingState<T> = { by: readonly SortEntry<T>[] }

export type SortDirection = 'asc' | 'desc'

/** An entry with an `id` (a `null` entry or one without an id is malformed, #89). */
const isEntry = (e: unknown): e is SortEntry<unknown> => (e as { id?: unknown } | null)?.id != null

const byOf = (s: unknown): unknown => (s as { by?: unknown } | null | undefined)?.by

/**
 * The entries of a slice; `[]` for a malformed one (a controlled slice not fed back yet, #89).
 * The slice itself is replaced by the guard (`DK_INVALID_STATE`).
 */
const entriesOf = (s: unknown): readonly SortEntry<unknown>[] => {
  const by = byOf(s)
  return Array.isArray(by) ? by.filter(isEntry) : []
}

/** A malformed restored slice: the valid entries are kept (#89). */
function fixSlice(s: unknown): SliceFix<SortingState<unknown>> | undefined {
  const raw = byOf(s)
  const by = entriesOf(s)
  if (Array.isArray(raw) && raw.length === by.length) return undefined
  const bad = Array.isArray(raw) ? raw.findIndex((e) => !isEntry(e)) : -1
  return [
    { by },
    bad < 0 ? describeValue(raw ?? s) : `by[${bad}]: ${describeValue((raw as unknown[])[bad])}`,
    `{ by: [${by.length} valid] }`,
  ]
}

/** Replaces the sort; an equal one keeps the slice (same reference, no notification, #21). */
const setSort = (
  ctx: { getState(): unknown; setState(s: SortingState<unknown>): void },
  by: readonly SortEntry<unknown>[],
) => {
  // JSON equality (key order included, #21); a restored entry nested deep enough to overflow
  // JSON.stringify counts as a change instead of throwing (#103).
  try {
    if (JSON.stringify(byOf(ctx.getState())) === JSON.stringify(by)) return
  } catch {}
  // A value that is not an array reaches the guard (dev: replaced, DK_INVALID_STATE).
  ctx.setState({ by: Array.isArray(by) ? by.slice() : by })
}

export type SortingApi<T> = {
  /**
   * Cycles `id` asc → desc → none. Without `multi` the result is a single-column sort; with `multi`
   * (Shift+click) `id` is appended, cycled in place or removed and the other entries are kept.
   */
  toggleSort(id: Path<T>, options?: { multi?: boolean }): void
  /** Replaces the whole sort. */
  setSorting(by: readonly SortEntry<T>[]): void
  /** Removes every sort entry (input order). */
  clearSorting(): void
  /** `id`'s direction in the current sort, or `false` (for `aria-sort`). */
  getSortDirection(id: Path<T>): SortDirection | false
}

export interface SortingTypes extends FeatureTypes {
  state: SortingState<this['T']>
  api: SortingApi<this['T']>
}

/**
 * How rows are sorted (§6.4): `'auto'` (default) picks per sort from one O(n) scan — exsorted
 * tim / counting / radix for a single column of safe-integer keys (numbers, `Date`s), native
 * `Array.prototype.sort` otherwise. A built-in name forces that algorithm (radix / counting only
 * apply to safe-integer keys); a function sorts the row indices itself.
 */
export type SortAlgorithmOption = SortAlgorithm

export interface SortingOptions {
  /**
   * Locale(s) of the string collator (`Intl.Collator(locale, { numeric: true })`). Default `'en'`,
   * not the runtime's: the server and the browser must sort alike (SSR hydration, #12).
   */
  locale?: string | readonly string[]
  /** The sort algorithm (default `'auto'`); a column's `sortAlgorithm` takes precedence. */
  algorithm?: SortAlgorithmOption
  /** Reports the algorithm chosen for each sort, why, n and the time taken (`DK_SORT_STRATEGY`). */
  debug?: boolean
  /**
   * `'server'`: the server sorts (its state goes to `options.fetcher`, or the app fetches); core
   * skips this step (§7.1). Default `'client'`.
   */
  mode?: DataMode
}

const validLocale = (v: unknown) => {
  try {
    Intl.getCanonicalLocales(v as string | string[])
    return true
  } catch {
    return false
  }
}

const ALGORITHMS = ['auto', 'tim', 'radix', 'counting', 'native'] as const

const sortingOptions = {
  locale: {
    type: ['string', 'array'],
    check: validLocale,
    expected: 'a BCP 47 locale tag or a list of them, e.g. "th" or ["th", "en"]',
  },
  algorithm: {
    type: ['string', 'function'],
    oneOf: ALGORITHMS,
    // A literal (not built from ALGORITHMS): a module-level call would keep the schema in production.
    expected:
      "one of 'auto', 'tim', 'radix', 'counting', 'native', or (indices, compare) => indices",
  },
  debug: { type: 'boolean' },
  mode: modeOption,
} as const

type CustomAlgorithm = Extract<SortAlgorithm, (...args: never[]) => unknown>

const now = () => (typeof performance === 'undefined' ? Date.now() : performance.now())

/**
 * From this many rows, `auto` sorts a string column by precomputed collation ranks (§9.1): one
 * time-sliced job per column values, then integer-key sorts (a few ms at 100k rows) instead of a
 * collator call per comparison (~100–200 ms at 100k, one long task).
 */
const RANKS_MIN = 10_000

const missing = (v: unknown) => typeRank(v) === RANK.missing

/**
 * Dev check of a column's `sortFn` (§8.3 `DK_SORT_COMPARATOR_INVALID`), sampled: up to 8 present
 * values spread over the input, every pair both ways. A throw gives no verdict (the sort reports
 * it as `DK_CALLBACK_FAILED`).
 */
function checkSortFn(
  fn: SortFn,
  values: ColumnValues,
  indices: Uint32Array,
): { reason: 'nan' | 'not-number' | 'inconsistent'; received?: string } | undefined {
  const sample: unknown[] = []
  const step = Math.max(1, Math.floor(indices.length / 8))
  for (let i = 0; i < indices.length && sample.length < 8; i += step) {
    const v = values[indices[i] as number]
    if (!missing(v)) sample.push(v)
  }
  try {
    for (let i = 0; i < sample.length; i++) {
      for (let j = i; j < sample.length; j++) {
        const x = fn(sample[i], sample[j])
        const y = fn(sample[j], sample[i])
        for (const r of [x, y]) {
          if (typeof r !== 'number') return { reason: 'not-number', received: describeReturn(r) }
          if (Number.isNaN(r)) return { reason: 'nan' }
        }
        if (Math.sign(x) !== -Math.sign(y)) return { reason: 'inconsistent' }
      }
    }
  } catch {
    return undefined
  }
  return undefined
}

type SortFn = (a: unknown, b: unknown) => number
type SortBy = (row: unknown) => unknown

const fnField = (def: object, field: 'sortFn' | 'sortBy') => {
  const f = (def as Record<string, unknown>)[field]
  return typeof f === 'function' ? f : undefined
}

/** Aborts a native sort when a column's `sortFn` throws (the entry then falls back). */
class SortFnFailed {
  constructor(
    readonly entry: number,
    readonly error: unknown,
  ) {}
}

/**
 * Sorting (§6.4): `toggleSort` (asc → desc → none, `multi`), stable sort of the row indices with
 * the default comparator — missing values (`null`, `undefined`, `NaN`, invalid `Date`) last in both
 * directions, mixed types by type rank, strings with one `Intl.Collator(locale, { numeric: true })`
 * — or a column's `sortFn` / `sortBy`. Never touches the data: a copy of the index array is sorted.
 *
 * `algorithm: 'auto'` (default) picks per sort from one O(n) scan (§6.4): exsorted tim / counting /
 * radix for a single column of safe-integer keys (numbers, `Date`s, the collation ranks of a
 * string column from 10,000 rows) and for several string columns by their ranks, one pass per
 * column (#139); native `Array.prototype.sort` (stable) for strings below 10,000 rows, floats, other
 * multi-column sorts and `sortFn`. Every choice gives the same stable order.
 * `sorting({ algorithm })` or a column's `sortAlgorithm` overrides it; `debug: true` reports each
 * choice (`DK_SORT_STRATEGY`).
 */
export const sorting = (opts: SortingOptions = {}) => {
  // Dev only (§9.3): production reads a malformed slice as no sort and stays cheap.
  const guard = DEV ? sliceGuard('sorting', fixSlice) : undefined
  let collator: Intl.Collator | undefined
  /** The collator; `DK_ENV_FALLBACK` when the runtime supports none of the requested locales. */
  const getCollator = (emit: Emit) => {
    if (collator) return collator
    const locale = (opts.locale ?? 'en') as string | string[]
    let supported = true
    try {
      collator = new Intl.Collator(locale, { numeric: true })
      supported = Intl.Collator.supportedLocalesOf(locale).length > 0
    } catch {
      collator = new Intl.Collator(undefined, { numeric: true })
      supported = false
    }
    if (!supported) {
      emit('DK_ENV_FALLBACK', {
        api: 'Intl.Collator',
        feature: 'sorting',
        requested: ([] as string[]).concat(locale).join(', '),
        fallback: `collation|${collator.resolvedOptions().locale}`,
      })
    }
    return collator
  }

  /** Values array → the key of its collation-ranks job (`ctx.slice`); released with the values. */
  let rankKeys = new WeakMap<object, object>()
  /**
   * Per column id: the state of its last collation ranks, across data versions (#95). A new data
   * array re-ranks only what changed; it holds the column's current distinct strings, so only the
   * columns of the current sort keep one (`keepHistory`).
   */
  let history = new Map<string, RankState>()
  /** Drops the rank history of the columns that are not in `by` (the §9.3 memory budget). */
  function keepHistory(by: readonly { id: unknown }[]) {
    for (const id of history.keys()) {
      if (!by.some((e) => String(e.id) === id)) history.delete(id)
    }
  }
  function ranksFor(ctx: RowModelContext, id: string, values: readonly unknown[]) {
    let key = rankKeys.get(values)
    if (!key) {
      key = {}
      rankKeys.set(values, key)
    }
    const emit = ctx.emit
    const into = history
    return sliced(ctx, key, function* () {
      // The collator is built inside the job's first slice (still in this run, so `emit` holds),
      // and a slow build ends that slice: a page's first Intl.Collator loads ICU's collation data,
      // ~5 ms (~20 ms under a 4x CPU throttle), and the input's task should not also carry a slice
      // of rank work (#130). A collator that is already built costs nothing here.
      const c = getCollator(emit)
      yield
      const r = yield* collationRanks(values, c, into.get(id))
      if (!r) return null
      into.set(id, r.state)
      return r.ranks
    })
  }
  /** The last sorted output and its input: the stand-in while ranks are computed (§9.1). */
  let shown: { input: Uint32Array; output: Uint32Array } | undefined

  // Values that the column cache does not hold, per data reference (released with it).
  let sortByCache = new WeakMap<readonly unknown[], WeakMap<object, unknown[]>>()
  let pathCache = new WeakMap<readonly unknown[], Map<string, unknown[]>>()
  /** exsorted feature detection (§8.5), once per feature instance, on the first sort needing it. */
  let exsorted: boolean | undefined

  /** `sortBy` failures (§3.4): numbers only; text is built only when a cell failed. */
  const sortByFailures = new CellFailures()

  /**
   * `sortBy` is a cell slot: one `column:batch` per column per data reference, an inline
   * `try/catch` per row. A failed row (or a batch an interceptor skipped) keys as `undefined`,
   * which sorts last.
   */
  function sortByValues(ctx: RowModelContext, col: ResolvedColumn, sortBy: SortBy): unknown[] {
    const data = ctx.data
    let byDef = sortByCache.get(data)
    if (!byDef) {
      byDef = new WeakMap()
      sortByCache.set(data, byDef)
    }
    let out = byDef.get(col.def)
    if (out) return out
    const values: unknown[] = new Array(data.length).fill(undefined)
    const rows = allRows(data)
    sortByFailures.reset()
    ctx.batch(col.id, 'sortBy', rows, () => {
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i] as number
        try {
          values[r] = sortBy(data[r])
        } catch (e) {
          sortByFailures.add(r, e)
        }
      }
      sortByFailures.report(ctx.emit, col.index, col.id, 'sortBy')
    })
    sortByFailures.reset()
    out = values
    byDef.set(col.def, out)
    return out
  }

  function pathValues(ctx: RowModelContext, id: string): unknown[] {
    const data = ctx.data
    let byId = pathCache.get(data)
    if (!byId) {
      byId = new Map()
      pathCache.set(data, byId)
    }
    let out = byId.get(id)
    if (out) return out
    const path = compilePath(id)
    out = new Array(data.length)
    for (let r = 0; r < data.length; r++) out[r] = getValue(data[r], path)
    byId.set(id, out)
    return out
  }

  const feature = defineFeature<'sorting', SortingTypes>({
    name: 'sorting',
    stage: 'sort',
    mode: opts.mode ?? 'client',
    options: defineOptions(
      // The option validator runs in development only (§9.3): production drops the schema.
      DEV ? sortingOptions : ({} as typeof sortingOptions),
      opts,
    ),
    ...(guard ? { interceptors: [guard.interceptor] } : undefined),
    initialState: () => ({ by: [] }),
    // After destroy(): still a declared value (`aria-sort` reads it during teardown renders).
    destroyedResult: { getSortDirection: () => false },
    createApi: (ctx) => {
      guard?.install(ctx)
      // Values, not updaters: a library step is never reported as a failing user `updater` (#89).
      return {
        toggleSort: (id, options) => {
          const by = entriesOf(ctx.getState())
          const i = by.findIndex((e) => e.id === id)
          const cur = by[i]
          const next = !cur ? { id, desc: false } : cur.desc ? undefined : { id, desc: true }
          if (!options?.multi) return ctx.setState({ by: next ? [next] : [] })
          if (!cur) return ctx.setState({ by: [...by, next as SortEntry<unknown>] })
          const out = by.slice()
          if (next) out[i] = next as SortEntry<unknown>
          else out.splice(i, 1)
          ctx.setState({ by: out })
        },
        setSorting: (by) => setSort(ctx, by),
        clearSorting: () => setSort(ctx, []),
        getSortDirection: (id) => {
          const e = entriesOf(ctx.getState()).find((x) => x.id === id)
          return e ? (e.desc ? 'desc' : 'asc') : false
        },
      }
    },
    rowModel: (indices, state, ctx) => {
      const by = entriesOf(state)
      keepHistory(by)
      if (by.length === 0 || indices.length < 2) {
        shown = undefined
        return indices
      }
      const t0 = opts.debug ? now() : 0
      const cols = resolveColumns(ctx.columns)
      const entries = by.map((e) => {
        const id = String(e.id)
        const col = cols.byId.get(id)
        const sortBy = col && (fnField(col.def, 'sortBy') as SortBy | undefined)
        const values: ColumnValues = sortBy
          ? sortByValues(ctx, col, sortBy)
          : (ctx.getColumnValues(id) ?? pathValues(ctx, id))
        const sortFn =
          col && !sortBy ? (fnField(col.def, 'sortFn') as SortFn | undefined) : undefined
        return {
          id,
          col,
          desc: e.desc === true,
          values,
          sortFn,
          /** Its collation ranks, when it sorts by them (`auto`, a string column, large n). */
          ranks: undefined as RankArray | undefined,
        }
      })

      // Dev (§8.3): a sampled sortFn check; an invalid one falls back to the default comparator.
      if (DEV) {
        for (const e of entries) {
          if (!e.sortFn) continue
          const bad = checkSortFn(e.sortFn, e.values, indices)
          if (!bad) continue
          e.sortFn = undefined
          const col = e.col as ResolvedColumn
          ctx.emit('DK_SORT_COMPARATOR_INVALID', { column: col.id, index: col.index, ...bad })
        }
      }

      // The requested algorithm: the primary column's `sortAlgorithm`, else the table's.
      const primary = entries[0] as (typeof entries)[number]
      const colAlgorithm =
        primary.col && (primary.col.def as { sortAlgorithm?: unknown }).sortAlgorithm
      const fromColumn = colAlgorithm !== undefined
      let requested = (fromColumn ? colAlgorithm : (opts.algorithm ?? 'auto')) as SortAlgorithm
      const noEffect = (reason: string) =>
        ctx.emit(
          'DK_OPTION_NO_EFFECT',
          fromColumn
            ? { path: `columns[${primary.col?.index}].sortAlgorithm`, reason, once: false }
            : { path: 'algorithm', feature: 'sorting', reason, once: false },
        )
      if (
        typeof requested !== 'function' &&
        !(ALGORITHMS as readonly unknown[]).includes(requested)
      ) {
        noEffect(`not-algorithm|${proseArg(JSON.stringify(requested))}`)
        requested = 'auto'
      }
      if (requested !== 'native' && exsorted === undefined) {
        // DK_DEP_INCOMPATIBLE is a development check (§8.5); the fallback is not.
        exsorted = DEV
          ? detectCapability(
              hasExsorted,
              {
                feature: 'sorting',
                dependency: 'exsorted',
                capability: 'timSort / radixSort / countingSort',
                supported: '^1.2.3',
                fallback: 'Array.prototype.sort (native, stable)',
              },
              ctx.emit,
            )
          : hasCapability(hasExsorted)
      }

      // auto at large n (§9.1): string columns sort by collation ranks, computed by a sliced job.
      if (requested === 'auto' && indices.length >= RANKS_MIN) {
        let computing = false
        for (const e of entries) {
          if (e.sortFn || e.values instanceof Float64Array) continue
          const ranks = ranksFor(ctx, e.id, e.values)
          if (ranks === undefined) computing = true
          else if (ranks) e.ranks = ranks
        }
        // Meanwhile: the previous order of these rows (or the input order); 'pending'.
        if (computing) return shown && shown.input === indices ? shown.output : indices
      }
      const ranked = entries.some((e) => e.ranks)
      const build = (): IndexComparator => {
        const cmps = entries.map((e, k) => {
          const fn = e.sortFn
          if (!fn) {
            // Ranks are kept narrow (#135); a comparator reads them as a Float64Array copy made
            // for this sort, NaN for a missing value: an all-number column to it (R2 N3, #139).
            const v = e.ranks && new Float64Array(e.ranks)
            if (v) for (let i = v.length; i--; ) v[i] ||= Number.NaN
            return defaultIndexComparator(v ?? e.values, e.desc, getCollator(ctx.emit))
          }
          const guarded: SortFn = (a, b) => {
            try {
              return fn(a, b)
            } catch (error) {
              throw new SortFnFailed(k, error)
            }
          }
          return sortFnIndexComparator(e.values, e.desc, guarded)
        })
        if (cmps.length === 1) return cmps[0] as IndexComparator
        return (a, b) => {
          for (let k = 0; k < cmps.length; k++) {
            const c = (cmps[k] as IndexComparator)(a, b)
            if (c !== 0) return c
          }
          return 0
        }
      }

      let algorithm: string = 'native'
      let reason = ''
      /** One attempt; a throwing sortFn propagates as SortFnFailed (the loop below retries). */
      const sortOnce = (): Uint32Array => {
        const want = requested
        if (typeof want === 'function') {
          const custom = want as CustomAlgorithm
          let res: unknown
          try {
            res = custom(indices.slice(), build())
          } catch (error) {
            if (error instanceof SortFnFailed) throw error
            reportCustom(true, error)
            return native('custom-threw')
          }
          if (res instanceof Uint32Array && res.length === indices.length) {
            algorithm = 'custom'
            reason = fromColumn ? 'column sortAlgorithm' : 'sorting({ algorithm })'
            return res
          }
          reportCustom(false, res)
          return native('custom-bad')
        }
        if (exsorted === false) return native('exsorted unavailable')
        const by = fromColumn ? 'column sortAlgorithm' : 'sorting({ algorithm })'
        /** One stable pass over `rows` by the integer keys of `e`, the algorithm chosen per pass. */
        const pass = (e: (typeof entries)[number], rows: Uint32Array, keys?: IntKeys) => {
          keys ??= intKeys(e.values, rows, e.desc, e.ranks) as IntKeys
          const choice = chooseAuto(keys)
          algorithm = choice.algorithm
          reason = `auto-${ranked ? 'ranked-' : ''}${choice.reason}`
          return sortIntKeys(keys, choice.algorithm, ranked)
        }
        // Every column by its collation ranks (#139): one pass per column, the last column first.
        // Each pass keeps the order of the one before among equal keys, so the result is the order
        // of comparing column by column, without a comparator call per comparison.
        if (want === 'auto' && entries.length > 1 && entries.every((e) => e.ranks)) {
          let out = indices
          for (let k = entries.length; k--; ) out = pass(entries[k] as typeof primary, out)
          return out
        }
        // Integer keys: a single column with the default comparator (§6.4).
        const single = entries.length === 1 && !primary.sortFn
        const keys =
          single && want !== 'native'
            ? intKeys(primary.values, indices, primary.desc, primary.ranks)
            : undefined
        if (want !== 'auto' && want !== 'native') {
          if (keys) {
            try {
              const out = sortIntKeys(keys, want)
              algorithm = want
              reason = `int-keys|${by}`
              return out
            } catch {
              noEffect(`exsorted-${want === 'counting' ? 'range' : 'failed'}|${want}`)
            }
          } else if (needsIntKeys(want)) {
            noEffect(`needs-int-keys|${want}`)
          } else {
            algorithm = want
            reason = by
            return sortWithComparator(indices, build(), want as 'tim')
          }
        } else if (want === 'native') return native(by)
        if (!keys) {
          return native(
            single ? 'not-safe-int' : entries.length > 1 ? 'multi-column' : 'custom sortFn',
          )
        }
        return pass(primary, indices, keys)
      }
      const native = (why: string) => {
        algorithm = 'native'
        reason = ranked ? `ranks|${why}` : why
        return sortWithComparator(indices, build(), 'native')
      }
      /** A custom algorithm threw (`threw`, `value` = the error) or returned a bad `value`. */
      const reportCustom = (threw: boolean, value: unknown) => {
        const slot = fromColumn
          ? `columns[${primary.col?.index}].sortAlgorithm`
          : 'sorting.algorithm'
        const fallback = 'sorted-native'
        if (!threw) {
          // The slot contract check is dev only (§3.4 slotContract); the fallback applies always.
          if (DEV) {
            ctx.emit('DK_CALLBACK_BAD_RETURN', {
              slot,
              expected: `a Uint32Array of ${indices.length} row indices`,
              received: describeReturn(value),
              count: 1,
              fallback,
            })
          }
          return
        }
        const name = errorName(value)
        ctx.emit(
          'DK_CALLBACK_FAILED',
          {
            slot,
            count: 1,
            fallback,
            ...(name === undefined ? {} : { errorName: name }),
          },
          { cause: value },
        )
      }

      // At most one retry per entry: each failing sortFn falls back to the default comparator.
      for (;;) {
        try {
          const out = sortOnce()
          if (opts.debug) {
            ctx.emit('DK_SORT_STRATEGY', {
              algorithm,
              reason,
              n: indices.length,
              ms: now() - t0,
              by: by.map((e) => `${String(e.id)}:${e.desc ? 'desc' : 'asc'}`),
              ...(primary.col ? { column: { index: primary.col.index, id: primary.col.id } } : {}),
            })
          }
          shown = { input: indices, output: out }
          return out
        } catch (e) {
          if (!(e instanceof SortFnFailed)) throw e
          const entry = entries[e.entry] as (typeof entries)[number]
          entry.sortFn = undefined
          const col = entry.col as ResolvedColumn
          const name = errorName(e.error)
          ctx.emit(
            'DK_CALLBACK_FAILED',
            {
              slot: `columns[${col.index}].sortFn`,
              column: col.id,
              count: 1,
              fallback: 'sorted-default',
              ...(name === undefined ? {} : { errorName: name }),
            },
            { cause: e.error },
          )
        }
      }
    },
  })
  // #98: a destroyed table drops these caches (the instance may stay referenced).
  const internal = feature as Releasable
  internal[RELEASE] = () => {
    rankKeys = new WeakMap()
    history = new Map()
    shown = undefined
    sortByCache = new WeakMap()
    pathCache = new WeakMap()
  }
  if (DEV) internal[PROBE] = () => ({ rankKeys, history, shown, sortByCache, pathCache })
  return feature
}
