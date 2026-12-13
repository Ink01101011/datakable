// Runs sort-name-probe.mjs in fresh processes, the builds interleaved, and prints the data file:
//   node docs/eval-data/run-sort-name-probe.mjs <runs> <build=path/to/dist/index.js>… [-- sort]
// e.g. (2.3.0-node22.jsonl: 7 runs, 2.3.0 first)
//   node docs/eval-data/run-sort-name-probe.mjs 7 2.3.0@9dead7a=packages/datakable/dist/index.js \
//     2.2.0=<a directory with datakable@2.2.0 installed>/node_modules/datakable/dist/index.js \
//     > docs/eval-data/2.3.0-node22.jsonl
// Each process is `NODE_ENV=production node --expose-gc sort-name-probe.mjs <lib> <build> <scenario>`
// and prints one JSON object; this turns it into one line per value, with the process number
// counted over every build: { date, node, build, scenario, rows, process, metric, value }.
// Run it on the `.nvmrc` Node (22), on a quiet machine. scripts/readme-hero.mjs reads the file.
import { spawnSync } from 'node:child_process'
import { isAbsolute, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const probe = fileURLToPath(new URL('./sort-name-probe.mjs', import.meta.url))
const argv = process.argv.slice(2)
const cut = argv.indexOf('--')
const [runs, ...builds] = cut === -1 ? argv : argv.slice(0, cut)
const scenario = (cut === -1 ? undefined : argv[cut + 1]) ?? 'sort'
const METRICS = {
  sort: {
    name: 'sort-name-100k',
    keptMB: 'kept_mb',
    firstMs: 'first_sort_ms',
    resortMs: 'resort_ms',
  },
  contains: {
    name: 'contains-city-100k',
    keptMB: 'kept_mb',
    firstMs: 'first_keystroke_ms',
    nextMs: 'next_keystroke_ms',
  },
}[scenario]
if (!METRICS || !(Number(runs) > 0) || builds.length === 0) {
  console.error('usage: run-sort-name-probe.mjs <runs> <build=lib>… [-- sort | contains]')
  process.exit(2)
}

let processNo = 0
for (let r = 0; r < Number(runs); r++) {
  for (const spec of builds) {
    const at = spec.indexOf('=')
    const build = spec.slice(0, at)
    const lib = spec.slice(at + 1)
    // The probe imports <lib>: a file URL, so it resolves from any working directory.
    const url = pathToFileURL(isAbsolute(lib) ? lib : resolve(lib)).href
    const child = spawnSync(process.execPath, ['--expose-gc', probe, url, build, scenario], {
      encoding: 'utf8',
      env: { ...process.env, NODE_ENV: 'production' },
    })
    if (child.status !== 0) throw new Error(`${build}: ${child.stderr}`)
    const out = JSON.parse(child.stdout.trim().split('\n').at(-1))
    processNo++
    for (const [key, metric] of Object.entries(METRICS)) {
      if (key === 'name') continue
      const line = {
        date: out.date,
        node: out.node,
        build: out.build,
        scenario: METRICS.name,
        rows: out.rows,
        process: processNo,
        metric,
        value: out[key],
      }
      console.log(JSON.stringify(line))
    }
  }
}
