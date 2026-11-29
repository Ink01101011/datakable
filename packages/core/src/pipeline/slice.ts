import { keepDiagnostics } from '../diagnostics/catalog'
import { DEV } from '../diagnostics/env'
import type { Emit, Trigger } from '../diagnostics/types'
import { errorName } from '../intercept/classify'
import { envDiagnostics } from './env-codes'

keepDiagnostics(envDiagnostics)

/**
 * Time-sliced work (§9.1): a generator that `yield`s between chunks of work (every few thousand
 * rows). Its return value is the result.
 */
export type SliceJob<R> = () => Iterator<unknown, R, undefined>

/**
 * One slice of work, in milliseconds. A job that finishes within it never goes async (small
 * tables keep synchronous row models); the slices of a longer one stay well under the 50 ms
 * long-task budget (§9.3) with the rest of the pipeline run around them.
 */
export const SLICE_MS = 8

/**
 * Background work ({@link Slicer.idle}) waits this long before its first slice: two frames at
 * 60 Hz, so the slice does not run between the interaction that started it and its paint.
 */
export const IDLE_MS = 32

export interface SlicerHost {
  readonly emit: Emit
  /** Slicing is allowed now: in the browser, after the table's first row model. */
  enabled(): boolean
  /** The trigger of the current run (a finished job recomputes under it). */
  trigger(): Trigger
  /** A job ended (its result or error is ready): recompute the row model and notify. */
  done(trigger: Trigger): void
  /** A slice run between pipeline runs took `ms` (the tracer's, #61). */
  timed?(feature: string, ms: number): void
}

export interface Slicer {
  /**
   * The result of the job for `key`: started on the first call (one synchronous slice), then
   * `undefined` until it has finished. A job that threw rethrows here, in the step that asks.
   */
  run<R>(key: object, job: SliceJob<R>, feature: string): R | undefined
  /**
   * Background work between pipeline runs (R5, 2.3.0): `job` starts after {@link IDLE_MS}, a
   * slice per timer turn, unless one for `key` is running. No slice runs in the call, no row
   * model waits for it and nothing is recomputed when it ends: the job changes what a later run
   * costs, never its result. It stops when it returns, at {@link cancel}, or when it is called
   * again for `key` without a job (from there nothing keeps the job or `key`, though its timer
   * is still to fire); not at {@link end} (a memoised step asks for nothing).
   *
   * A job that throws (a bug in DataKable or a failed allocation: these jobs call no user code)
   * ends there. It is not started again for `key`, so the runs that still offer it start
   * nothing, and what it was to make cheaper stays as it was. Development reports the first one
   * of a table as `DK_INTERNAL`, with the error as its cause (R6 S5: it ended with no report
   * and was started again at every keystroke).
   */
  idle(key: object, job: SliceJob<unknown> | undefined, feature: string): void
  /** Starts a pipeline run: jobs that no step asks for until {@link end} are cancelled. */
  begin(): void
  end(): void
  /** Cancels every job (`destroy()`). */
  cancel(): void
}

/** Runs `job` to completion (no slicing). */
export function runJob<R>(job: SliceJob<R>): R {
  const it = job()
  for (;;) {
    const r = it.next()
    if (r.done) return r.value
  }
}

/**
 * `ctx.slice(key, job)` where the runner provides it (a table run), else the whole job now. For
 * features: `undefined` means "still running" (return a stand-in).
 */
export function sliced<R>(
  ctx: { slice?: <X>(key: object, job: SliceJob<X>) => X | undefined },
  key: object,
  job: SliceJob<R>,
): R | undefined {
  return ctx.slice ? ctx.slice(key, job) : runJob(job)
}

interface Task {
  /** (Not kept for background work: its task waits on a timer, and would keep `key` with it.) */
  readonly key: object | undefined
  /**
   * The job's iterator while it runs; dropped when it ends (#135). A finished generator keeps its
   * parameters (V8): `buildIndex`'s run context, and through it every step output of that run.
   */
  it: Iterator<unknown, unknown, undefined> | undefined
  readonly trigger: Trigger
  readonly feature: string
  state: 'running' | 'done' | 'failed' | 'cancelled'
  value: unknown
  /** Background work ({@link Slicer.idle}): {@link Slicer.end} leaves it running. */
  readonly idle: boolean | undefined
  /**
   * Background work: the timer it waits on, cleared when it is stopped. (The frame that waits
   * keeps the slicer, and through it the table and its data: 12.5 MB at 100k rows until the
   * timer fired, in a reading taken right after `destroy()`.)
   */
  timer?: unknown
}

const now = (): number =>
  typeof performance === 'object' && typeof performance?.now === 'function'
    ? performance.now()
    : Date.now()

type Scheduler = { yield?: () => Promise<void> }

/** Runs `task` until it ends or `deadline` passes (checked at each `yield`). */
function advance(task: Task, deadline: number) {
  const it = task.it as Iterator<unknown, unknown, undefined>
  try {
    for (;;) {
      const r = it.next()
      if (r.done) {
        task.state = 'done'
        task.value = r.value
        task.it = undefined
        return
      }
      if (now() >= deadline) return
    }
  } catch (e) {
    task.state = 'failed'
    task.value = e
    task.it = undefined
  }
}

/**
 * The table's slicer (§9.1). Between slices it yields to the main thread with
 * `scheduler.yield()`, or `setTimeout` where that is missing (`DK_ENV_FALLBACK`, once per table).
 * Jobs are keyed by an object of the caller (e.g. the data / columns they read), so a job is
 * started once and its result is shared by later runs.
 */
export function createSlicer(host: SlicerHost): Slicer {
  const tasks = new WeakMap<object, Task>()
  const running = new Set<Task>()
  let asked: Set<Task> | undefined
  let reported = false
  /** Development: background work that threw was reported (once per table). */
  let told = false

  function pause(feature: string): Promise<void> {
    const s = (globalThis as { scheduler?: Scheduler }).scheduler
    if (typeof s?.yield === 'function') return s.yield()
    if (!reported) {
      reported = true
      host.emit('DK_ENV_FALLBACK', { api: 'scheduler.yield', feature, fallback: 'setTimeout' })
    }
    return new Promise((resolve) => setTimeout(resolve, 0))
  }

  async function drive(task: Task) {
    let late = false
    // Background work waits on plain timers (no `DK_ENV_FALLBACK`: nothing waits for it).
    let wait = IDLE_MS
    while (task.state === 'running') {
      if (task.idle) {
        await new Promise((resolve) => {
          task.timer = setTimeout(resolve, wait)
          // (Node: a timer that keeps no process alive.)
          ;(task.timer as { unref?: () => void }).unref?.()
        })
      } else await pause(task.feature)
      wait = 0
      if (task.state !== 'running') return
      const start = now()
      advance(task, start + SLICE_MS)
      const end = now()
      late = end >= start + SLICE_MS
      host.timed?.(task.feature, end - start)
    }
    // A job that ended past its slice's deadline: the recompute that applies its result (a whole
    // pipeline run) gets a task of its own instead of lengthening this one (#130).
    if (late && !task.idle) {
      await pause(task.feature)
      if (task.state === 'cancelled') return
    }
    running.delete(task)
    if (!task.idle) host.done(task.trigger)
    else if (task.state === 'failed') {
      // Nothing asks for its error: the task stays as the mark that the work of its key failed.
      const error = task.value
      task.value = undefined
      if (DEV && !told) {
        told = true
        host.emit(
          'DK_INTERNAL',
          {
            op: 'pipeline:step',
            problem: 'escaped',
            slot: task.feature,
            errorName: errorName(error) as string,
            message: (error as { message?: unknown } | null | undefined)?.message,
            fallback:
              'its background work was stopped and is not started again for the same data ' +
              '(results are not affected: the work only makes later runs cheaper)',
          },
          { cause: error },
        )
      }
    }
  }

  /** Starts the job for `key`; its task is driven once it is in `running`. */
  function launch(key: object, job: SliceJob<unknown>, feature: string, idle?: boolean): Task {
    const task: Task = {
      key: idle ? undefined : key,
      it: job(),
      trigger: host.trigger(),
      feature,
      state: 'running',
      value: undefined,
      idle,
    }
    tasks.set(key, task)
    return task
  }

  /** Cancels `task`: its job and (background work) its timer are let go of. */
  function stop(task: Task) {
    task.state = 'cancelled'
    task.it = undefined
    clearTimeout(task.timer as never)
  }

  function result(task: Task): unknown {
    if (task.state === 'failed') throw task.value
    return task.state === 'done' ? task.value : undefined
  }

  return {
    run<R>(key: object, job: SliceJob<R>, feature: string): R | undefined {
      const known = tasks.get(key)
      if (known && known.state !== 'cancelled') {
        asked?.add(known)
        return result(known) as R | undefined
      }
      const task = launch(key, job, feature)
      advance(task, host.enabled() ? now() + SLICE_MS : Number.POSITIVE_INFINITY)
      if (task.state === 'running') {
        running.add(task)
        asked?.add(task)
        // `drive` never rejects: `advance` catches the job's errors, `done` is the table's.
        void drive(task).catch(() => {})
      }
      return result(task) as R | undefined
    },
    idle(key, job, feature) {
      const known = tasks.get(key)
      if (known?.state === 'running') {
        if (job) return
        stop(known)
        running.delete(known)
      } else if (job && known?.state !== 'failed') {
        const task = launch(key, job, feature, true)
        running.add(task)
        void drive(task).catch(() => {})
      }
    },
    begin() {
      asked = new Set()
    },
    end() {
      const keep = asked
      asked = undefined
      if (!keep) return
      for (const task of running) {
        // A job that ended (done or failed) and waits for its task (`drive`) keeps its result for
        // a later ask, as one that ended in time does.
        if (keep.has(task) || task.state !== 'running' || task.idle) continue
        stop(task)
        running.delete(task)
        tasks.delete(task.key as object)
      }
    },
    cancel() {
      for (const task of running) {
        stop(task)
        tasks.delete(task.key as object)
      }
      running.clear()
    },
  }
}
