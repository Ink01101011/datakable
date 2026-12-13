// Writes docs/assets/sort-two-columns-2.4.json, the spec of the 2.4.0 chart, from
// docs/eval-data/2.4.0-node22.jsonl: `node docs/eval-data/chart-2.4.0.mjs`.
// The data file was written on 2026-12-13, Node 22.22.3, by
//   node scripts/perf/compare.mjs --out docs/eval-data/2.4.0-node22.jsonl \
//     scripts/perf/sort-two-columns.mjs 21 v220=<a directory with datakable, @datakable/core and
//     @datakable/react 2.2.0 installed> v230=<the same with 2.3.0> head=packages/datakable \
//     -- 500000 6 mixed
// (head: feat/release-2.4.0 at b0797f9, built; 21 fresh processes per version, run in turn; the
// load average of each process start is in the file). The chart is then drawn by
// docs/assets/build_chart.py (a copy of the readme-showcase skill's) and quantized (format the
// spec first: `npx biome format --write docs/assets/sort-two-columns-2.4.json`):
//   python3 docs/assets/build_chart.py docs/assets/sort-two-columns-2.4.json \
//     docs/assets/sort-two-columns-2.4 --root .
//   python3 docs/assets/quantize_png.py docs/assets/sort-two-columns-2.4.png \
//     docs/assets/sort-two-columns-2.4-light.png
// with FONTCONFIG_FILE naming docs/assets/fonts (as scripts/readme-hero.mjs does), so the PNG
// has the Patrick Hand subset. Every number drawn is a median of this file.
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'

// Every sort goes through exsorted (the repo's rule), resolved from @datakable/core.
const { introSort } = createRequire(new URL('../../packages/core/x.js', import.meta.url))(
  'exsorted',
)

const root = new URL('../../', import.meta.url)
const DATA = 'docs/eval-data/2.4.0-node22.jsonl'
const SPEC = 'docs/assets/sort-two-columns-2.4.json'
const BUILDS = { v220: '2.2.0', v230: '2.3.0', head: '2.4.0' }

const lines = readFileSync(new URL(DATA, root), 'utf8')
  .trim()
  .split('\n')
  .map((l) => JSON.parse(l))
const one = (key) => {
  const vs = [...new Set(lines.map((l) => l[key]))]
  if (vs.length !== 1) throw new Error(`${DATA}: expected one ${key}, found ${vs.join(', ')}`)
  return vs[0]
}
const median = (build, metric) => {
  const vs = lines.filter((l) => l.build === build && l.metric === metric).map((l) => l.value)
  if (vs.length < 11) throw new Error(`${build} ${metric}: ${vs.length} readings, need 11 or more`)
  const s = introSort(vs, (a, b) => a - b)
  return s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2
}
const runs = lines.filter((l) => l.build === 'head' && l.metric === 'two').length
const ms = (v) => `${v.toFixed(1)} ms`
const two = Object.fromEntries(Object.keys(BUILDS).map((b) => [b, median(b, 'two')]))
const numTwo = Object.fromEntries(Object.keys(BUILDS).map((b) => [b, median(b, 'numTwo')]))

const spec = {
  title: [
    'Same 500,000 rows. Same sort by name, then city.',
    `DataKable 2.4 does it in ${Math.round(two.head)} ms, not ${Math.round(two.v230)}.`,
  ],
  unit: 'longest task, ms (lower is better)',
  max: 150,
  bars: [
    {
      label: BUILDS.v220,
      value: two.v220,
      display: ms(two.v220),
      cost: `age, then name: ${ms(numTwo.v220)}`,
    },
    {
      label: BUILDS.v230,
      value: two.v230,
      display: ms(two.v230),
      role: 'before',
      cost: `age, then name: ${ms(numTwo.v230)}`,
      note: 'over the 50 ms\ntask budget',
    },
    {
      label: BUILDS.head,
      value: two.head,
      display: ms(two.head),
      role: 'after',
      cost: `age, then name: ${ms(numTwo.head)}`,
    },
  ],
  alt:
    `Bar chart: at 500,000 rows, adding the city to a sort by name takes one task of ` +
    `${ms(two.v220)} in DataKable 2.2.0, ${ms(two.v230)} in 2.3.0 and ${ms(two.head)} in 2.4.0. ` +
    `A sort by age, then name, in the same runs: ${ms(numTwo.v220)}, ${ms(numTwo.v230)} and ` +
    `${ms(numTwo.head)}.`,
  setup: `500k rows, 6 cities · Node ${one('node').slice(1)}, production · median of ${runs} processes`,
  measured: one('date'),
  source: DATA,
  accent: '#4493F8',
  accent_light: '#0969DA',
  font: 'Patrick Hand',
  wordmark: ['Data', 'Kable'],
}
writeFileSync(new URL(SPEC, root), `${JSON.stringify(spec, null, 2)}\n`)
console.log(`${SPEC}: two ${spec.bars.map((b) => b.display).join(' / ')} (${runs} runs)`)
