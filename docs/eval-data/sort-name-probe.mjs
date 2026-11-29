// The probe behind docs/eval-data/2.3.0-node22.jsonl and the README hero (scripts/readme-hero.mjs).
// One fresh process per reading, on the built `datakable` package (dist/index.js) in production:
//   NODE_ENV=production node --expose-gc docs/eval-data/sort-name-probe.mjs <dist/index.js> <build> sort
// 2026-11-29, Node 22.22.3: 7 processes per build, the two builds interleaved, against datakable
// 2.2.0 from npm and this repository's build at 9dead7a (feat/release-2.3.0). Each process prints
// one JSON line; the data file holds one line per value (kept_mb, first_sort_ms, resort_ms).
// kept_mb: the heap a sort by `name` (100,000 distinct names) adds to a settled 100k-row table,
// after full garbage collections. first_sort_ms / resort_ms: the first sort and the sort the other
// way, from the call to a settled row model (the table time-slices, as in a browser).
globalThis.document = {} // browser phase: the table time-slices
const [, , lib, build, scenario] = process.argv
const { createTable } = await import(lib)
const N = 100_000
const CITIES = ['Bangkok', 'กรุงเทพมหานคร', 'Chiang Mai', 'São Paulo', 'Zürich', '東京']
const rows = (n) =>
  Array.from({ length: n }, (_, i) => ({
    id: i,
    name: `user ${(i * 2654435761) % n}`,
    city: CITIES[i % 6],
    age: 18 + (i % 62),
  }))
const settle = async (t) => {
  t.getRowModel()
  while (t.getRowModel().status === 'pending') {
    await new Promise((r) => setTimeout(r, 0))
  }
}
const gcHeap = async () => {
  for (let i = 0; i < 4; i++) {
    globalThis.gc()
    await new Promise((r) => setTimeout(r, 0))
  }
  return process.memoryUsage().heapUsed
}
const timed = async (t, fn) => {
  const t0 = performance.now()
  fn()
  await settle(t)
  return performance.now() - t0
}
const steps = {
  sort: async (t) => {
    const first = await timed(t, () => t.toggleSort('name'))
    const resort = await timed(t, () => t.toggleSort('name'))
    return { first, resort }
  },
  contains: async (t) => {
    const first = await timed(t, () => t.setColumnFilter('city', { type: 'contains', value: 'a' }))
    const next = await timed(t, () => t.setColumnFilter('city', { type: 'contains', value: 'an' }))
    return { first, next }
  },
}
// Warm the code on small tables first, so the reading is what the table keeps.
for (let w = 0; w < 5; w++) {
  const t = createTable({ data: rows(2_000), rowKey: 'id', onDiagnostic() {} })
  await settle(t)
  await steps[scenario](t)
  t.destroy()
}
const data = rows(N)
const t = createTable({ data, rowKey: 'id', onDiagnostic() {} })
await settle(t)
const base = await gcHeap()
const times = await steps[scenario](t)
const kept = await gcHeap()
const out = {
  date: new Date().toISOString().slice(0, 10),
  node: process.version,
  build,
  scenario,
  rows: N,
  keptMB: +((kept - base) / 1e6).toFixed(2),
  ...Object.fromEntries(Object.entries(times).map(([k, v]) => [`${k}Ms`, +v.toFixed(2)])),
}
console.log(JSON.stringify(out))
t.destroy()
