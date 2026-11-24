/**
 * Internal (#98), not exported: a feature's `[RELEASE]()` drops its per-instance caches. The table
 * calls it on `destroy()`, so a destroyed table still referenced (a ref, a store, StrictMode's
 * double mount) does not keep them.
 */
export const RELEASE = /* @__PURE__ */ Symbol()

/** Development only, for tests (#98): `[PROBE]()` returns what a feature / the table still holds. */
export const PROBE = /* @__PURE__ */ Symbol()

export interface Releasable {
  [RELEASE]?: () => void
  [PROBE]?: () => Record<string, unknown>
}

/**
 * Internal, not exported: `ctx[IDLE](key, job)` in a `rowModel` starts `job` as background work
 * of the table ({@link Slicer.idle}): its result changes no row model, only what a later run
 * costs. Without a job, it stops the work for `key`. Absent outside a table run, and nothing is
 * started for a table deferred on the server (`createDeferred` without a `document`, §7.2).
 */
export const IDLE = /* @__PURE__ */ Symbol()

export interface Idler {
  [IDLE]?: (key: object, job?: () => Iterator<unknown, unknown, undefined>) => void
}
