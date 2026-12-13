import { ExSearch } from 'ex-search'
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { ENGINE_BYTES, keptBytes, wordIndexBytes } from './search-index'

// R F1, #136: the word-index cap counts what ex-search's word index keeps from the texts of a
// block (`wordIndexBytes` per cell, 16 bytes per 64 cells with any, an engine's fixed cost) and,
// from ex-search 2.2, the dictionary a key whose texts repeat keeps instead (`keptBytes`). This
// checks that count against the memory an engine really retains once its first search ran, for
// short and long cells, unusual whitespace and repeating values. Runs in the `core-memory` project
// (--expose-gc). X230 (ex-search 2.3.0): a kept engine is made with `immutableData` (its
// dictionaries are `fixed`), so every shape is measured that way, and without it as before.

type Mem = { heapUsed: number; arrayBuffers: number }
const { process, gc } = globalThis as unknown as {
  process: { memoryUsage(): Mem }
  gc?: () => void
}
if (typeof gc !== 'function') throw new Error('word-index.gc.test.ts needs --expose-gc')

const used = () => {
  let last = -1
  for (let i = 0; i < 12; i++) {
    gc()
    const m = process.memoryUsage()
    if (i >= 3 && m.arrayBuffers === last) return m.heapUsed + m.arrayBuffers
    last = m.arrayBuffers
  }
  const m = process.memoryUsage()
  return m.heapUsed + m.arrayBuffers
}

/** ex-search's word index bytes for one cell (`buildWordIndex`, 2.1.1 to 2.3.0), exactly. */
function layoutBytes(v: string): number {
  const space = (c: number) => /\s/.test(String.fromCharCode(c))
  const varint = (x: number) => (x < 128 ? 1 : x < 16_384 ? 2 : 3)
  const n = v.length
  let bytes = 0
  let words = 0
  let start = 0
  let end = 0
  for (let i = 0; ; ) {
    while (i < n && space(v.charCodeAt(i))) i++
    if (i === n) break
    const s = i
    while (i < n && !space(v.charCodeAt(i))) i++
    const gap = s - end
    bytes += !words++
      ? varint(s)
      : varint((s - start) * 2 + (gap > 1 ? 1 : 0)) + (gap > 1 ? varint(gap) : 0)
    start = s
    end = i
  }
  const t = n - end
  if (!words || (words < 2 && !start && !t)) return 0
  if (t) bytes += varint(t)
  return bytes + varint(bytes * 2 + (t ? 1 : 0))
}

const W = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel', 'india']
const words = (i: number, k: number) =>
  Array.from({ length: k }, (_, j) => W[(i * 31 + j * 7) % W.length]).join(' ')
/** 400 two-syllable words; `distinct(i, k)`: k of them, picked by `i` (rows rarely repeat). */
const SYL = ['ma', 'ri', 'lo', 'pez', 'ka', 'to', 'sa', 'na', 'ki', 'mo']
const SYL2 = ['ru', 'te', 'shi', 'ra', 'no', 'be', 'gu', 'da', 'yo', 'el']
const VOCAB = SYL.flatMap((a) => SYL2.flatMap((b) => [a + b, b + a, a + a + b, b + b + a]))
const distinct = (i: number, k: number) =>
  Array.from({ length: k }, (_, j) => {
    let x = Math.imul(i + 1, 2654435761) ^ Math.imul(j + 1, 40503)
    x = Math.imul(x ^ (x >>> 15), 2246822507)
    return VOCAB[((x ^ (x >>> 13)) >>> 0) % VOCAB.length]
  }).join(' ')
const ROWS = 50_000
/** Engines measured together: the reading noise is shared out. */
const ENGINES = 4

/**
 * Cell texts of two keys (already folded, as DataKable hands them to ex-search). From ex-search
 * 2.2 a key whose texts repeat (at most one distinct text per 16 rows) keeps a dictionary instead
 * of words (#136): the 9-word, status and city shapes.
 */
const SHAPES: Record<string, [(i: number) => string, (i: number) => string]> = {
  'two or three words': [(i) => distinct(i, 2 + (i % 2)), (i) => distinct(i + 1, 2)],
  '10 words': [(i) => distinct(i, 10), (i) => distinct(i + 1, 2)],
  '30 words': [(i) => distinct(i, 30), (i) => distinct(i + 1, 2)],
  '100 words': [(i) => distinct(i, 100), (i) => distinct(i + 1, 2)],
  'one word (nothing kept)': [(i) => `w${i}`, (i) => `v${i}`],
  'padded, tabs, double spaces, nbsp': [
    (i) => ` ${distinct(i, 2)}\t\t${distinct(i + 1, 2)}  x y${i % 3 ? ' ' : ''}`,
    (i) => distinct(i + 1, 2),
  ],
  'words over 63 characters': [
    (i) => `${'a'.repeat(70 + (i % 9))} ${'b'.repeat(80)} c${i}`,
    (i) => distinct(i + 1, 2),
  ],
  'repeating: two or three of 9 words, both keys': [
    (i) => words(i, 2 + (i % 2)),
    (i) => words(i, 2),
  ],
  'repeating: a status and distinct text': [
    (i) => ['active', 'pending review', 'closed', 'on hold', 'archived'][i % 5] as string,
    (i) => distinct(i, 3),
  ],
  'repeating: 3,000 two-word cities and distinct text': [
    (i) => `${distinct(i % 3000, 1)} city${i % 3000}`,
    (i) => distinct(i, 3),
  ],
}

/** A fresh copy of a string (no rope, no slice of another string). */
const fresh = (v: string) => JSON.parse(JSON.stringify(v)) as string

describe('kept engine bytes: the estimate against retained memory (R F1, #136)', () => {
  for (const [name, c0, c1, immutableData] of Object.entries(SHAPES).flatMap(([name, [c0, c1]]) => [
    [name, c0, c1, false] as const,
    [`${name}, immutableData`, c0, c1, true] as const,
  ])) {
    it(name, () => {
      const keys = [
        { name: 'c0' as const, weight: 1 },
        { name: 'c1' as const, weight: 0.5 },
      ]
      type I = { i: number; c0: string; c1: string }
      // Each engine its own texts (a different first letter): V8 internalizes the texts ex-search
      // 2.2 keys its dictionaries by, so equal texts would be shared between engines.
      const items = (e: number): I[] =>
        Array.from({ length: ROWS }, (_, i) => ({
          i,
          c0: fresh(`${'pqrsw'[e]}${c0(i)}`),
          c1: fresh(`${'pqrsw'[e]}${c1(i)}`),
        }))
      // What `run` counts for the cells of this data (two keys: cell id = row * 2 + key): the
      // engine and the groups, then per key.
      const counted = [ENGINE_BYTES, 0, 0]
      let group = -1
      const sample = items(0)
      for (let r = 0; r < ROWS; r++) {
        for (const [k, key] of keys.entries()) {
          const c = wordIndexBytes(sample[r]?.[key.name] as string)
          const z = (r * keys.length + k) >>> 6
          if (c) counted[k + 1] = (counted[k + 1] as number) + c
          if (c && z !== group) counted[0] = (counted[0] as number) + 16
          if (c) group = z
        }
      }
      const make = (e: number) =>
        new ExSearch<I>({ keys, fuzzyMode: 'word', caseSensitive: true, immutableData }).setData(
          items(e),
        )
      // Warm-up on another engine over the same texts, alive through both readings (a dead index
      // is not always released before the first): compiled code, inline caches and flattened
      // strings are not the index.
      const warm = make(4)
      warm.search('zzzzz')
      const before = used()
      // As DataKable does: the items are built for the first search, which builds the word index
      // and the dictionaries, and emptied after it (what stays is what the engine keeps).
      const engines = Array.from({ length: ENGINES }, (_, j) => {
        const e = make(j)
        e.search('zzzzz')
        ;(e as unknown as { _data: I[] })._data.length = 0
        return e
      })
      const retained = Math.round((used() - before) / ENGINES)
      expect(warm.search('zzzzz')).toEqual([])
      const estimate = keptBytes(engines[0] as never, counted)
      const dicts = (engines[0] as unknown as { _dicts: unknown[] | null })._dicts
      console.info(
        `[kept engine] ${name}: ${ROWS} rows x 2 cells, dictionaries ${dicts ? dicts.map(Boolean) : 'none'}, retained ${retained} B per engine, estimate ${estimate} B (${((retained / estimate - 1) * 100).toFixed(1)} %)`,
      )
      // The count is an upper bound of what an engine keeps (`layoutBytes` below is the exact word
      // index): at least what an engine retains, less the heap's reading noise (16 KB), and at most
      // a third more.
      expect(estimate, `retained ${retained}, estimate ${estimate}`).toBeGreaterThan(
        retained - 16_384,
      )
      expect(estimate, `retained ${retained}, estimate ${estimate}`).toBeLessThan(
        retained * 1.35 + 16_384,
      )
      expect(engines[0]?.search('zzzzz')).toEqual([])
      // Several engines over long text with full GCs between readings: over 5 s on a CI runner.
    }, 60_000)
  }

  it('wordIndexBytes is never below the exact layout, and close above it (property)', () => {
    const piece = fc.constantFrom(
      'a',
      'ab',
      'hotel',
      'x'.repeat(70),
      ' ',
      '  ',
      '\t',
      '\u00a0',
      '\u3000',
      'é',
    )
    fc.assert(
      fc.property(fc.array(piece, { maxLength: 120 }), (parts) => {
        const v = parts.join('')
        const exact = layoutBytes(v)
        const est = wordIndexBytes(v)
        expect(est, JSON.stringify(v)).toBeGreaterThanOrEqual(exact)
        if (exact === 0) expect(est === 0 || /\s/.test(v)).toBe(true)
      }),
      { numRuns: 2000 },
    )
    expect(wordIndexBytes('ada')).toBe(0)
    expect(wordIndexBytes('ada lovelace')).toBe(3) // exact: 3
    expect(wordIndexBytes(words(0, 30))).toBe(33) // exact: 31
  })
})
