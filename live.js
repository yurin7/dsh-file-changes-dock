/**
 * Current-disk comparisons for the changed-files dock.
 *
 * The host's turn summaries are immutable history: rewind and the dock's own
 * revert change the disk directly and leave the old summary in place. This
 * module compares the pre-session baseline kept by the undo log with the file
 * as it exists now, so the strip can follow those changes instead of showing
 * the state from before the rewind.
 */

const CONTEXT_LINES = 3
const MAX_LCS_CELLS = 4_000_000

/** Lines of a text, ignoring a final newline (it is not a content line). */
function linesOf(text) {
  if (text === null || text === undefined || text === '') return []
  const body = text.endsWith('\n') ? text.slice(0, -1) : text
  return body.split('\n').map(line => line.endsWith('\r') ? line.slice(0, -1) : line)
}

/** One whole-file replacement hunk when an exact line diff would be too big. */
function coarseComparison(before, after) {
  return {
    hunks: [{
      oldStart: 1, oldLines: before.length,
      newStart: 1, newLines: after.length,
      lines: [...before.map(line => `-${line}`), ...after.map(line => `+${line}`)],
    }],
    added: after.length,
    deleted: before.length,
    coarse: true,
  }
}

/**
 * Line comparison of two nullable texts. Returns the same hunk shape as the
 * host's `api/changes.diff`, plus the exact added/deleted totals. Large inputs
 * degrade to one whole-file-replacement hunk; they are never shown as empty.
 * @param before - previous text, or null when the file did not exist.
 * @param after - current text, or null when the file is gone.
 * @returns hunks, totals, and whether the coarse fallback was used.
 */
export function compareText(before, after) {
  const a = linesOf(before)
  const b = linesOf(after)
  // A newline or CRLF-only change still differs byte-for-byte. The line
  // comparison would return no hunks for it, which must not read as unchanged.
  if (before !== after && a.length === b.length && a.every((line, index) => line === b[index])) {
    return coarseComparison(a, b)
  }
  const cells = (a.length + 1) * (b.length + 1)
  if (cells > MAX_LCS_CELLS) return coarseComparison(a, b)

  // Exact LCS table, built bottom-up. A row holds the LCS length of a[i..]
  // and b[j..]; the walk below then emits context, deletions, and additions.
  const table = new Array(a.length + 1)
  table[a.length] = new Int32Array(b.length + 1)
  for (let i = a.length - 1; i >= 0; i -= 1) {
    const row = new Int32Array(b.length + 1)
    const next = table[i + 1]
    for (let j = b.length - 1; j >= 0; j -= 1) {
      row[j] = a[i] === b[j] ? next[j + 1] + 1 : Math.max(next[j], row[j + 1])
    }
    table[i] = row
  }
  const ops = []
  let i = 0, j = 0
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { ops.push([' ', a[i]]); i += 1; j += 1 }
    else if (j < b.length && (i === a.length || table[i][j + 1] > table[i + 1][j])) { ops.push(['+', b[j]]); j += 1 }
    else { ops.push(['-', a[i]]); i += 1 }
  }

  let added = 0, deleted = 0
  for (const [mark] of ops) { if (mark === '+') added += 1; else if (mark === '-') deleted += 1 }
  const hunks = []
  let at = 0
  while (at < ops.length) {
    while (at < ops.length && ops[at][0] === ' ') at += 1
    if (at >= ops.length) break
    const first = at
    let last = at
    let scan = at + 1
    while (scan <= ops.length) {
      while (scan < ops.length && ops[scan][0] !== ' ') { last = scan; scan += 1 }
      let gap = scan
      while (gap < ops.length && ops[gap][0] === ' ') gap += 1
      if (gap - scan <= 2 * CONTEXT_LINES && gap < ops.length) { scan = gap; continue }
      break
    }
    const start = Math.max(0, first - CONTEXT_LINES)
    const end = Math.min(ops.length, last + CONTEXT_LINES + 1)
    let oldBefore = 0, newBefore = 0, oldLines = 0, newLines = 0
    for (let index = 0; index < start; index += 1) {
      if (ops[index][0] !== '+') oldBefore += 1
      if (ops[index][0] !== '-') newBefore += 1
    }
    for (let index = start; index < end; index += 1) {
      if (ops[index][0] !== '+') oldLines += 1
      if (ops[index][0] !== '-') newLines += 1
    }
    hunks.push({
      oldStart: oldBefore + 1, oldLines, newStart: newBefore + 1, newLines,
      lines: ops.slice(start, end).map(([mark, text]) => `${mark}${text}`),
    })
    at = end
  }
  return { hunks, added, deleted, coarse: false }
}

/** Normalized absolute path used as the live-state map key. */
export function pathKey(path) {
  return String(path).replace(/\\/g, '/').replace(/\/{2,}/g, '/').toLowerCase()
}

/** Same bound as the undo log: no text comparison above this size. */
const MAX_COMPARE_BYTES = 4 * 1024 * 1024

/**
 * Build the current-disk verdict for one baseline. A missing path is a real
 * state (null text), not an unreadable result.
 */
async function inspectOnDisk(fs, target, baseline) {
  let info
  try {
    info = await fs.stat(target)
  } catch (error) {
    return { exists: null, version: null, baselineExists: baseline !== null, comparable: false, changed: null, kind: 'unavailable', reason: error?.message ?? String(error) }
  }
  const version = info === undefined ? null : String(info.version)
  if (info === undefined) {
    if (baseline === null) {
      return { exists: false, version, baselineExists: false, comparable: true, changed: false, kind: 'text', hunks: [], added: 0, deleted: 0, coarse: false }
    }
    const comparison = compareText(baseline, null)
    return { exists: false, version, baselineExists: true, comparable: true, changed: true, kind: 'text', ...comparison }
  }
  if (typeof info.type === 'string' && info.type !== 'file') {
    return { exists: true, version, baselineExists: baseline !== null, comparable: false, changed: null, kind: 'unavailable', reason: 'not a regular file' }
  }
  if (typeof info.size === 'number' && info.size > MAX_COMPARE_BYTES) {
    return { exists: true, version, baselineExists: baseline !== null, comparable: false, changed: true, kind: 'oversized' }
  }
  let current
  try {
    current = await fs.readText(target)
  } catch (error) {
    if (error?.code === 'FS_NOT_TEXT') return { exists: true, version, baselineExists: baseline !== null, comparable: false, changed: true, kind: 'binary' }
    if (error?.code === 'FS_TOO_LARGE') return { exists: true, version, baselineExists: baseline !== null, comparable: false, changed: true, kind: 'oversized' }
    return { exists: true, version, baselineExists: baseline !== null, comparable: false, changed: null, kind: 'unavailable', reason: error?.message ?? String(error) }
  }
  if (baseline !== null && current === baseline) {
    return { exists: true, version, baselineExists: true, comparable: true, changed: false, kind: 'text', hunks: [], added: 0, deleted: 0, coarse: false }
  }
  const comparison = compareText(baseline, current)
  return { exists: true, version, baselineExists: baseline !== null, comparable: true, changed: true, kind: 'text', ...comparison }
}

/**
 * Current-state view over the undo baselines. Baselines are the pre-session
 * bytes already retained for undo; this tracker only reads the live target and
 * never modifies it. A cached verdict is keyed by the provider's freshness
 * token and invalidated by fs/observed, so an external restore is picked up.
 * @param fs - host filesystem service.
 * @param log - undo log holding the pre-change baselines.
 */
export function createLiveTracker(fs, log) {
  /** sessionId -> Map<canonical path, { signature, state }> */
  const cache = new Map()
  /** Bumped on an invalidation so a scan started before it is not cached. */
  const epochs = new Map()

  function invalidate(sessionId) {
    epochs.set(sessionId, (epochs.get(sessionId) ?? 0) + 1)
    cache.delete(sessionId)
  }

  async function scan(sessionId) {
    const epoch = epochs.get(sessionId) ?? 0
    const before = cache.get(sessionId)
    const next = new Map()
    const entries = []
    for (const backup of log.list(sessionId)) {
      let target
      try {
        target = await fs.resolve(backup.path)
      } catch (error) {
        entries.push({ path: backup.path, exists: null, version: null, baselineExists: backup.content !== null, comparable: false, changed: null, kind: 'unavailable', reason: error?.message ?? String(error), canRevert: false })
        continue
      }
      let signature
      let info
      try {
        info = await fs.stat(target)
        signature = info === undefined ? 'absent' : `${String(info.version)}|${info.type}|${String(info.size)}`
      } catch (error) {
        signature = `error:${error?.message ?? error}`
      }
      const prior = before?.get(backup.path)
      let state
      if (prior !== undefined && prior.signature === signature) state = prior.state
      else state = await inspectOnDisk(fs, target, backup.content)
      // A later external change (rewind) makes the same baseline actionable
      // again. A file already equal to that baseline stays consumed.
      if (backup.used === true && state.changed === true) log.resetUsed(sessionId, backup.path)
      const canRevert = state.changed === true && log.get(sessionId, backup.path) !== undefined
      // Keep only the canonical baseline key and a fresh provider version for
      // the revert request. The baseline bytes never leave this host process.
      entries.push({ ...state, path: backup.path, version: typeof info?.version === 'string' ? info.version : null, canRevert })
      next.set(backup.path, { signature, state })
    }
    if ((epochs.get(sessionId) ?? 0) === epoch) cache.set(sessionId, next)
    return { entries, revision: epoch, observedAt: Date.now() }
  }

  return {
    snapshot: sessionId => scan(sessionId),
    invalidate,
    disposeSession(sessionId) { cache.delete(sessionId); epochs.delete(sessionId) },
    dispose() { cache.clear(); epochs.clear() },
  }
}
