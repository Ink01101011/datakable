import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Diagnostic } from '../../diagnostics/types'
import { PROBE, type Releasable } from '../../pipeline/release'
import { createTable } from '../../table/create-table'
import { columnFilters } from '../column-filters/column-filters'
import { compareValues, type RankArray } from './compare'
import type { RankState } from './ranks'
import { sorting } from './sorting'
import { chooseAuto, intKeys, sortIntKeys } from './strategy'

// R3 N3 (2.3.0): a single-column sort by collation ranks reads them where they are, at their own
// width (1, 2 or 4 bytes per row): `intKeys` reads them at a read of its own, and when `auto`
// counts them (the usual case: a range within 4n) `sortIntKeys` counts them itself, in two passes.
// Before, each sort copied the ranks into a Float64Array and went through exsorted with a key
// callback (2.5 ms at 100k rows; now 1.2 ms). The order must be the one that path gave, and
// `auto` must choose as it did.

let seen: Diagnostic[]
beforeEach(() => {
  seen = []
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
})

/** A seeded PRNG (mulberry32): the runs are reproducible. */
function rng(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Rows `indices` by rank (0: missing, last both ways), ties and missing rows in input order. */
function reference(ranks: RankArray, indices: Uint32Array, desc: boolean): number[] {
  const at = new Map<number, number>()
  indices.forEach((r, i) => {
    at.set(r, i)
  })
  return Array.from(indices).sort((x, y) => {
    const p = ranks[x] as number
    const q = ranks[y] as number
    if (!p || !q) return p === q ? (at.get(x) as number) - (at.get(y) as number) : p ? -1 : 1
    if (p !== q) return desc ? q - p : p - q
    return (at.get(x) as number) - (at.get(y) as number)
  })
}

const WIDTHS = [
  [Uint8Array, 255],
  [Uint16Array, 65_535],
  [Uint32Array, 200_000],
] as const

/** Any values: with ranks, `intKeys` never reads them. */
const NO_VALUES: readonly unknown[] = []

describe('intKeys over collation ranks, counted by sortIntKeys (R3 N3)', () => {
  it('randomised: every width, both directions, missing values, ties, a subset of the rows', () => {
    const next = rng(2303)
    let checks = 0
    const chosen = new Set<string>()
    for (const [Kind, top] of WIDTHS) {
      for (let run = 0; run < 12; run++) {
        const n = 1 + Math.floor(next() * 4000)
        // Distinct ranks from `low + 1`, up to the width's last value.
        const d = run === 0 ? top : 1 + Math.floor(next() * Math.min(top, run % 3 ? 40 : 5000))
        const low = run % 4 === 1 ? Math.floor(next() * (top - d)) : 0
        const missing = run % 3 === 2 ? 0.3 : run % 3 === 1 ? 0.02 : 0
        const ranks = new Kind(n)
        for (let r = 0; r < n; r++) {
          ranks[r] = next() < missing ? 0 : low + 1 + Math.floor(next() * d)
        }
        // The rows a filter left, in input order.
        const keep = run % 2 ? 1 : 0.1 + next() * 0.8
        const rows: number[] = []
        for (let r = 0; r < n; r++) if (next() < keep) rows.push(r)
        const indices = Uint32Array.from(rows)
        for (const desc of [false, true]) {
          const keys = intKeys(NO_VALUES, indices, desc, ranks)
          expect(keys).toBeDefined()
          if (!keys) continue
          const want = reference(ranks, indices, desc)
          // Rank 0 is missing: split off, the others negated for `desc`.
          expect(keys.present).toBe(rows.filter((r) => ranks[r]).length)
          expect(Array.from(keys.keys.subarray(0, keys.present))).toEqual(
            rows.filter((r) => ranks[r]).map((r) => (desc ? -1 : 1) * (ranks[r] as number)),
          )
          chosen.add(chooseAuto(keys).algorithm)
          // Counted here, and through exsorted as before: the same rows; tim as well.
          if (keys.present && keys.max - keys.min < 1_000_000) {
            expect(Array.from(sortIntKeys(keys, 'counting', true))).toEqual(want)
            expect(Array.from(sortIntKeys(keys, 'counting'))).toEqual(want)
          }
          expect(Array.from(sortIntKeys(keys, 'tim', true))).toEqual(want)
          checks++
        }
      }
    }
    expect(checks).toBe(72)
    expect([...chosen].sort()).toEqual(['counting', 'tim'])
  })

  it('the largest rank of each width with rank 1 and missing values', () => {
    for (const [Kind, top] of [
      [Uint8Array, 255],
      [Uint16Array, 65_535],
      [Uint32Array, 250_000],
    ] as const) {
      // Every rank once (a range within 4n), in an order that is not nearly sorted.
      const ranks = new Kind(top + 2)
      for (let r = 0; r < top; r++) ranks[r] = 1 + ((r * 7919) % top)
      const indices = Uint32Array.from(ranks, (_, r) => r)
      for (const desc of [false, true]) {
        const keys = intKeys(NO_VALUES, indices, desc, ranks)
        expect(keys && chooseAuto(keys)).toEqual({ algorithm: 'counting', reason: `range|${top}` })
        if (!keys) continue
        const order = sortIntKeys(keys, 'counting', true)
        expect(ranks[order[0] as number]).toBe(desc ? top : 1)
        expect(ranks[order[top - 1] as number]).toBe(desc ? 1 : top)
        // The two missing rows last, in input order.
        expect(Array.from(order.subarray(top))).toEqual([top, top + 1])
        expect(Array.from(order)).toEqual(reference(ranks, indices, desc))
      }
    }
  })

  it('12,000 rows of ranks up to 200,000 (a range above 4n): radix, the same rows', () => {
    const ranks = Uint32Array.from({ length: 12_000 }, (_, r) => 1 + ((r * 7919) % 200_000))
    const indices = Uint32Array.from(ranks, (_, r) => r)
    for (const desc of [false, true]) {
      const keys = intKeys(NO_VALUES, indices, desc, ranks)
      expect(keys && chooseAuto(keys).algorithm).toBe('radix')
      if (!keys) continue
      expect(Array.from(sortIntKeys(keys, 'radix', true))).toEqual(reference(ranks, indices, desc))
    }
  })

  it('no row, one row, only missing rows, a few rows', () => {
    const ranks = Uint8Array.from([0, 3, 0, 1, 3])
    for (const rows of [[], [1], [0, 2], [2, 1, 0], [4, 3, 1], [1, 3, 0, 4]]) {
      const indices = Uint32Array.from(rows)
      for (const desc of [false, true]) {
        const keys = intKeys(NO_VALUES, indices, desc, ranks)
        expect(keys).toBeDefined()
        if (!keys) continue
        const { algorithm } = chooseAuto(keys)
        expect(Array.from(sortIntKeys(keys, algorithm, true))).toEqual(
          reference(ranks, indices, desc),
        )
      }
    }
  })
})

type R = { id: number; s: unknown; n: number }
const collator = new Intl.Collator('en', { numeric: true })
const isMissing = (v: unknown) => v === null || v === undefined

/** The default comparator's order of column `s`, missing last both ways, ties in input order. */
function expected(rows: readonly R[], desc: boolean, keep: (r: R) => boolean = () => true) {
  const at: number[] = []
  rows.forEach((r, i) => {
    if (keep(r)) at.push(i)
  })
  return at
    .sort((x, y) => {
      const p = (rows[x] as R).s
      const q = (rows[y] as R).s
      const mp = isMissing(p)
      const mq = isMissing(q)
      if (mp || mq) return mp === mq ? x - y : mp ? 1 : -1
      const c = compareValues(p, q, collator)
      return c ? (desc ? -c : c) : x - y
    })
    .map((i) => (rows[i] as R).id)
}

const ids = (t: { getRowModel(): { rows: readonly { original: unknown }[] } }) =>
  t.getRowModel().rows.map((r) => (r.original as R).id)

type Probe = { history: Map<string, RankState> }
const probe = (f: object) => ((f as Releasable)[PROBE] as () => Probe)()

/** `algorithm:reason` of each sort, the reason without its numbers. */
const strategies = () =>
  seen
    .filter((d) => d.code === 'DK_SORT_STRATEGY')
    .map((d) => {
      const x = d.details as { algorithm: string; reason: string }
      return `${x.algorithm}:${x.reason.replace(/\d+/g, 'N')}`
    })

const RANKED = 'auto: collation ranks of a string column, safe integers'

/** `n` rows over `d` strings in a seeded random order, some equal for the collator, some missing. */
function rows(n: number, d: number, next: () => number): R[] {
  return Array.from({ length: n }, (_, i) => {
    const k = i < d ? i : Math.floor(next() * d)
    const x = next()
    return {
      id: i,
      s: i >= d && x < 0.03 ? null : i >= d && x < 0.05 ? undefined : x > 0.97 ? `v0${k}` : `v${k}`,
      n: i % 100,
    }
  })
}

describe('a single-column sort by collation ranks, counted (R3 N3)', () => {
  it('each width at its boundaries, crossed both ways across data versions: as the comparator', () => {
    const next = rng(2304)
    let data = rows(12_000, 250, next)
    const f = sorting({ debug: true })
    const t = createTable({ data, rowKey: 'id', features: [f], onDiagnostic: (x) => seen.push(x) })
    const widths: string[] = []
    for (const d of [255, 256, 257, 255, 65_535, 65_536, 65_537, 65_535, 256, 255]) {
      // Rows edited in place and passed in a new array, so that exactly `d` ranks are present.
      data = data.slice()
      const fresh = rows(Math.max(d + 500, 12_000), d, next)
      for (let i = 0; i < fresh.length; i++) {
        const row = data[i]
        if (row) row.s = (fresh[i] as R).s
        else data.push(fresh[i] as R)
      }
      data.length = fresh.length
      t.setOptions({ data })
      for (const desc of [false, true]) {
        t.setSorting([{ id: 's', desc }])
        expect(ids(t)).toEqual(expected(data, desc))
      }
      const state = probe(f).history.get('s') as RankState
      // `v7` and `v07` share a rank: the distinct ranks are the distinct numbers.
      widths.push(`${state.size}:${state.ranks.constructor.name}`)
    }
    expect(widths).toEqual([
      '255:Uint8Array',
      '256:Uint16Array',
      '257:Uint16Array',
      '255:Uint8Array',
      '65535:Uint16Array',
      '65536:Uint32Array',
      '65537:Uint32Array',
      '65535:Uint16Array',
      '256:Uint16Array',
      '255:Uint8Array',
    ])
    // Every one of these sorts was counted, and reported as before.
    expect(new Set(strategies())).toEqual(new Set([`counting:${RANKED}, key range N ≤ Nn`]))
  }, 120_000)

  it("a filter that leaves few rows of many ranks: auto's other choice, the same order", () => {
    const next = rng(2305)
    const data = rows(80_000, 60_000, next)
    // 12,000 rows of up to 60,000 ranks (a range above 4n: radix, over a Float64Array copy of
    // the ranks as before); every row (counted). A table each: one report per column and data.
    for (const [max, strategy] of [
      [14, `radix:${RANKED}, wide range, n ≥ Nk`],
      [99, `counting:${RANKED}, key range N ≤ Nn`],
    ] as const) {
      seen = []
      const t = createTable({
        data,
        rowKey: 'id',
        features: [columnFilters(), sorting({ debug: true })],
        onDiagnostic: (x) => seen.push(x),
      })
      t.setColumnFilter('n', { type: 'range', value: { max } })
      for (const desc of [false, true]) {
        t.setSorting([{ id: 's', desc }])
        expect(ids(t)).toEqual(expected(data, desc, (r) => r.n <= max))
      }
      expect(strategies()).toEqual([strategy])
    }
  }, 120_000)

  it('randomised: filters, directions and data versions against a cold table and the comparator', () => {
    const next = rng(2306)
    const pick = <X>(xs: readonly X[]) => xs[Math.floor(next() * xs.length)] as X
    const make = (data: R[]) =>
      createTable({
        data,
        rowKey: 'id',
        features: [columnFilters(), sorting()],
        onDiagnostic() {},
      })
    let checks = 0
    for (let run = 0; run < 5; run++) {
      let data = rows(10_000 + Math.floor(next() * 4000), pick([3, 254, 258, 5000, 9000]), next)
      const t = make(data)
      let desc = false
      let max = 99
      for (let step = 0; step < 12; step++) {
        const op = next()
        if (op < 0.35) desc = !desc
        else if (op < 0.6) max = pick([99, 99, 80, 50, 5, 0])
        else {
          data = data.slice()
          const kind = next()
          if (kind < 0.4) {
            for (let e = 0; e < 6; e++) {
              const row = data[Math.floor(next() * data.length)] as R
              row.s = next() < 0.2 ? null : `v${Math.floor(next() * 600)}`
            }
          } else if (kind < 0.7) {
            const d = pick([2, 255, 256, 257, 4000])
            for (const row of data) row.s = next() < 0.02 ? undefined : `v${Math.floor(next() * d)}`
          } else data.splice(Math.floor(next() * data.length), 300)
          t.setOptions({ data })
        }
        t.setColumnFilter('n', { type: 'range', value: { max } })
        t.setSorting([{ id: 's', desc }])
        const want = expected(data, desc, (r) => r.n <= max)
        expect(ids(t)).toEqual(want)
        const cold = make(data)
        cold.setColumnFilter('n', { type: 'range', value: { max } })
        cold.setSorting([{ id: 's', desc }])
        expect(ids(cold)).toEqual(want)
        checks++
      }
    }
    expect(checks).toBe(60)
  }, 120_000)
})
