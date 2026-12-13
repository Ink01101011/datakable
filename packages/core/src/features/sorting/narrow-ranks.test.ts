import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Diagnostic } from '../../diagnostics/types'
import { PROBE, type Releasable } from '../../pipeline/release'
import { createTable } from '../../table/create-table'
import { columnFilters } from '../column-filters/column-filters'
import { search } from '../search/search'
import { compareValues } from './compare'
import type { RankState } from './ranks'
import { sorting } from './sorting'

// #135: collation ranks are kept at the narrowest width for the column's distinct count (1, 2 or 4
// bytes per row, was 8), a missing value keyed by the width's largest value. Every sort path that
// reads them (auto's integer keys: counting / tim; multi-column: a pass of integer keys per string
// column since #139, the native comparator with a number column; the shared rank array across
// directions) must give the order of the default comparator.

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

type R = { id: number; s: unknown; t: unknown; n: number | null }
type By = readonly { id: 's' | 't' | 'n'; desc: boolean }[]

const collator = new Intl.Collator('en', { numeric: true })
const isMissing = (v: unknown) =>
  v === null || v === undefined || (typeof v === 'number' && Number.isNaN(v))

/** The default comparator's order, stable by an explicit index tie-break, missing last both ways. */
function reference(rows: readonly R[], by: By): number[] {
  return rows
    .map((_, i) => i)
    .sort((x, y) => {
      for (const e of by) {
        const p = (rows[x] as R)[e.id]
        const q = (rows[y] as R)[e.id]
        const mp = isMissing(p)
        const mq = isMissing(q)
        if (mp || mq) {
          if (mp !== mq) return mp ? 1 : -1
          continue
        }
        const c = compareValues(p, q, collator)
        if (c !== 0) return e.desc ? -c : c
      }
      return x - y
    })
    .map((i) => (rows[i] as R).id)
}

const ids = (t: { getRowModel(): { rows: readonly { original: unknown }[] } }) =>
  t.getRowModel().rows.map((r) => (r.original as R).id)

const strategies = () =>
  seen
    .filter((d) => d.code === 'DK_SORT_STRATEGY')
    .map((d) => {
      const x = d.details as { algorithm: string; reason: string }
      return `${x.algorithm}:${/collation ranks/.test(x.reason) ? 'ranks' : x.reason}`
    })

type Probe = { history: Map<string, RankState> }
const probe = (f: object) => ((f as Releasable)[PROBE] as () => Probe)()

/**
 * `n` rows: `s` over exactly `d` distinct strings (`''` and `v1`..; the first `d` rows hold each),
 * then repeats, collator-equal variants (`v01` = `v1` under `numeric`) and missing values.
 */
function rows(n: number, d: number, next: () => number): R[] {
  return Array.from({ length: n }, (_, i) => {
    const x = next()
    const k = i < d ? i : Math.floor(next() * d)
    const s = k === 0 ? '' : i >= d && x < 0.04 ? null : i >= d && x < 0.06 ? undefined : `v${k}`
    return {
      id: i,
      s: typeof s === 'string' && k > 9 && i >= d && x > 0.95 ? `v0${k}` : s,
      t: `c${Math.floor(next() * 6)}`,
      n: x > 0.97 ? null : Math.floor(next() * 50),
    }
  })
}

describe('sorting by narrowed collation ranks (#135)', () => {
  for (const [d, width] of [
    [6, 'Uint8Array'],
    [255, 'Uint8Array'],
    [300, 'Uint16Array'],
  ] as const) {
    it(`${d} distinct strings (${width}): asc / desc / multi equal the default comparator`, () => {
      const next = rng(d)
      const data = rows(12_000, d, next)
      const f = sorting({ debug: true })
      const t = createTable({
        data,
        rowKey: 'id',
        features: [f],
        onDiagnostic: (x) => seen.push(x),
      })
      for (const by of [
        [{ id: 's', desc: false }],
        [{ id: 's', desc: true }],
        [
          { id: 't', desc: false },
          { id: 's', desc: true },
        ],
        [
          { id: 's', desc: true },
          { id: 'n', desc: false },
        ],
        [
          { id: 's', desc: false },
          { id: 't', desc: true },
        ],
      ] as const) {
        t.setSorting(by as never)
        expect(ids(t)).toEqual(reference(data, by))
      }
      expect(probe(f).history.get('s')?.ranks.constructor.name).toBe(width)
      // The single-column sorts read the ranks as integer keys, and since #139 so does a sort by
      // string columns only, one pass per column (it compared them in a native sort: this line read
      // `native:ranks`); the first two reports: `s` asc, then `t` asc + `s` desc.
      expect(strategies()).toEqual(['counting:ranks', 'counting:ranks'])
    })
  }

  it('a column sorted already reads its ranks with tim (nearly sorted), ties stay in input order', () => {
    const data = Array.from({ length: 12_000 }, (_, i) => ({
      id: i,
      s: i % 500 === 0 ? null : `v${Math.floor(i / 40)}`,
      t: 'x',
      n: 0,
    }))
    const t = createTable({
      data,
      rowKey: 'id',
      features: [sorting({ debug: true })],
      onDiagnostic: (x) => seen.push(x),
    })
    t.toggleSort('s')
    expect(ids(t)).toEqual(reference(data, [{ id: 's', desc: false }]))
    expect(strategies()).toEqual(['tim:ranks'])
    t.toggleSort('s')
    expect(ids(t)).toEqual(reference(data, [{ id: 's', desc: true }]))
  })

  it('more than 65,535 distinct strings (Uint32Array), missing values last both ways', () => {
    const next = rng(65_536)
    const data = rows(70_000, 66_000, next)
    const f = sorting()
    const t = createTable({ data, rowKey: 'id', features: [f] })
    t.toggleSort('s')
    expect(ids(t)).toEqual(reference(data, [{ id: 's', desc: false }]))
    expect(probe(f).history.get('s')?.ranks).toBeInstanceOf(Uint32Array)
    t.toggleSort('s')
    expect(ids(t)).toEqual(reference(data, [{ id: 's', desc: true }]))
    t.setSorting([
      { id: 't', desc: true },
      { id: 's', desc: false },
    ])
    expect(ids(t)).toEqual(
      reference(data, [
        { id: 't', desc: true },
        { id: 's', desc: false },
      ]),
    )
  })

  it('a mixed-type column is not ranked: the comparator orders it by type rank', () => {
    const data = Array.from({ length: 12_000 }, (_, i) => ({
      id: i,
      s: i % 7 === 0 ? i : i % 11 === 0 ? null : `v${i % 300}`,
      t: 'x',
      n: 0,
    }))
    const f = sorting()
    const t = createTable({ data, rowKey: 'id', features: [f] })
    t.toggleSort('s')
    expect(ids(t)).toEqual(reference(data, [{ id: 's', desc: false }]))
    t.toggleSort('s')
    expect(ids(t)).toEqual(reference(data, [{ id: 's', desc: true }]))
    expect(probe(f).history.has('s')).toBe(false)
  })

  it('data versions whose distinct count crosses a width boundary: as a cold sort', () => {
    const next = rng(255)
    let data = rows(12_000, 200, next)
    const f = sorting()
    const t = createTable({ data, rowKey: 'id', features: [f] })
    t.setSorting([{ id: 's', desc: true }])
    expect(ids(t)).toEqual(reference(data, [{ id: 's', desc: true }]))
    const widths: string[] = []
    for (const d of [255, 256, 70_000, 65_535, 300, 20]) {
      // Rows edited in place and passed in a new array, so that `d` strings are present.
      data = data.slice()
      const fresh = rows(Math.max(d + 100, 12_000), d, next)
      for (let i = 0; i < fresh.length; i++) {
        const row = data[i]
        if (row) row.s = (fresh[i] as R).s
        else data.push(fresh[i] as R)
      }
      data.length = fresh.length
      t.setOptions({ data })
      for (const by of [[{ id: 's', desc: true }], [{ id: 's', desc: false }]] as const) {
        t.setSorting(by as never)
        expect(ids(t)).toEqual(reference(data, by))
      }
      widths.push(probe(f).history.get('s')?.ranks.constructor.name as string)
    }
    expect(widths).toEqual([
      'Uint8Array',
      'Uint16Array',
      'Uint32Array',
      'Uint16Array',
      'Uint16Array',
      'Uint8Array',
    ])
  })
})

// The randomised differential (#135): an incremental table (rank state, filter folds and search
// state carried across data versions and sort changes) against a cold table with the same state.
describe('narrowed ranks, randomised against a cold table (#135)', () => {
  type T = ReturnType<typeof make>
  const make = (data: R[]) =>
    createTable({
      data,
      rowKey: 'id',
      features: [columnFilters(), search(), sorting()],
      onDiagnostic() {},
    })

  async function cold(data: R[], from: T) {
    const t = make(data)
    const state = from.getState() as {
      sorting: { by: By }
      columnFilters: Record<string, unknown>
      search: { query: string }
    }
    for (const [id, filter] of Object.entries(state.columnFilters)) {
      t.setColumnFilter(id as never, filter as never)
    }
    t.setSorting(state.sorting.by as never)
    if (state.search.query) await t.setSearch(state.search.query)
    return ids(t)
  }

  it('sort / filter / search / data edits in random order equal a cold table', async () => {
    const next = rng(1350)
    const pick = <X>(xs: readonly X[]) => xs[Math.floor(next() * xs.length)] as X
    let checks = 0
    for (let run = 0; run < 6; run++) {
      let data = rows(10_000 + Math.floor(next() * 3000), pick([6, 250, 260, 3000]), next)
      const t = make(data)
      for (let step = 0; step < 14; step++) {
        const op = next()
        if (op < 0.3) {
          const by: { id: 's' | 't' | 'n'; desc: boolean }[] = []
          for (const id of ['s', 't', 'n'] as const) {
            if (next() < 0.5) by.push({ id, desc: next() < 0.5 })
          }
          t.setSorting((next() < 0.5 ? by.reverse() : by) as never)
        } else if (op < 0.45) {
          t.toggleSort(pick(['s', 't'] as const), { multi: next() < 0.5 })
        } else if (op < 0.55) {
          const col = pick(['s', 't'] as const)
          t.setColumnFilter(
            col,
            (next() < 0.3
              ? undefined
              : { type: 'contains', value: pick(['v1', 'C', 'v', '2']) }) as never,
          )
        } else if (op < 0.65) {
          await t.setSearch(pick(['', 'v12', 'c3', 'v 1']))
        } else {
          // A new data version: rows mutated in place, inserted, removed, or a new distinct count.
          data = data.slice()
          const kind = next()
          if (kind < 0.4) {
            for (let e = 0; e < 5; e++) {
              const row = data[Math.floor(next() * data.length)] as R
              row.s = next() < 0.2 ? null : `v${Math.floor(next() * 400)}`
            }
          } else if (kind < 0.6) {
            data.splice(
              Math.floor(next() * data.length),
              0,
              ...rows(50, 400, next).map((r, i) => ({
                ...r,
                id: 1e6 + step * 100 + i + run * 1e4,
              })),
            )
          } else if (kind < 0.8) {
            data.splice(Math.floor(next() * data.length), 200)
          } else {
            const d = pick([6, 255, 256, 900])
            for (const row of data) row.s = `v${Math.floor(next() * d)}`
          }
          t.setOptions({ data })
        }
        expect(ids(t)).toEqual(await cold(data, t))
        checks++
      }
    }
    expect(checks).toBe(84)
  }, 60_000)
})
