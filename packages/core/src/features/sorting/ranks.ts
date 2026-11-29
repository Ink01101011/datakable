import { RANK, type RankArray, typeRank } from './compare'

export type { RankArray }

/** Comparisons / rows between two `yield`s of the jobs below (§9.1). */
const CHUNK = 4096
/**
 * Run length sorted natively before the merge passes (#97, was 512): each doubling saves a merge
 * pass, and one native run of collator calls stays within a slice even under a 4x CPU throttle.
 */
const RUN = 1024

/**
 * Sorts `0..n-1` by `cmp` as a time-sliced job (§9.1): native sorts of `run`s, then bottom-up
 * merge passes that `yield` every {@link CHUNK} comparisons. Stable. Also returns `eq`:
 * `eq[k] = 1` when `order[k]` compares equal to `order[k - 1]`, from the comparisons the merges
 * make anyway (#97). Inside a native run it costs a second pass only when that sort saw a 0.
 */
function* sortPositions(
  n: number,
  cmp: (a: number, b: number) => number,
  run: number,
): Generator<undefined, { order: Uint32Array; eq: Uint8Array }, undefined> {
  let a = new Uint32Array(n)
  let ea = new Uint8Array(n)
  for (let i = 0; i < n; i++) a[i] = i
  for (let lo = 0; lo < n; lo += run) {
    const hi = Math.min(lo + run, n)
    let zero = false
    a.subarray(lo, hi).sort((x, y) => {
      const c = cmp(x, y)
      if (c === 0) zero = true
      return c
    })
    // Neighbours can only be equal if the sort saw a 0 (it must, to order them).
    if (zero)
      for (let k = lo + 1; k < hi; k++) ea[k] = cmp(a[k - 1] as number, a[k] as number) ? 0 : 1
    yield
  }
  let b = new Uint32Array(n)
  let eb = new Uint8Array(n)
  let ops = 0
  for (let width = run; width < n; width *= 2) {
    for (let lo = 0; lo < n; lo += 2 * width) {
      const mid = Math.min(lo + width, n)
      const hi = Math.min(lo + 2 * width, n)
      let i = lo
      let j = mid
      // The run of the last output (-1: none yet) and whether it equals the other run's head.
      let prev = -1
      let same = 0
      for (let k = lo; k < hi; k++) {
        let c = 1
        let src: number
        if (i < mid && j < hi) {
          c = cmp(a[j] as number, a[i] as number)
          src = c < 0 ? 1 : 0
          if (++ops === CHUNK) {
            ops = 0
            yield
          }
        } else src = i < mid ? 0 : 1
        const p = src ? j++ : i++
        b[k] = a[p] as number
        eb[k] = prev === src ? (ea[p] as number) : prev < 0 ? 0 : same
        same = src === 0 && c === 0 ? 1 : 0
        prev = src
      }
    }
    const t = a
    a = b
    b = t
    const e = ea
    ea = eb
    eb = e
  }
  return { order: a, eq: ea }
}

/** A missing value in the job's working ranks (a `Uint32Array`). */
const MISSING = 0xffffffff

/**
 * What the next {@link collationRanks} of the same column starts from (#95): the values it ranked
 * and their ranks (the `ranks` it returned, shared). No string → id map and no strings of its own
 * (#135): a row whose string is unchanged at its position (or at a shifted one) keeps its rank, any
 * other string is found by binary search over the ranks, each read through one row of `values`
 * that holds it. Never mutated (a job builds a new one), so a cancelled job leaves it usable.
 */
export interface RankState {
  readonly values: readonly unknown[]
  readonly ranks: RankArray
  /** Distinct ranks: `ranks` holds `1..size`, each in some row (0: missing). */
  readonly size: number
}

export interface Ranked {
  readonly ranks: RankArray
  readonly state: RankState
}

const NONE: RankState = { values: [], ranks: new Uint8Array(0), size: 0 }

/**
 * Collation ranks of a string column (§6.4, §9.1): per row, the dense rank of its string among
 * the column's distinct strings in `collator` order (strings the collator finds equal share a
 * rank), from 1, and 0 for a missing value. Sorting by these numbers gives exactly the order
 * of `collator.compare`, with integer keys (counting / radix sort) instead of a collator call per
 * comparison. A time-sliced job; `null` when a present value is not a string.
 *
 * Incremental across data versions (#95): a string ranked in `prev` (the state of an earlier array
 * of the same column) keeps that rank as its sort key. It is read from the same row of `prev` when
 * the string is the same there (or at the row offset of the last match, for inserted / removed
 * rows), else found by binary search over the ranks of `prev`; a new string is placed in the gap
 * below the first greater one. Only new strings are sorted (two in the same gap call the
 * collator): a one-row edit costs O(log d) collator calls (and a sort of numbers), not a cold
 * sort. The new state holds only the strings present now.
 */
export function* collationRanks(
  values: readonly unknown[],
  collator: Intl.Collator,
  prev: RankState = NONE,
): Generator<undefined, Ranked | null, undefined> {
  const n = values.length
  const { values: was, ranks: wasRank, size: m } = prev
  /** Per row: its rank in `prev` less 1, `m + id` for the new string `fresh[id]`, or MISSING. */
  const out = new Uint32Array(n)
  /** Ranks of `prev` still present (the rest are dropped from the new state). */
  const used = new Uint8Array(m)
  // New strings only (a cold job: every distinct string), dropped with the job.
  const freshIds = new Map<string, number>()
  const fresh: string[] = []
  /** Per new string: `g - 0.5`, between ranks g-1 and g of `prev`. */
  const gap: number[] = []
  /** Per rank of `prev`: one row of `was` holding it, built on the first binary search. */
  let rowOf: Int32Array | undefined
  /** Offset to `prev`'s row of the last match: rows inserted / removed above shift it. */
  let shift = 0
  let ops = 0
  for (let r = 0; r < n; r++) {
    const v = values[r]
    if (typeof v === 'string') {
      let k: number | undefined
      const q = r + shift
      // Out of range: `undefined`, never a string.
      if (was[q] === v) k = (wasRank[q] as number) - 1
      else {
        const id = freshIds.get(v)
        if (id !== undefined) k = m + id
        else {
          let lo = 0
          let hi = m
          if (m && !rowOf) {
            rowOf = new Int32Array(m)
            for (let p = 0; p < was.length; p++) {
              const x = wasRank[p] as number
              if (x) rowOf[x - 1] = p
            }
          }
          while (lo < hi) {
            const mid = (lo + hi) >>> 1
            const c = collator.compare(v, was[(rowOf as Int32Array)[mid] as number] as string)
            ops++
            if (c === 0) {
              k = mid
              break
            }
            if (c < 0) hi = mid
            else lo = mid + 1
          }
          if (k === undefined) {
            k = m + fresh.length
            freshIds.set(v, fresh.length)
            fresh.push(v)
            gap.push(lo - 0.5)
          } else shift = ((rowOf as Int32Array)[k] as number) - r
        }
      }
      if (k < m) used[k] = 1
      out[r] = k
    } else if (typeRank(v) === RANK.missing) out[r] = MISSING
    else return null
    if (++ops >= CHUNK) {
      ops = 0
      yield
    }
  }
  const f = fresh.length
  const { order, eq } = yield* sortPositions(
    f,
    // By gap; two new strings in the same gap (cold: all of them) go to the collator.
    (a, b) =>
      (gap[a] as number) - (gap[b] as number) ||
      collator.compare(fresh[a] as string, fresh[b] as string),
    // Comparing numbers is far cheaper: longer native runs, fewer merge passes.
    m ? 8 * RUN : RUN,
  )
  // Merge the kept ranks of `prev` and the new strings (each before the rank above its gap). No
  // collator call: one pass, like the rank lookup below.
  const remap = new Uint32Array(m + f)
  let rank = 0
  let j = 0
  for (let g = 0; g <= m; g++) {
    while (j < f && (gap[order[j] as number] as number) < g) {
      if (!eq[j]) rank++
      remap[m + (order[j] as number)] = rank
      j++
    }
    if (g < m && used[g]) remap[g] = ++rank
  }
  // Ranks 1..size, 0 for a missing value, then at the narrowest width: one copy, not a loop that
  // writes into each width (R2 N3: the next width deoptimized it).
  const size = rank
  for (let r = 0; r < n; r++) {
    const k = out[r] as number
    out[r] = k === MISSING ? 0 : (remap[k] as number)
  }
  const ranks = size < 256 ? new Uint8Array(out) : size < 65_536 ? new Uint16Array(out) : out
  return { ranks, state: { values, ranks, size } }
}
