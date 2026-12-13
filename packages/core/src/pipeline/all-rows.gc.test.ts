import { describe, expect, it } from 'vitest'
import { defineFeature } from '../feature/define'
import type { AnyFeature } from '../feature/types'
import { columnFilters } from '../features/column-filters/index'
import { search } from '../features/search/search'
import { sorting } from '../features/sorting/sorting'
import { createTable } from '../table/create-table'

// #135: the input of the first step is `[0, 1, …, n - 1]`, 4 bytes per data row (0.38 MB at 100k
// rows). Once a first step has answered with another array (a filter that removed rows), nothing
// reads it until that step runs again: the step memo is keyed by the data array instead, and the
// array is held weakly, so it is the same one for as long as anything holds it.
// (core-memory project: a forked worker with --expose-gc. A WeakRef keeps its target to the end
// of the task that made or read it: every reading here is taken in a later task. In a browser
// two interactions are always tasks apart.)
const { gc } = globalThis as unknown as { gc?: () => void }
if (typeof gc !== 'function') throw new Error('all-rows.gc.test.ts needs --expose-gc (core-memory)')

const task = () => new Promise((resolve) => setTimeout(resolve, 0))
const collected = async () => {
  await task()
  for (let k = 0; k < 4; k++) gc()
}

type R = { id: number; age: number | null; name: string; city: string }
const CITIES = ['Bangkok', 'Chiang Mai', 'Zürich', 'São Paulo', 'Oslo', 'Lima']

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

describe('the all-rows index array (#135)', () => {
  it('is not kept once the first step answered with another array, and that step stays memoised', async () => {
    const N = 50_000
    const data = Array.from({ length: N }, (_, i) => ({ id: i }))
    let input: WeakRef<Uint32Array> | undefined
    let runs = 0
    let last: { length: number; first: number; end: number } | undefined
    const first = defineFeature({
      name: 'first',
      stage: 'filter',
      initialState: () => ({ keep: 10 }),
      createApi: (ctx) => ({ setKeep: (keep: number) => ctx.setState({ keep }) }),
      rowModel: (indices, state) => {
        runs++
        input = new WeakRef(indices)
        last = {
          length: indices.length,
          first: indices[0] as number,
          end: indices[indices.length - 1] as number,
        }
        return indices.slice(0, state.keep)
      },
    }) as AnyFeature
    let later = 0
    const second = defineFeature({
      name: 'second',
      stage: 'sort',
      initialState: () => ({ on: false }),
      createApi: (ctx) => ({ setOn: (on: boolean) => ctx.setState({ on }) }),
      rowModel: (indices) => {
        later++
        return indices
      },
    }) as AnyFeature
    const t = createTable({ data, rowKey: 'id', features: [first, second] })
    const api = t as unknown as { setKeep(n: number): void; setOn(on: boolean): void }
    expect(t.getRowModel().rows).toHaveLength(10)
    expect(runs).toBe(1)
    await collected()
    expect(input?.deref()).toBeUndefined()

    // Another step's state changes: the first step is served from its memo, without its input.
    api.setOn(true)
    expect(t.getRowModel().rows).toHaveLength(10)
    expect([runs, later]).toEqual([1, 2])
    await collected()
    expect(input?.deref()).toBeUndefined()
    // `explain()` still reports what went into the step.
    const step = t.explain().steps[0]
    expect([step?.input, step?.output, step?.cached]).toEqual([N, 10, true])
    expect(t.explainRow(N - 1).removedBy).toBe('first')
    expect(t.explainRow(3).removedBy).toBeUndefined()

    // Its own state changes: it runs again, over every row.
    api.setKeep(20)
    expect(
      t.getRowModel().rows.map((r: { original: unknown }) => (r.original as { id: number }).id),
    ).toEqual(Array.from({ length: 20 }, (_, i) => i))
    expect(runs).toBe(2)
    expect(last).toEqual({ length: N, first: 0, end: N - 1 })
    expect(t.getData()).toBe(data)
  })

  it('is the same array, run after run, for as long as something holds it', async () => {
    const data = Array.from({ length: 1000 }, (_, i) => ({ id: i }))
    const seen: Uint32Array[] = []
    const first = defineFeature({
      name: 'first',
      stage: 'filter',
      initialState: () => ({ keep: 10 }),
      createApi: (ctx) => ({ setKeep: (keep: number) => ctx.setState({ keep }) }),
      rowModel: (indices, state) => {
        seen.push(indices)
        return indices.slice(0, state.keep)
      },
    }) as AnyFeature
    const t = createTable({ data, rowKey: 'id', features: [first] })
    t.getRowModel()
    await collected()
    ;(t as unknown as { setKeep(n: number): void }).setKeep(20)
    expect(t.getRowModel().rows).toHaveLength(20)
    expect(seen).toHaveLength(2)
    expect(seen[1]).toBe(seen[0])
  })

  it('a first step that keeps every row hands the same array on, run after run', async () => {
    const data = Array.from({ length: 1000 }, (_, i) => ({ id: i }))
    const seen: Uint32Array[] = []
    const spy = defineFeature({
      name: 'spy',
      stage: 'sort',
      initialState: () => ({ n: 0 }),
      createApi: (ctx) => ({ bump: () => ctx.setState((s) => ({ n: s.n + 1 })) }),
      rowModel: (indices) => {
        seen.push(indices)
        return indices
      },
    }) as AnyFeature
    const t = createTable({ data, rowKey: 'id', features: [columnFilters(), spy] })
    t.getRowModel()
    await collected()
    ;(t as unknown as { bump(): void }).bump()
    t.getRowModel()
    expect(seen).toHaveLength(2)
    expect(seen[1]).toBe(seen[0])
    expect(seen[0]).toHaveLength(1000)
    // A filter that removes rows, then none: every row again, in an array of that state.
    t.setColumnFilter('id', { type: 'range', value: { min: 990 } })
    expect(t.getRowModel().rows).toHaveLength(10)
    await collected()
    t.setColumnFilter('id', undefined)
    t.getRowModel()
    ;(t as unknown as { bump(): void }).bump()
    t.getRowModel()
    expect(seen).toHaveLength(5)
    expect(seen[4]).toBe(seen[3])
    expect(Array.from(seen[4] as Uint32Array)).toEqual(Array.from(seen[0] as Uint32Array))
  })

  // Exactness: a table that lives through filters, sorts, queries and new data, with a full
  // collection between the steps, shows what a table built for that state shows.
  for (const [n, steps] of [
    [600, 60],
    [12_000, 14],
  ] as const) {
    it(`randomised differential against a cold table, collections between the steps (${n} rows)`, async () => {
      const rand = rng(135 + n)
      const pick = <X>(xs: readonly X[]) => xs[Math.floor(rand() * xs.length)] as X
      const make = (): R[] =>
        Array.from({ length: n }, (_, i) => ({
          id: i,
          age: rand() < 0.05 ? null : Math.floor(rand() * 80),
          name: `user ${Math.floor(rand() * n * 2)}`,
          city: pick(CITIES),
        }))
      const build = (rows: R[], state?: Record<string, unknown>) =>
        createTable({
          data: rows,
          rowKey: 'id',
          features: [columnFilters(), search(), sorting()],
          onDiagnostic() {},
          ...(state ? { initialState: state as never } : {}),
        })
      const settled = async (t: { getRowModel(): { status: string } }) => {
        for (let k = 0; k < 500 && t.getRowModel().status !== 'idle'; k++) await task()
        expect(t.getRowModel().status).toBe('idle')
      }
      let data = make()
      const t = build(data)
      t.getRowModel()
      for (let s = 0; s < steps; s++) {
        const op = Math.floor(rand() * 7)
        if (op === 0) {
          t.setColumnFilter(
            'age',
            rand() < 0.3
              ? undefined
              : { type: 'range', value: { min: Math.floor(rand() * 60) } as never },
          )
        } else if (op === 1) {
          t.setColumnFilter(
            'city',
            rand() < 0.3 ? undefined : { type: 'contains', value: pick(['a', 'o', 'ü', 'li']) },
          )
        } else if (op === 2) t.toggleSort(pick(['name', 'city', 'age'] as const))
        else if (op === 3) t.toggleSort(pick(['name', 'city', 'age'] as const), { multi: true })
        else if (op === 4) await t.setSearch(pick(['', 'user 1', 'usr', 'oslo', 'bangkk']))
        else if (op === 5) t.resetColumnFilters()
        else {
          // New data: a new array, some rows edited in place, some replaced, one removed.
          const next = data.slice()
          for (let k = 0; k < 5; k++) {
            const r = pick(next)
            r.name = `user ${Math.floor(rand() * n * 2)}`
            r.age = Math.floor(rand() * 80)
          }
          const at = Math.floor(rand() * next.length)
          next[at] = { ...(next[at] as R), city: pick(CITIES) }
          next.splice(Math.floor(rand() * next.length), 1)
          data = next
          t.setOptions({ data })
        }
        await settled(t)
        if (rand() < 0.7) await collected()
        const cold = build(
          data.map((r) => ({ ...r })),
          t.getState(),
        )
        await settled(cold)
        const got = t.getRowModel()
        const want = cold.getRowModel()
        expect(got.filteredCount, `step ${s} (op ${op})`).toBe(want.filteredCount)
        expect(
          got.rows.map((r) => r.original.id),
          `step ${s} (op ${op})`,
        ).toEqual(want.rows.map((r) => r.original.id))
        cold.destroy()
      }
      t.destroy()
    })
  }
})
