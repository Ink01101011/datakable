import { ExSearch } from 'ex-search'
import { describe, expect, it } from 'vitest'
import { ENGINE_BYTES, keptBytes, unfixed } from './search-index'

// R F2 (#136): `keptBytes` reads ex-search 2.2's private `_dicts` to count a key's dictionary in
// the word-index allowance. This pins the shape against the installed ex-search (a bump that
// renames or reshapes it fails here, loudly), and checks that a missing or reshaped field never
// throws and is counted as more than any engine keeps (the block is then matched per call).
// X230 (ex-search 2.3.0): a kept engine is made with `immutableData`, its dictionaries are then
// `fixed`, and `unfixed` reads that to give an item only the keys ex-search still reads. Pinned
// here too, with what ex-search reads from data that was emptied after the first search.

type I = { i: number; status: string; name: string }
const ROWS = 2048
const STATUS = ['active', 'pending review', 'closed', 'on hold', 'archived']
const items = (): I[] =>
  Array.from({ length: ROWS }, (_, i) => ({
    i,
    status: STATUS[i % 5] as string,
    name: `user ${i} x${(i * 7919) % 1000}`,
  }))
const keys = [
  { name: 'status' as const, weight: 1 },
  { name: 'name' as const, weight: 0.5 },
]
/** An engine as DataKable keeps a block's: its first word-mode search ran, its data emptied. */
const kept = (immutableData = true) => {
  const e = new ExSearch<I>({
    keys,
    fuzzyMode: 'word',
    caseSensitive: true,
    immutableData,
  }).setData(items())
  e.search('activ')
  return e
}
/** What `run` counted for the cells (engine + groups, then per key the words): any numbers. */
const counted = [ENGINE_BYTES + 512, 0, 9000]

describe('keptBytes: the dictionaries of ex-search 2.2 (R F2)', () => {
  it('the installed ex-search keeps `_dicts`: per key a dictionary (ids, texts) or null', () => {
    const e = kept() as unknown as { _dicts: unknown }
    const dicts = e._dicts as { ids: unknown; texts: unknown }[] | null
    expect(Array.isArray(dicts)).toBe(true)
    expect(dicts).toHaveLength(keys.length)
    // `status` repeats (5 texts over 2,048 rows): a dictionary; `name` is distinct: none.
    const [status, name] = dicts as [{ ids: ArrayBufferView; texts: string[] }, unknown]
    expect(ArrayBuffer.isView(status.ids)).toBe(true)
    expect(status.ids.byteLength).toBeGreaterThanOrEqual(ROWS)
    expect(Array.isArray(status.texts)).toBe(true)
    expect([...status.texts].sort()).toEqual([...STATUS].sort())
    expect(name).toBeNull()
    // The count reads it: the dictionary instead of the key's words.
    const bytes =
      status.ids.byteLength + 48 * status.texts.length + 2 * status.texts.join('').length
    expect(keptBytes(e as never, counted)).toBe((counted[0] as number) + bytes + 9000)
  })

  it('a missing or reshaped `_dicts` never throws and is never counted low', () => {
    const shapes: unknown[] = [
      undefined,
      {},
      'x',
      [{}, null],
      [{ ids: 5, texts: [] }, null],
      [{ ids: new Uint8Array(1), texts: 'abc' }, null],
      [{ ids: new Uint16Array(ROWS) }, null],
    ]
    for (const shape of shapes) {
      const e = kept() as unknown as { _dicts: unknown }
      e._dicts = shape
      const got = keptBytes(e as never, counted)
      expect(got, JSON.stringify(shape)).toBe(Number.POSITIVE_INFINITY)
    }
    // Renamed: no `_dicts` at all.
    const e = kept() as unknown as Record<string, unknown>
    delete e._dicts
    expect(keptBytes(e as never, counted)).toBe(Number.POSITIVE_INFINITY)
    // A getter that throws.
    const g = kept() as unknown as object
    Object.defineProperty(g, '_dicts', {
      get() {
        throw new Error('private')
      },
    })
    expect(keptBytes(g as never, counted)).toBe(Number.POSITIVE_INFINITY)
  })

  it('`immutableData` makes a dictionary `fixed`; `unfixed` lists the keys without one', () => {
    const dicts = (e: unknown) => (e as { _dicts: ({ fixed: unknown } | null)[] })._dicts
    expect(dicts(kept())[0]?.fixed).toBe(true)
    expect(dicts(kept(false))[0]?.fixed).toBe(false)
    // `status` has a fixed dictionary: only `name` is read from a row.
    expect(unfixed(kept() as never, [0, 1])).toEqual([1])
    // Not fixed (the option off, or an ex-search without it), reshaped or missing: every key.
    expect(unfixed(kept(false) as never, [0, 1])).toEqual([0, 1])
    for (const shape of [undefined, null, {}, 'x', [{}, null], [{ fixed: 1 }, { fixed: 'true' }]]) {
      const e = kept() as unknown as { _dicts: unknown }
      e._dicts = shape
      expect(unfixed(e as never, [0, 1]), JSON.stringify(shape)).toEqual([0, 1])
    }
  })

  // What search-index.ts `run` relies on for a kept block (ex-search #29): after the first search
  // a key with a fixed dictionary is scored from its ids, so an item needs only the other keys,
  // and only the rows of `within` need an item at all.
  it('a fixed key is never read again: items with the other keys only give the same hits', () => {
    const all = items()
    const reads = { status: 0, name: 0 }
    const data = { length: ROWS } as { length: number; [j: number]: I | Partial<I> }
    for (let j = 0; j < ROWS; j++) data[j] = all[j] as I
    const e = new ExSearch<I>({
      keys,
      fuzzyMode: 'word',
      caseSensitive: true,
      immutableData: true,
    }).setData(data as never)
    const whole = new ExSearch<I>({ keys, fuzzyMode: 'word', caseSensitive: true }).setData(all)
    e.search('activ')
    for (let j = 0; j < ROWS; j++) delete data[j]
    const within = Array.from({ length: 300 }, (_, j) => j * 5 + 2)
    for (const q of ['activ', 'pendng', 'x7', 'user', 'closed', 'on hold', 'zzz']) {
      for (const j of within) {
        const o = { i: j } as Partial<I>
        Object.defineProperty(o, 'name', {
          enumerable: true,
          get() {
            reads.name++
            return (all[j] as I).name
          },
        })
        Object.defineProperty(o, 'status', {
          get() {
            reads.status++
            return 'never read'
          },
        })
        data[j] = o
      }
      const got = e.search(q, { within }).map((h) => [h.i, h.score])
      const want = whole.search(q, { within }).map((h) => [h.i, h.score])
      expect(got, q).toEqual(want)
      for (const j of within) delete data[j]
    }
    expect(reads.status).toBe(0)
    expect(reads.name).toBeGreaterThan(0)
  })
})
