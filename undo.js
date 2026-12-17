/**
 * Undo backups for the changed-files dock.
 *
 * The dock's ✕ control means "reject this change": put the file back the way it
 * was before the agent touched it. That needs the pre-change bytes, and the only
 * moment those still exist is *before* the write lands — so this module hooks the
 * filesystem's three intent waterfalls, exactly the way
 * `@deepseek-ai/dsh-workspace-changes` records its capture.
 *
 * The intent events are a single-slot decision: the listener MUST call `next()`
 * and return its answer, or it silently takes the slot away from
 * `dsh-fs-observation-policy` and breaks every tool's read-before-write check.
 * This module therefore always delegates first, then snapshots, then returns the
 * delegated decision unchanged.
 *
 * Backups are bounded: a file over {@link MAX_BYTES} is not backed up (its row
 * simply has no ✕), and a session keeps at most {@link MAX_ENTRIES} recent ones.
 */

/** Largest file whose previous content is kept for undo. */
export const MAX_BYTES = 4 * 1024 * 1024

/** Most undo entries kept per session, oldest dropped first. */
const MAX_ENTRIES = 500

/**
 * One file's pre-change state.
 * @typedef {object} Backup
 * @property {string} path - absolute path in the filesystem's execution world.
 * @property {string | null} content - previous text, or null when the file did not exist.
 * @property {number} seq - the session event sequence the change was recorded at.
 */

/**
 * The undo log: the first pre-change snapshot per (session, path), so undo
 * restores the state before the *session* touched the file rather than the state
 * before its most recent edit.
 */
export class UndoLog {
  constructor() {
    /** @type {Map<string, Map<string, Backup>>} sessionId → path → backup */
    this.bySession = new Map()
  }

  /**
   * Record one path's pre-change state, keeping the earliest snapshot.
   * @param sessionId - owning session.
   * @param path - absolute path.
   * @param content - previous text, or null when it did not exist.
   * @param seq - session sequence the observation belongs to.
   */
  record(sessionId, path, content, seq) {
    let paths = this.bySession.get(sessionId)
    if (paths === undefined) {
      paths = new Map()
      this.bySession.set(sessionId, paths)
    }
    const prior = paths.get(path)
    if (prior !== undefined) {
      // A fresh tool edit starts a new undo opportunity over the same baseline.
      prior.used = false
      return
    }
    paths.set(path, { path, content, seq })
    if (paths.size <= MAX_ENTRIES) return
    // Drop the oldest insertion, which is the earliest-seen path.
    const oldest = paths.keys().next()
    if (!oldest.done) paths.delete(oldest.value)
  }

  /**
   * The backup for one path.
   * @param sessionId - owning session.
   * @param path - absolute path.
   * @returns the backup, or undefined when nothing was recorded.
   */
  get(sessionId, path) {
    const backup = this.bySession.get(sessionId)?.get(path)
    return backup?.used === true ? undefined : backup
  }

  /** Every retained baseline in insertion order. */
  list(sessionId) {
    return [...(this.bySession.get(sessionId)?.values() ?? [])]
  }

  /** The first pre-change baseline, including after it has been consumed. */
  baseline(sessionId, path) {
    return this.bySession.get(sessionId)?.get(path)
  }

  /** Retire one undo opportunity without losing the baseline for display. */
  consume(sessionId, path) {
    const backup = this.bySession.get(sessionId)?.get(path)
    if (backup !== undefined) backup.used = true
  }

  /** An external change (rewind or a new tool edit) makes undo available again. */
  resetUsed(sessionId, path) {
    const backup = this.bySession.get(sessionId)?.get(path)
    if (backup !== undefined) backup.used = false
  }

  /**
   * Drop one path after a successful undo, so a second attempt cannot restore a
   * state that is no longer the file's predecessor.
   * @param sessionId - owning session.
   * @param path - absolute path.
   */
  forget(sessionId, path) {
    this.bySession.get(sessionId)?.delete(path)
  }

  /**
   * Whether any backup exists for one session.
   * @param sessionId - owning session.
   * @returns true when at least one path can still be undone.
   */
  has(sessionId) {
    return (this.bySession.get(sessionId)?.size ?? 0) > 0
  }

  /** @param sessionId - owning session. */
  clearSession(sessionId) {
    this.bySession.delete(sessionId)
  }

  clear() {
    this.bySession.clear()
  }
}

/**
 * Read a target's current text, mapping "not there" to null.
 *
 * A directory or an undecodable file is also `null`: neither has a text state
 * this feature could restore, and a row for it simply loses its ✕.
 * @param fs - the filesystem service.
 * @param target - resolved target.
 * @returns the text, or null.
 */
async function readOrNull(fs, target) {
  try {
    const info = await fs.stat(target)
    if (info === undefined) return null
    if (typeof info.size === 'number' && info.size > MAX_BYTES) return undefined
    return await fs.readText(target)
  } catch {
    return undefined
  }
}

/**
 * Register the three intent waterfalls and the undo log.
 * @param ctx - host context.
 * @param log - the shared undo log.
 * @param sessionOf - derives the owning session from an opaque actor.
 */
export function installUndoHooks(ctx, log, sessionOf) {
  /**
   * Take the snapshot after the delegated decision, so the backup always
   * describes the bytes the upcoming write will replace.
   *
   * `next()` runs first and its answer is returned untouched: this listener
   * observes the waterfall, it does not decide it.
   * @param target - the resolved target.
   * @param actor - the opaque tool-execution context.
   * @param next - the remaining intent deciders.
   * @returns the delegated decision, unchanged.
   */
  const delegate = async (target, actor, next) => {
    const decision = await next()
    const session = sessionOf(actor)
    if (session !== undefined) {
      const content = await readOrNull(ctx.fs, target)
      if (content !== undefined) {
        const seq = typeof session.seq === 'number' ? session.seq : 0
        log.record(session.id, ctx.fs.processPath(target), content, seq)
      }
    }
    return decision
  }

  // `prepend` keeps this listener ahead of one that occupies the slot outright,
  // so the backup still runs; `next()` is what preserves the other policy.
  for (const event of ['fs/write-intent', 'fs/edit-intent', 'fs/delete-intent']) {
    ctx.on(event, (target, actor, next) => delegate(target, actor, next), { prepend: true })
  }
}
