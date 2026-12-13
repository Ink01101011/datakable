// Measurement helpers for the §9.3 budget tests (T37). `process` is typed by hand (no
// @types/node in the workspace roots' type tests); the `node:` modules come with vitest's types.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export type Mem = { heapUsed: number; arrayBuffers: number }
const g = globalThis as unknown as {
  gc?: () => void
  process: {
    memoryUsage(): Mem
    env: Record<string, string | undefined>
    execPath: string
  }
}
const env = g.process.env

// The budgets are for the code a user ships: dev checks off (vitest.budgets.config.ts sets it).
if (env.NODE_ENV !== 'production') {
  throw new Error(`budgets run with NODE_ENV=production, got ${env.NODE_ENV}`)
}

export const MB = 1024 * 1024

/** Minimum full GCs per reading, then more until `arrayBuffers` stops changing (at most MAX). */
const MIN_GCS = 4
const MAX_GCS = 14

/** The pause before the collection that confirms a reading, in ms ({@link fullGc}). */
const CONFIRM_MS = 25
const sleeper = new Int32Array(new SharedArrayBuffer(4))

/**
 * Full GCs (`--expose-gc`, see the config) until the heap has settled; returns the last reading.
 *
 * A dead typed array's backing store is released by V8's concurrent array-buffer sweeper and only
 * leaves `memoryUsage().arrayBuffers` when a LATER collection finalizes that sweep: after two GCs a
 * dead `Float64Array(100k)` (0.76 MB) was still counted in some runs, after the third it never was
 * (#130: "sort name then city" read 3.96 or 4.74 MB between identical runs). So: at least
 * {@link MIN_GCS} collections, then more while `arrayBuffers` still changes.
 *
 * R5 Q5: on a busy machine that is not enough. "sort name then city" read 3.68 MB once in five
 * gate runs, 2.90-2.94 otherwise: with eight processes burning CPU alongside, 3 of 144 runs of
 * that scenario kept a dead 0.76 MB store through six to eight collections in a row (the heap
 * the same throughout), and the rule above returned at the fourth. The release takes time on
 * another thread, not a number of collections. So a reading is confirmed: once `arrayBuffers`
 * has repeated, the process sleeps {@link CONFIRM_MS} ms and collects once more; if the store
 * count moved, it goes on.
 */
export function fullGc(): Mem {
  if (typeof g.gc !== 'function') {
    throw new Error('globalThis.gc is missing: run under --expose-gc (vitest.budgets.config.ts)')
  }
  let last: Mem | undefined
  let confirming = false
  for (let i = 1; i <= MAX_GCS; i++) {
    g.gc()
    const m = g.process.memoryUsage()
    if (i >= MIN_GCS && last && m.arrayBuffers === last.arrayBuffers) {
      if (confirming) return m
      Atomics.wait(sleeper, 0, 0, CONFIRM_MS)
      confirming = true
    } else confirming = false
    last = m
  }
  return last as Mem
}

/** JS heap + typed-array backing stores once the heap has settled ({@link fullGc}). */
export function heapBytes(): number {
  const m = fullGc()
  return m.heapUsed + m.arrayBuffers
}

/** The memory `build()` adds and keeps (its result is held until after the second reading). */
export function measureHeap<V>(build: () => Promise<V>): Promise<{ mb: number; value: V }>
export function measureHeap<V>(build: () => V): { mb: number; value: V }
export function measureHeap<V>(
  build: () => V | Promise<V>,
): { mb: number; value: V } | Promise<{ mb: number; value: V }> {
  const before = heapBytes()
  const value = build()
  const done = (v: V) => ({ mb: (heapBytes() - before) / MB, value: v })
  return value instanceof Promise ? value.then(done) : done(value)
}

/** Full-size warm-up runs of a scenario before its reading ({@link measureWarm}). */
const WARM_RUNS = 5

/** The table the last {@link measureWarm} measured (its test has ended by the next call). */
let measured: { destroy?: () => void } | undefined

/**
 * What a scenario's warm-up may leave behind, in MB ({@link measureWarm}): the baseline less the
 * reading taken before the warm-up. It is the library's one-time cost for the scenario (compiled
 * code, lazily built module state): 0.44-1.13 MB for a scenario run on its own, at most 0.62 MB
 * after the others in the file (3 runs each). A table that kept one 100k-entry array after its
 * `destroy()` (0.76 MB) reads 4.6 MB more.
 */
const WARM_RESIDUAL_MB = 1.25

/** Rows of the small table that {@link measureWarm} builds right before its baseline. */
const SMALL_ROWS = 64

/**
 * A reading once the scheduled callbacks have run: a search that has settled still holds its
 * table until then (a 'name 99' warm-up kept 10 MB to the baseline), and so does the test before
 * the current one its data.
 */
export async function settledHeap(): Promise<number> {
  for (let k = 0; k < 3; k++) await new Promise((resolve) => setTimeout(resolve, 0))
  return heapBytes()
}

/**
 * {@link measureHeap} of `build(data)` with warm code (owner decision on R2 N2, 2026-11-23): the
 * same scenario runs {@link WARM_RUNS} times first, each on `fresh()`, its own data of the same
 * shape and size, and those tables and data are released before the baseline. A reading is then
 * what the table keeps, not the library's one-time cost (compiled code, lazily built module
 * state) that an earlier test may or may not have paid: without it, a scenario run alone read
 * 0.18-0.80 MB more than in file order, and one passed only in file order. The warm-up never
 * shares the measured data (`fresh()` builds new rows; their strings are released with them).
 * Measured, alone against in file order: with 2 warm-up runs up to 0.14 MB apart (the median of
 * 3 runs each; 0.19 MB between single runs), with 3 up to 0.17, with 5 up to 0.09 (0.09): the
 * code a scenario uses is still being compiled in its third and fourth run.
 *
 * R3 M3: a warm-up alone hides what only the most recent table keeps. State that every new table
 * replaces would be in the baseline, left by the last warm table, and the measured table would
 * only swap it. So:
 * - the scenario runs once more, on {@link SMALL_ROWS} rows of `fresh()`, right before the
 *   baseline: what the most recent table keeps is then that small table's, and the reading counts
 *   the measured table's in full, like anything else it keeps;
 * - the baseline may exceed the reading taken before the warm-up by at most
 *   {@link WARM_RESIDUAL_MB}: more means that destroyed tables leave state behind.
 * State of a fixed size that each table replaces is in neither (the small table has it too): the
 * first table of a process shows it, first-table.budget.test.ts. So does that file for state
 * sized to the largest data seen and never freed (R4 P3): here it is in the residual of the first
 * 100k scenario only, 0.76 MB under a cap that is 0.13 MB above the largest residual measured.
 *
 * The reading is taken one task after `build` has returned ({@link settledHeap}; owner decision
 * on #135, 2026-12-13), as a page is between two interactions: a WeakRef keeps its target to the
 * end of the task that read it (the index of every row, 0.38 MB at 100k rows, once a filter has
 * removed rows), so a reading in the scenario's own task counted memory the table no longer
 * holds. Scenarios with such a filter read 0.36 to 0.40 MB lower than they did in that task.
 */
export async function measureWarm<D extends readonly unknown[], V>(
  data: D,
  fresh: () => D,
  build: (data: D) => V | Promise<V>,
): Promise<{ mb: number; value: V }> {
  // The earlier scenario's table, destroyed like the warm ones below: a search debounce timer
  // keeps a table for up to 300 ms, into this scenario's reading.
  measured?.destroy?.()
  measured = undefined
  // In a frame of its own that returns nothing (a suspended frame keeps the values it awaited),
  // and destroyed (that cancels the debounce timer).
  const run = async (rows: D) => {
    ;((await build(rows)) as { destroy?: () => void }).destroy?.()
  }
  const cold = await settledHeap()
  for (let k = 0; k < WARM_RUNS; k++) {
    await run(fresh())
    heapBytes()
  }
  await run(fresh().slice(0, SMALL_ROWS) as unknown as D)
  const before = await settledHeap()
  const residual = (before - cold) / MB
  const value = await build(data)
  const mb = ((await settledHeap()) - before) / MB
  measured = value as { destroy?: () => void }
  console.info(`[warm residual] ${residual.toFixed(2)} MB`)
  if (residual > WARM_RESIDUAL_MB) {
    throw new Error(
      `the warm-up left ${residual.toFixed(2)} MB behind (at most ${WARM_RESIDUAL_MB} MB): ` +
        'destroyed tables keep state',
    )
  }
  return { mb, value }
}

// --- CPU throttling and long tasks --------------------------------------------------------------

/**
 * 4x CPU throttling, emulated in Node (Node has no CPU throttle): `performance.now()` runs FACTOR
 * times faster than the real clock. Every duration DataKable or this file reads is then what a CPU
 * FACTOR times slower would show — the slicer's 8 ms deadlines end after 2 ms of real work, i.e.
 * after the same amount of work a 4x slower CPU does in 8 ms, and a task measured at 20 ms here is
 * 5 ms of real work. Only time spent running JavaScript is counted (tasks below); idle waits
 * between tasks are not interaction cost. The real speed of the host still matters: this is 4x
 * the machine running the test, like DevTools' throttle is 4x the developer's machine.
 */
export function throttleClock(factor: number) {
  const perf = globalThis.performance
  const real = perf.now.bind(perf)
  const t0 = real()
  const now = () => t0 + factor * (real() - t0)
  const desc = Object.getOwnPropertyDescriptor(perf, 'now')
  Object.defineProperty(perf, 'now', { value: now, configurable: true, writable: true })
  return {
    now,
    restore() {
      if (desc) Object.defineProperty(perf, 'now', desc)
      else delete (perf as { now?: unknown }).now
    },
  }
}

/**
 * Main-thread tasks, the way T29 measured them: a task runs from an input handler (or a resumed
 * slice) to the next yield (`scheduler.yield()`, installed here like Chrome's) or to the commit of
 * the result (the table's listener reading the row model, as React does). The longest task is the
 * long-task budget; the sum of the tasks is the CPU cost of an interaction.
 */
export function trackTasks(now: () => number) {
  let tasks: number[] = []
  let open: number | undefined
  let yields = 0
  const start = () => {
    open = now()
  }
  const end = () => {
    if (open === undefined) return
    tasks.push(now() - open)
    open = undefined
  }
  const s = globalThis as { scheduler?: unknown }
  const had = Object.hasOwn(s, 'scheduler')
  const previous = s.scheduler
  s.scheduler = {
    yield(): Promise<void> {
      yields++
      end()
      return new Promise((resolve) =>
        setTimeout(() => {
          start()
          resolve()
        }, 0),
      )
    },
  }
  return {
    start,
    end,
    reset() {
      tasks = []
      open = undefined
      yields = 0
    },
    result() {
      return {
        tasks: tasks.length,
        yields,
        longest: tasks.reduce((a, b) => Math.max(a, b), 0),
        total: tasks.reduce((a, b) => a + b, 0),
        first: tasks[0] ?? 0,
      }
    },
    restore() {
      if (had) s.scheduler = previous
      else delete s.scheduler
    },
  }
}

// --- Samples and medians (#130) -----------------------------------------------------------------

/** The tasks of one interaction ({@link trackTasks}). */
export type Tasks = ReturnType<ReturnType<typeof trackTasks>['result']>

/**
 * Samples per timing budget: odd, at least 5. A single run of the 100k string sort's longest task
 * read 39–56 ms between identical runs (#130); the median of independent samples is stable, and a
 * regression that lengthens a task lengthens it in every sample, so it still moves the median.
 */
export const SAMPLES = 5

/** Set in a sample's process: the file its results are written to. */
const SAMPLE_OUT = 'DK_BUDGET_SAMPLE_OUT'

/**
 * This process runs ONE sample for {@link sampled}: the test reports it and asserts no timing
 * (the parent asserts the median). Correctness checks still run, and fail the sample.
 */
export const IN_SAMPLE = env[SAMPLE_OUT] !== undefined

// A path, not `new URL()`: under happy-dom the global `URL` is not Node's.
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const vitestBin = (() => {
  const pkg = createRequire(import.meta.url).resolve('vitest/package.json')
  const bin = (JSON.parse(readFileSync(pkg, 'utf8')) as { bin: Record<string, string> }).bin
  return join(dirname(pkg), bin.vitest as string)
})()

/** The middle value (`xs.length` odd). */
export function median(xs: readonly number[]): number {
  const s = [...xs].sort((a, b) => a - b)
  return s[(s.length - 1) >> 1] as number
}

/** Set by vitest / vite in a test worker (`import.meta.env`); a child `vitest run` sets its own. */
const workerEnv = /^(VITEST.*|TEST|BASE_URL|MODE|DEV|PROD|SSR|FORCE_TTY|NODE_ENV)$/

/** A sample's child process that runs longer than this is killed and fails the budget. */
const SAMPLE_TIMEOUT_MS = 5 * 60_000

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * A timing budget measured as the median of {@link SAMPLES} samples, each in a FRESH process
 * (#130). The test `test` of `file` (relative to the repo root; its full name, suites first, joined
 * by ` > ` as `expect.getState().currentTestName` gives it) is run alone, once per sample, by a child
 * `vitest run` of this config; there `sampled` runs `sample` once and reports it. So every
 * sample starts like a lone run of that test — no heap, JIT or cache state left by other tests or
 * by earlier samples — and is the same measurement as before, repeated.
 *
 * Returns, per interaction label, the median of each figure (longest task, response, total;
 * `tasks` / `yields` from the sample with the median longest task). Every sample is printed with
 * its median. In a sample's own process it returns that sample.
 */
export async function sampled<K extends string>(
  file: string,
  test: string,
  sample: () => Promise<Record<K, Tasks>>,
): Promise<Record<K, Tasks>> {
  const out = env[SAMPLE_OUT]
  if (out !== undefined) {
    // One test per child: a second one would overwrite the first one's sample.
    if (existsSync(out)) throw new Error(`more than one test of this child matched "${test}"`)
    const r = await sample()
    writeFileSync(out, JSON.stringify(r))
    return r
  }
  // vitest's `-t` is a regular expression over the full name (suites and test joined by ` > `, as
  // `currentTestName`): anchored at both ends, one test name cannot select another containing it.
  const name = `^${escapeRegExp(test)}$`
  const dir = mkdtempSync(join(tmpdir(), 'dk-budget-'))
  const runs: Record<K, Tasks>[] = []
  try {
    // The child is a plain `vitest run`: none of the variables vitest / vite set in this worker.
    const base = Object.fromEntries(Object.entries(env).filter(([k]) => !workerEnv.test(k)))
    for (let i = 0; i < SAMPLES; i++) {
      const path = join(dir, `${i}.json`)
      const args = ['run', '--config', 'vitest.budgets.config.ts', file, '-t', name]
      const child = spawnSync(g.process.execPath, [vitestBin, ...args], {
        cwd: root,
        env: { ...base, [SAMPLE_OUT]: path },
        encoding: 'utf8',
        maxBuffer: 64 * MB,
        // The parent's event loop waits on the child: vitest's own timeout cannot fire here.
        timeout: SAMPLE_TIMEOUT_MS,
        killSignal: 'SIGKILL',
      })
      if (child.error || child.status !== 0 || !existsSync(path)) {
        const log = `${child.stdout ?? ''}${child.stderr ?? ''}`.split('\n').slice(-60).join('\n')
        const why = child.error
          ? (child.error as NodeJS.ErrnoException).code === 'ETIMEDOUT'
            ? `timed out after ${SAMPLE_TIMEOUT_MS / 1000} s`
            : String(child.error)
          : `exit ${child.status}`
        throw new Error(`sample ${i + 1}/${SAMPLES} of "${test}" failed (${why}):\n${log}`)
      }
      runs.push(JSON.parse(readFileSync(path, 'utf8')) as Record<K, Tasks>)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  const result = {} as Record<K, Tasks>
  for (const label of Object.keys(runs[0] as object) as K[]) {
    const all = runs.map((r) => r[label])
    const longest = median(all.map((r) => r.longest))
    const mid = all.find((r) => r.longest === longest) as Tasks
    const r: Tasks = {
      tasks: mid.tasks,
      yields: mid.yields,
      longest,
      first: median(all.map((x) => x.first)),
      total: median(all.map((x) => x.total)),
    }
    result[label] = r
    const list = (pick: (x: Tasks) => number) => all.map((x) => pick(x).toFixed(1)).join(', ')
    console.info(
      `[§9.3 4x] ${label}: median of ${SAMPLES} processes: longest task ${longest.toFixed(1)} ms ` +
        `[${list((x) => x.longest)}], response ${r.first.toFixed(1)} ms [${list((x) => x.first)}], ` +
        `total ${r.total.toFixed(1)} ms [${list((x) => x.total)}]`,
    )
  }
  return result
}
