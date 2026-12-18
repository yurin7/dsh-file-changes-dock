/**
 * Host half of the changed-files dock.
 *
 * Registers one session projection (`fileChanges`) that folds the committed
 * session log into a compact whole value: every `workspace/changes`
 * announcement (turn + event seq, which the browser turns into exact git line
 * counts through the existing authenticated summary route) and a fallback list
 * of paths touched by file-mutating tools, so a session outside a git work tree
 * still shows what the agent edited.
 *
 * The fold is pure and synchronous, never touches the filesystem, and returns
 * the same state reference for events it ignores.
 */

/** Projection key owned by this bundle. */
const KEY = 'fileChanges'

/** Revert backups, wired in `apply`. */
import { MAX_BYTES, UndoLog, installUndoHooks } from './undo.js'
import { createLiveTracker } from './live.js'

/** Changed paths the fallback list keeps. */
const MAX_FILES = 400

/** In-flight `str_replace_editor` calls remembered for their result. */
const MAX_CALLS = 500

/** Empty state; one shared value so `init` never allocates twice. */
function initialState() {
  return { turns: [], files: [], calls: {} }
}

const isRecord = value => typeof value === 'object' && value !== null && !Array.isArray(value)
const isPath = value => typeof value === 'string' && value.trim().length > 0

/** Whether a decoded value has this unit's checkpoint shape. */
function isState(value) {
  if (!isRecord(value)) return false
  if (!Array.isArray(value.turns) || !Array.isArray(value.files) || !isRecord(value.calls)) return false
  const turnsOk = value.turns.every(turn => isRecord(turn)
    && Number.isSafeInteger(turn.turn) && Number.isSafeInteger(turn.seq))
  const filesOk = value.files.every(file => isRecord(file)
    && isPath(file.path) && Number.isSafeInteger(file.edits) && Number.isSafeInteger(file.turn)
    // `deleted` was added in stateVersion 2; a row from before it has no such field.
    && (file.deleted === undefined || typeof file.deleted === 'boolean'))
  return turnsOk && filesOk
}

/**
 * Validate a persisted checkpoint row before it seeds a fold.
 *
 * A malformed or older-shaped row must THROW, not degrade to an empty state:
 * the registry treats a rejected row as unusable and refolds the log from the
 * beginning, while a silent empty state would keep the row's watermark and drop
 * every event before it.
 * @param value - decoded state.
 * @returns the value, unchanged, when it has this unit's shape.
 */
function parseState(value) {
  if (!isState(value)) throw new Error('fileChanges: unusable checkpoint state')
  return value
}

const stateSchema = { parse: parseState }

/**
 * Wire view memo. `files` and `turns` are replaced only when their content
 * changes, so keying the memo on the `files` array keeps the published value
 * reference-stable while `calls` (bookkeeping the browser never reads) moves.
 */
const viewMemo = new WeakMap()

function view(state) {
  const hit = viewMemo.get(state)
  if (hit !== undefined) return hit
  const value = { turns: state.turns, files: state.files }
  viewMemo.set(state, value)
  return value
}

const viewSchema = { parse: value => value }

/** Parse tool-call arguments: top-level calls use a JSON string, PTC dispatch events pass an object. */
function argsOf(raw) {
  if (isRecord(raw)) return raw
  try {
    const parsed = JSON.parse(raw)
    return isRecord(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

/** Tools that mutate a file. A result is attributable only when its call is one of these. */
const MUTATIONS = new Set(['write', 'edit', 'apply_patch', 'str_replace_editor'])

/**
 * Paths one `apply_patch` call removes: an explicit `*** Delete File:` target,
 * and the source side of a `*** Move to:`, which leaves nothing behind.
 *
 * The patch text is the only place that names a removal — the applied diff of a
 * deletion (`oldText` → empty `newText`) is indistinguishable from an update
 * that empties a file, so the call is the honest source for "this path is gone".
 * @param input - the raw patch argument.
 * @returns removed paths exactly as the patch spelled them (working-directory relative).
 */
function patchRemovals(input) {
  if (typeof input !== 'string') return []
  const removed = []
  const lines = input.split(/\r?\n/)
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim()
    const deleted = /^\*\*\* Delete File:\s*(.+)$/.exec(line)
    if (deleted !== null && isPath(deleted[1])) removed.push(deleted[1].trim())
    const moved = /^\*\*\* Move to:\s*(.+)$/.exec(line)
    if (moved === null) continue
    // The move marker follows its own `*** Update File:` line, which names the source.
    for (let back = index - 1; back >= 0; back -= 1) {
      const update = /^\*\*\* Update File:\s*(.+)$/.exec(lines[back].trim())
      if (update !== null) {
        if (isPath(update[1])) removed.push(update[1].trim())
        break
      }
      if (lines[back].trim().startsWith('*** ')) break
    }
  }
  return removed
}

/**
 * Whether one reported path is the path a patch named for removal.
 *
 * The patch spells paths relative to the working directory while a result
 * carries the canonical absolute path, so the comparison is a segment-wise
 * suffix match rather than string equality.
 * @param absolute - the reported path.
 * @param removal - the path the patch named.
 * @returns whether they denote the same file.
 */
function matchesRemoval(absolute, removal) {
  const left = absolute.replace(/\\/g, '/').split('/')
  const right = removal.replace(/\\/g, '/').replace(/^\.\//, '').split('/')
  if (right.length === 0 || right.length > left.length) return false
  for (let index = 1; index <= right.length; index += 1) {
    if (left[left.length - index].toLowerCase() !== right[right.length - index].toLowerCase()) return false
  }
  return true
}

/**
 * Remember what one mutating call will need at result time.
 *
 * `str_replace_editor` names its target in the call and reports nothing on the
 * result, while `write`/`edit`/`apply_patch` report it on the result metadata;
 * the argument path is kept as their fallback. A non-mutating editor command
 * (`view`) and any other tool return `undefined`, which is what keeps reads and
 * shell results out of the list.
 * Accepts both a top-level tool/call and a nested tool/ptc-dispatch-start event;
 * the PTC shape already carries its arguments as an object.
 * @param data - event data with a mutating tool name and arguments.
 * @returns the remembered call, or undefined for a non-mutating call.
 */
function mutationCall(data) {
  if (!MUTATIONS.has(data.name)) return undefined
  const turn = Number.isSafeInteger(data.turn) ? data.turn : 0
  const args = argsOf(data.arguments)
  const path = args !== undefined && isPath(args.path)
    ? args.path
    : args !== undefined && isPath(args.file_path) ? args.file_path : undefined
  if (data.name === 'str_replace_editor') {
    const mutating = args !== undefined
      && (args.command === 'create' || args.command === 'str_replace' || args.command === 'insert')
    return mutating && path !== undefined ? { path, turn } : undefined
  }
  if (data.name === 'apply_patch') {
    const removals = args === undefined ? [] : patchRemovals(args.input)
    return removals.length === 0 ? { path, turn } : { path, turn, removals }
  }
  return { path, turn }
}

/**
 * Paths a successful mutation reported. `write`, `edit`, and `apply_patch`
 * attach them as presentation metadata; a `str_replace_editor` call carries the
 * path it was given.
 * @param meta - opaque `tool/result` metadata.
 * @param call - the remembered call for this id.
 * @returns distinct paths in reporting order.
 */
function resultPaths(meta, call) {
  const paths = []
  if (isRecord(meta) && Array.isArray(meta.diffs)) {
    for (const diff of meta.diffs) {
      if (isRecord(diff) && isPath(diff.path)) paths.push(diff.path)
    }
  }
  if (paths.length === 0 && isRecord(meta) && isPath(meta.path)) paths.push(meta.path)
  if (paths.length === 0 && isPath(call?.path)) paths.push(call.path)
  return [...new Set(paths)]
}

/**
 * Bump one path's edit count, keeping first-seen order for the fallback list.
 * @param state - current state.
 * @param path - changed path.
 * @param turn - owning turn.
 * @param removed - whether this path no longer exists after the change.
 * @returns the next state.
 */
function touch(state, path, turn, removed = false) {
  const at = state.files.findIndex(file => file.path === path)
  if (at >= 0) {
    const next = state.files.slice()
    const current = next[at]
    // A later recreation clears the mark; the last state wins. An unmarked row
    // keeps no `deleted` key at all, so an ordinary edit does not churn the
    // published value.
    const entry = { ...current, edits: current.edits + 1, turn }
    if (removed) entry.deleted = true
    else delete entry.deleted
    next[at] = entry
    return { ...state, files: next }
  }
  const appended = { path, edits: 1, turn, ...removed ? { deleted: true } : {} }
  if (state.files.length < MAX_FILES) return { ...state, files: [...state.files, appended] }
  return { ...state, files: [...state.files.slice(state.files.length - MAX_FILES + 1), appended] }
}

/**
 * Remember one in-flight mutating call, bounded.
 * @param state - current state.
 * @param id - tool call id.
 * @param call - the path to resolve at result time.
 * @returns the next state.
 */
function rememberCall(state, id, call) {
  const calls = { ...state.calls, [id]: call }
  const ids = Object.keys(calls)
  if (ids.length <= MAX_CALLS) return { ...state, calls }
  const kept = {}
  for (const key of ids.slice(ids.length - MAX_CALLS)) kept[key] = calls[key]
  return { ...state, calls: kept }
}

/**
 * Pure transition over one committed session event.
 * @param state - state covering all prior events.
 * @param event - the next committed event.
 * @returns the next state, or the same reference when unrelated.
 */
function fold(state, event) {
  if (event.type === 'workspace/changes') {
    const turn = event.data?.turn
    if (!Number.isSafeInteger(turn)) return state
    const turns = state.turns.filter(entry => entry.turn !== turn)
    turns.push({ turn, seq: event.seq })
    turns.sort((left, right) => left.turn - right.turn)
    return { ...state, turns }
  }
  // A PTC tool call executed inside run_code is recorded as its own
  // dispatch pair, not as a top-level tool/call + tool/result. Both shapes
  // carry the same argument and result metadata, so fold them alike.
  if (event.type === 'tool/ptc-dispatch' || event.type === 'tool/ptc-dispatch-start') {
    const data = event.data ?? {}
    const id = typeof data.subCallId === 'string' ? data.subCallId : undefined
    if (id === undefined) return state
    if (event.type === 'tool/ptc-dispatch-start') {
      const call = mutationCall(data)
      if (call === undefined) return state
      return rememberCall(state, id, call)
    }
    if (data.isError === true) return state
    const call = state.calls[id]
    if (call === undefined) return state
    const paths = resultPaths(data.meta, call)
    if (paths.length === 0) return state
    const turn = Number.isSafeInteger(data.turn) ? data.turn : call.turn ?? 0
    let next = { ...state, calls: omit(state.calls, id) }
    for (const path of paths) {
      const removed = Array.isArray(call.removals) && call.removals.some(removal => matchesRemoval(path, removal))
      next = touch(next, path, turn, removed)
    }
    return next
  }
  if (event.type === 'tool/call') {
    const call = mutationCall(event.data)
    if (call === undefined) return state
    return rememberCall(state, String(event.data.callId), call)
  }
  if (event.type !== 'tool/result') return state
  if (event.data.message?.isError === true) return state
  const id = String(event.data.message?.source?.callId)
  const call = state.calls[id]
  // Only a call this unit classified as a mutation is attributable: a read or a
  // shell result that happens to carry a path is not a file change.
  if (call === undefined) return state
  const paths = resultPaths(event.data.meta, call)
  if (paths.length === 0) return state
  const turn = Number.isSafeInteger(event.data.turn) ? event.data.turn : call.turn ?? 0
  let next = { ...state, calls: omit(state.calls, id) }
  for (const path of paths) {
    const removed = Array.isArray(call.removals) && call.removals.some(removal => matchesRemoval(path, removal))
    next = touch(next, path, turn, removed)
  }
  return next
}

/**
 * Drop one key from a plain record.
 * @param record - source record.
 * @param key - key to drop.
 * @returns a copy without the key.
 */
function omit(record, key) {
  const next = {}
  for (const [name, value] of Object.entries(record)) {
    if (name !== key) next[name] = value
  }
  return next
}

/** Services this Host half needs; the unit is registered during activation. */
export const inject = ['sessionProjections', 'fs', 'connection']

/** Authenticated route that reverts one path to its pre-session content. */
export const REVERT_PATH = '/api/file-changes.revert'

/** Authenticated route returning what each touched path holds right now. */
export const LIVE_PATH = '/api/file-changes.live'

/** Authenticated change signal consumed by the browser with EventSource. */
export const LIVE_EVENTS_PATH = '/api/file-changes.events'

/**
 * The session an opaque tool-execution actor belongs to.
 *
 * The `fs/*-intent` events hand out the execution context rather than a session,
 * and `dsh-fs-observation-policy` reads the session off it the same way.
 * @param actor - the opaque actor.
 * @returns the session, or undefined for a caller with no agent.
 */
function sessionOf(actor) {
  return actor?.agent?.session
}

/**
 * Workspace directory for a session. Rows may be workspace-relative even
 * though undo baselines are keyed by the absolute target the tool wrote.
 * @param ctx - host context with an optional agents registry.
 * @param sessionId - session owning the row.
 * @returns the recorded cwd, or undefined when it is not available.
 */
function sessionCwd(ctx, sessionId) {
  try {
    return ctx.get?.('agents')?.get?.(sessionId)?.session?.header?.cwd
  } catch {
    return undefined
  }
}

/** Normalize a path spelling for comparing it to an absolute backup key. */
function comparablePath(path) {
  return String(path).replace(/\\/g, '/').replace(/\/{2,}/g, '/').toLowerCase()
}

/**
 * Match a requested row to its baseline. Normal rows carry a cwd-relative
 * display path; the undo log keeps the absolute target from the pre-change
 * snapshot. Resolve that spelling through the session cwd (or the filesystem)
 * rather than looking it up verbatim.
 * @param ctx - host context.
 * @param log - undo log.
 * @param sessionId - session owning the row.
 * @param path - requested path.
 * @returns the baseline and resolved target, or an error outcome.
 */
async function locateBackup(ctx, log, sessionId, path) {
  const cwd = sessionCwd(ctx, sessionId)
  let target
  let resolveError
  try {
    target = await ctx.fs.resolve(path, cwd === undefined ? undefined : { cwd })
  } catch (error) {
    resolveError = error
  }
  if (target !== undefined) {
    for (const backup of log.list(sessionId)) {
      if (comparablePath(backup.path) === comparablePath(ctx.fs.processPath(target))) {
        return { backup, target }
      }
    }
  }
  // Some file systems can identify a cwd-relative alias without the session
  // header. Fall back to matching the resolved path, never to a fuzzy match.
  if (target !== undefined) {
    for (const backup of log.list(sessionId)) {
      try {
        const known = await ctx.fs.resolve(backup.path)
        if (known.targetKey === target.targetKey) return { backup, target }
      } catch {
        // A baseline whose target cannot be resolved cannot authorize a write.
      }
    }
  }
  if (resolveError !== undefined) throw resolveError
  return undefined
}

/**
 * Restore one path to its recorded pre-change state.
 *
 * The write is guarded by the version actually inspected for this request, so
 * a concurrent restore is refused instead of overwritten with stale bytes.
 * The filesystem receives the same authoritative observation the other tools
 * do, so the next rewind or tool call uses this new version as its baseline.
 * @param ctx - host context carrying the filesystem.
 * @param log - undo log kept by this host.
 * @param sessionId - the session the row belongs to.
 * @param path - workspace-relative or absolute path from the row.
 * @returns a result describing what happened.
 */
async function revertOne(ctx, log, sessionId, path, expectedVersion) {
  const located = await locateBackup(ctx, log, sessionId, path)
  if (located === undefined) return { ok: false, reason: 'no-backup' }
  const { backup, target } = located
  // Without a live-row version token, a consumed baseline stays retired: an
  // old client's unconditional retry cannot reuse it as a rollback authority.
  if (expectedVersion === undefined && log.get(sessionId, backup.path) === undefined) return { ok: false, reason: 'no-backup' }
  // Resolve an alias of a regular file to the same canonical target as its
  // baseline. The returned target must be the baseline's target, not a new key.
  const canonical = await ctx.fs.resolve(backup.path)
  if (canonical.targetKey !== target.targetKey) return { ok: false, reason: 'no-backup' }
  let info
  try {
    info = await ctx.fs.stat(canonical)
  } catch (error) {
    return { ok: false, reason: `stat-failed: ${error instanceof Error ? error.message : String(error)}` }
  }
  let outcome
  if (backup.content === null) {
    if (info === undefined) {
      log.consume(sessionId, backup.path)
      return { ok: true, action: 'already-absent' }
    }
    if (expectedVersion !== undefined && info.version !== expectedVersion) return { ok: false, reason: 'stale' }
    if (typeof info.type === 'string' && info.type !== 'file') return { ok: false, reason: 'not-a-file' }
    if (expectedVersion === undefined && log.get(sessionId, backup.path) === undefined) return { ok: false, reason: 'no-backup' }
    await ctx.fs.deleteFile(canonical, { version: info.version })
    outcome = { kind: 'absent' }
  } else {
    if (info !== undefined && typeof info.type === 'string' && info.type !== 'file') return { ok: false, reason: 'not-a-file' }
    let current = info === undefined ? null : undefined
    // A file that grew past the comparison bound differs from the bounded
    // pre-change snapshot. Do not read it into memory just to detect that;
    // the guarded write below still restores the recorded baseline.
    if (info !== undefined && !(typeof info.size === 'number' && info.size > MAX_BYTES)) {
      try {
        current = await ctx.fs.readText(canonical)
      } catch (error) {
        if (error?.code !== 'FS_NOT_TEXT' && error?.code !== 'FS_TOO_LARGE') throw error
        // A binary or over-bound current file is not equal to the text
        // baseline. It can still be replaced under the version guard.
      }
    }
    if (expectedVersion !== undefined && (info?.version ?? null) !== expectedVersion) return { ok: false, reason: 'stale' }
    if (info === undefined && log.get(sessionId, backup.path) === undefined) return { ok: false, reason: 'stale' }
    if (current === backup.content) {
      // The bytes may have been restored by rewind or another actor. Only
      // report that as complete if the version read before still stands and
      // this undo opportunity was not already consumed to reach this state.
      const still = await ctx.fs.stat(canonical)
      if (still !== undefined && still.version === info?.version) {
        log.consume(sessionId, backup.path)
        return { ok: true, action: 'already-restored' }
      }
      return { ok: false, reason: 'stale' }
    }
    if (log.get(sessionId, backup.path) === undefined) return { ok: false, reason: 'stale' }
    const written = await ctx.fs.writeText(canonical, backup.content, info === undefined
      ? { kind: 'createIfAbsent' }
      : { kind: 'replaceIfVersion', version: info.version })
    if (typeof written?.version === 'string') outcome = { kind: 'present', version: written.version }
    else outcome = { kind: 'unobserved' }
  }
  log.consume(sessionId, backup.path)
  // This is the same successful-mutation observation that tool writes emit.
  // It is emitted only after the guarded write returned. If no live agent
  // exists there is no gate to update; the dock still notices the invalidate.
  const agent = (() => { try { return ctx.get?.('agents')?.get?.(sessionId) } catch { return undefined } })()
  if (outcome.kind === 'present') {
    ctx.emit?.('fs/observed', canonical, { kind: 'present', version: /** @type {any} */ (outcome.version) }, agent === undefined ? undefined : { agent })
  } else if (outcome.kind === 'absent') {
    ctx.emit?.('fs/observed', canonical, { kind: 'absent' }, agent === undefined ? undefined : { agent })
  } else {
    // A provider returning no token must not make the next edit look stale or
    // fresh by guesswork. Try a fresh stat; otherwise only the dock refreshes.
    try {
      const after = await ctx.fs.stat(canonical)
      if (after !== undefined && typeof after.version === 'string') {
        ctx.emit?.('fs/observed', canonical, { kind: 'present', version: after.version }, agent === undefined ? undefined : { agent })
      }
    } catch { /* no authoritative observation */ }
  }
  const action = backup.content === null ? 'deleted' : 'restored'
  return { ok: true, action, path: backup.path }
}

/**
 * Register the changed-files unit and release it when the plugin unloads.
 * @param ctx - Host context carrying the session projection registry.
 */
export async function apply(ctx) {
  const log = new UndoLog()
  const live = createLiveTracker(ctx.fs, log)
  /** sessionId -> Set<() => void>, one notifier per open EventSource stream. */
  const liveClients = new Map()
  const closeLiveStreams = new Set()
  const announceLive = (sessionId) => {
    for (const notify of [...(liveClients.get(sessionId) ?? [])]) {
      try { notify() } catch { /* the stream is closing */ }
    }
  }
  installUndoHooks(ctx, log, sessionOf)
  ctx.effect(() => () => {
    for (const close of [...closeLiveStreams]) close()
    log.clear()
    live.dispose()
  }, 'file-changes-dock: undo log')
  ctx.on('session/disposed', (session) => {
    log.clearSession(session.id)
    live.disposeSession(session.id)
  })

  // Rewind restores files behind the tool layer and announces each restore by
  // emitting fs/observed. Tool writes emit the same event. This is the signal
  // to drop cached current-disk verdicts and to tell the strip to read again.
  ctx.on('fs/observed', (target, observation, actor) => {
    const owner = actor?.agent?.session?.id
    const affected = typeof owner === 'string'
      ? [owner]
      : [...new Set([...log.bySession.keys(), ...liveClients.keys()])]
    for (const sessionId of affected) {
      live.invalidate(sessionId)
      announceLive(sessionId)
    }
  })


  // `connection.fetch.register` returns the disposer itself, so the effect's
  // setup must CALL it: handing the method back would only schedule it.
  ctx.effect(() => ctx.connection.fetch.register({
    path: REVERT_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      let body
      try {
        body = await request.json()
      } catch {
        return new Response('Invalid revert request.', { status: 400 })
      }
      const sessionId = typeof body?.sessionId === 'string' ? body.sessionId : undefined
      const path = typeof body?.path === 'string' ? body.path : undefined
      const hasExpected = Object.hasOwn(body ?? {}, 'expectedVersion')
      let expected = undefined
      if (hasExpected) {
        if (typeof body.expectedVersion === 'string') expected = body.expectedVersion
        else if (body.expectedVersion === null) expected = null
        else return new Response('Invalid expected version.', { status: 400 })
      }
      if (sessionId === undefined || path === undefined || path.trim().length === 0) {
        return new Response('Invalid revert coordinates.', { status: 400 })
      }
      try {
        const result = await revertOne(ctx, log, sessionId, path, expected)
        live.invalidate(sessionId)
        announceLive(sessionId)
        return Response.json(result, { status: result.ok ? 200 : 409 })
      } catch (error) {
        live.invalidate(sessionId)
        announceLive(sessionId)
        // A failed conditional write is a conflict with the current file, not
        // an internal error: clients can read again and report it as stale.
        const code = typeof error?.code === 'string' ? error.code : ''
        const stale = code === 'FS_STALE_VERSION' || code === 'FS_NOT_FOUND' || code === 'FS_NOT_OBSERVED'
        if (stale) return Response.json({ ok: false, reason: 'stale' }, { status: 409 })
        return new Response(`Revert failed: ${error instanceof Error ? error.message : String(error)}`, { status: 500 })
      }
    },
  }), 'file-changes-dock: revert route')

  ctx.effect(() => ctx.connection.fetch.register({
    path: LIVE_PATH,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async (request) => {
      const sessionId = new URL(request.url).searchParams.get('sessionId')
      if (sessionId === null || sessionId.length === 0) return new Response('Missing sessionId.', { status: 400 })
      try {
        return Response.json(await live.snapshot(sessionId))
      } catch (error) {
        return new Response(`Live state failed: ${error instanceof Error ? error.message : String(error)}`, { status: 500 })
      }
    },
  }), 'file-changes-dock: live route')

  // An SSE stream only carries a "read the live snapshot again" hint. It has
  // no conversation or file content, and closes when the browser disconnects
  // or this plugin unloads. The next snapshot query is fully authenticated.
  ctx.effect(() => ctx.connection.fetch.register({
    path: LIVE_EVENTS_PATH,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async (request) => {
      const sessionId = new URL(request.url).searchParams.get('sessionId')
      if (sessionId === null || sessionId.length === 0) return new Response('Missing sessionId.', { status: 400 })
      const encoder = new TextEncoder()
      let clients = liveClients.get(sessionId)
      if (clients === undefined) { clients = new Set(); liveClients.set(sessionId, clients) }
      let closed = false
      let streamController
      let timer
      const close = () => {
        if (closed) return
        closed = true
        clearInterval(timer)
        clients.delete(notify)
        if (clients.size === 0) liveClients.delete(sessionId)
        closeLiveStreams.delete(close)
        try { streamController?.close() } catch { /* already cancelled */ }
      }
      const notify = () => {
        if (closed || streamController === undefined) return
        try { streamController.enqueue(encoder.encode('event: file-changes\ndata: changed\n\n')) } catch { close() }
      }
      const stream = new ReadableStream({
        start(value) { streamController = value },
        cancel() { close() },
      })
      timer = setInterval(() => {
        if (closed) { close(); return }
        try { streamController?.enqueue(encoder.encode(': keepalive\n\n')) } catch { close() }
      }, 20000)
      timer.unref?.()
      clients.add(notify)
      closeLiveStreams.add(close)
      request.signal?.addEventListener('abort', close, { once: true })
      if (request.signal?.aborted === true) close()
      return new Response(stream, { headers: {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache',
        'connection': 'keep-alive',
      } })
    },
  }), 'file-changes-dock: live events')

  // Awaiting the registration hands back a ready handle; the calling fiber
  // owns the release, so no extra disposer is registered here.
  await ctx.sessionProjections.register({
    key: KEY,
    stateSchema,
    init: () => initialState(),
    apply: fold,
    wire: { viewSchema, view, summary: false },
    // 2: every `files` entry may now carry `deleted`, and a later edit of the
    // same path clears it. A row folded before that rule cannot tell "removed"
    // from "edited", so it is discarded and the log refolds instead of serving a
    // stale non-deleted file.
    // 3: fold file-mutating PTC dispatch pairs too; v2 checkpoints undercounted nested writes.
    stateVersion: 3,
  })
}
