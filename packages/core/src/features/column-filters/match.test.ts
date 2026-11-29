import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Diagnostic } from '../../diagnostics/types'
import { createTable } from '../../table/create-table'
import { columnFilters } from './index'
import { fold } from './match'

let seen: Diagnostic[]
const onDiagnostic = (d: Diagnostic) => {
  seen.push(d)
}

beforeEach(() => {
  seen = []
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'groupCollapsed').mockImplementation(() => {})
  vi.spyOn(console, 'groupEnd').mockImplementation(() => {})
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

type R = { id: number; age: number }
const rows: R[] = [
  { id: 0, age: 36 },
  { id: 1, age: 17 },
  { id: 2, age: 52 },
]

const filtered = (id: keyof R, filter: unknown) => {
  const t = createTable({
    data: rows,
    rowKey: 'id',
    onDiagnostic,
    columns: [{ key: 'id' }, { key: 'age' }],
    features: [columnFilters()],
  })
  t.setColumnFilter(id, filter as never)
  return t.getRowModel().rows.map((r) => r.original.id)
}

const mismatch = () => seen.filter((d) => d.code === 'DK_FILTER_TYPE_MISMATCH')

describe('#91: a NaN filter value is reported, never silent', () => {
  it.each([
    ['min', { min: Number.NaN }],
    ['max', { max: Number.NaN }],
    ['min with a valid max', { min: Number.NaN, max: 40 }],
  ])('a NaN range bound (%s) is a malformed range-bound (source: filter)', (_, value) => {
    expect(filtered('age', { type: 'range', value })).toEqual([])
    expect(mismatch()).toHaveLength(1)
    expect(mismatch()[0]?.details).toMatchObject({
      source: 'filter',
      filter: 'range',
      received: 'number(NaN)',
      count: 0,
    })
    expect(mismatch()[0]?.details.expected).toMatch(/bound/)
  })

  it('equals(NaN) is a malformed filter value too (NaN equals no cell)', () => {
    expect(filtered('age', { type: 'equals', value: Number.NaN })).toEqual([])
    expect(mismatch()).toHaveLength(1)
    expect(mismatch()[0]?.details).toMatchObject({
      source: 'filter',
      filter: 'equals',
      received: 'number(NaN)',
    })
    expect(mismatch()[0]?.details.expected).toMatch(/NaN/)
  })

  it('valid numeric bounds and equals still filter normally, with no diagnostic', () => {
    expect(filtered('age', { type: 'range', value: { min: 18 } })).toEqual([0, 2])
    expect(filtered('age', { type: 'equals', value: 17 })).toEqual([1])
    expect(mismatch()).toEqual([])
  })
})

// R3 (2.3.0): `fold` skips `normalize('NFC')` for a lower-cased string with no code unit from
// U+0300 (the first combining mark): such a string is in NFC already. `normalize` took half the
// time of folding a column (100k mixed-case ASCII texts: 4.7 ms with it, 2.4 ms without).
describe('contains: fold is toLowerCase + NFC for every string', () => {
  const spec = (s: string) => s.toLowerCase().normalize('NFC')

  it('every UTF-16 code unit alone, after a letter, and before a combining mark', () => {
    let checked = 0
    for (let c = 0; c <= 0xffff; c++) {
      const ch = String.fromCharCode(c)
      for (const s of [ch, `A${ch}`, `${ch}\u0301`, `e${ch}\u0323\u0301`, `${ch}É`]) {
        if (fold(s) !== spec(s)) throw new Error(`fold differs for U+${c.toString(16)}: ${s}`)
        checked++
      }
    }
    expect(checked).toBe(65_536 * 5)
  })

  it('every pair of code units below U+0300 is in NFC (what the short cut relies on)', () => {
    let changed = 0
    for (let a = 0; a < 0x300; a++) {
      for (let b = 0; b < 0x300; b++) {
        const s = String.fromCharCode(a, b)
        if (s.normalize('NFC') !== s) changed++
      }
    }
    expect(changed).toBe(0)
  })

  it('random strings over scripts, marks, surrogate pairs and lone surrogates', () => {
    let seed = 2307
    const next = () => {
      seed = (seed + 0x6d2b79f5) >>> 0
      let t = seed
      t = Math.imul(t ^ (t >>> 15), t | 1)
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
    // ASCII, Latin-1, Latin Extended (İ, ǅ), combining marks, Greek (final sigma), Thai, Hangul
    // jamo (composed by NFC), compatibility forms (ﬀ, Å as Angstrom), surrogates.
    const ranges = [
      [0x20, 0x7f],
      [0xa0, 0x100],
      [0x100, 0x250],
      [0x2f0, 0x370],
      [0x370, 0x400],
      [0xe00, 0xe5c],
      [0x1100, 0x1200],
      [0x2100, 0x2140],
      [0xfb00, 0xfb07],
      [0xd800, 0xe000],
    ] as const
    for (let k = 0; k < 20_000; k++) {
      let s = ''
      const len = Math.floor(next() * 8)
      for (let i = 0; i < len; i++) {
        const [lo, hi] = ranges[Math.floor(next() * ranges.length)] as readonly [number, number]
        s += String.fromCharCode(lo + Math.floor(next() * (hi - lo)))
      }
      if (fold(s) !== spec(s)) throw new Error(`fold differs for ${JSON.stringify(s)}`)
    }
  })
})
