import { ExSearch } from 'ex-search'
import { describe, expect, it } from 'vitest'
import { ENGINE_BYTES, keptBytes } from './search-index'

// R F2 (#136): `keptBytes` reads ex-search 2.2's private `_dicts` to count a key's dictionary in
// the word-index allowance. This pins the shape against the installed ex-search (a bump that
// renames or reshapes it fails here, loudly), and checks that a missing or reshaped field never
// throws and is counted as more than any engine keeps (the block is then matched per call).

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
const kept = () => {
  const e = new ExSearch<I>({ keys, fuzzyMode: 'word', caseSensitive: true }).setData(items())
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
})
