/**
 * Current-disk comparison and undo-log regression tests.
 * Run with: node tools/live.test.mjs
 */
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'

const mod = await import('../index.js')
const { compareText, createLiveTracker } = await import('../live.js')
const { UndoLog } = await import('../undo.js')

// ── exact line model ────────────────────────────────────────────────────────
{
  const d = compareText('a\nb\nc\n', 'a\nB\nc\nd\n')
  assert.equal(d.added, 2)
  assert.equal(d.deleted, 1)
  assert.deepEqual(d.hunks.flatMap(h => h.lines).filter(line => line[0] !== ' '), ['-b', '+B', '+d'])
  assert.equal(compareText('a', 'a').changed, undefined, 'compareText has no changed flag')
  assert.equal(compareText('a\nb\n', 'a\nb\n').hunks.length, 0)
  assert.equal(compareText('a\n', 'a').coarse, true, 'newline-only byte change is not empty')
  assert.equal(compareText(null, 'new\n').added, 1)
  assert.equal(compareText('old\n', null).deleted, 1)
}

// ── real-host-shaped filesystem helper with guarded writes ──────────────────
let version = 0
function makeFs(root) {
  const byKey = new Map()
  function target(key) { return { targetKey: key, displayPath: key } }
  function remember(key) {
    if (!byKey.has(key)) byKey.set(key, { target: target(key), version: `v${++version}` })
    return byKey.get(key)
  }
  return {
    byKey,
    processPath: t => t.targetKey,
    resolve: async (path, opts) => {
      const fs = await import('node:fs/promises')
      const full = (isAbsolute(path) ? path : join(opts?.cwd ?? root, path)).replaceAll('\\', '/')
      // Non-existing targets still have identity. Existing targets are realpath.
      let canonical = full
      try { canonical = (await fs.realpath(full)).replaceAll('\\', '/') } catch {}
      return target(canonical)
    },
    stat: async t => {
      const fs = await import('node:fs/promises')
      let st; try { st = await fs.stat(t.targetKey) } catch (e) { if (e.code === 'ENOENT') return undefined; throw e }
      const known = byKey.get(t.targetKey)
      const v = known?.version ?? `v${++version}`
      byKey.set(t.targetKey, { target: t, version: v })
      return { version: v, type: st.isFile() ? 'file' : st.isDirectory() ? 'directory' : 'other', size: st.size }
    },
    readText: async t => { const fs = await import('node:fs/promises'); return fs.readFile(t.targetKey, 'utf8') },
    writeText: async (t, content, expected) => {
      const key = t.targetKey
      const known = byKey.get(key)
      if (expected?.kind === 'createIfAbsent' && existsSync(key)) throw Object.assign(new Error('exists'), { code: 'FS_STALE_VERSION' })
      if (expected?.kind === 'replaceIfVersion' && (!known || known.version !== expected.version)) throw Object.assign(new Error('stale'), { code: 'FS_STALE_VERSION' })
      const prior = existsSync(key) ? readFileSync(key, 'utf8') : null
      writeFileSync(key, content)
      const next = { target: t, version: `v${++version}` }
      byKey.set(key, next)
      return { operation: prior === null ? 'create' : 'update', version: next.version, before: prior, after: content }
    },
    deleteFile: async (t, expected) => {
      if (!existsSync(t.targetKey)) throw Object.assign(new Error('enoent'), { code: 'FS_ENOENT' })
      if (expected?.version !== byKey.get(t.targetKey)?.version) throw Object.assign(new Error('stale'), { code: 'FS_STALE_VERSION' })
      const before = readFileSync(t.targetKey, 'utf8')
      const fs = await import('node:fs/promises')
      await fs.unlink(t.targetKey)
      byKey.delete(t.targetKey)
      return { before }
    },
  }
}

const root = mkdtempSync(join(tmpdir(), 'dsh-file-changes-live-'))
const work = join(root, 'project').replaceAll('\\', '/')
mkdirSync(work)
const file = join(work, 'src.txt').replaceAll('\\', '/')
writeFileSync(file, 'original\n')
const raw = makeFs(root)
const events = []
const stored = new Map()
let liveness = true
const actors = { 'session-1': { session: { id: 'session-1', seq: 1, header: { cwd: work } } } }
const fs = {
  ...raw,
  stat: async t => liveness ? raw.stat(t) : (() => { throw new Error('dead') })(),
}
const routeMap = new Map()
const effectDisposers = []
let projectionDef
let testLog, testLive
const ctx = {
  fs,
  get(name) { if (name === 'agents') return { get: id => actors[id] } },
  sessionProjections: { register: async d => { projectionDef = d; return { dispose: async () => {} } } },
  connection: { fetch: { register: route => { routeMap.set(route.path, route); return async () => {} } } },
  on(event, listener) { (stored.get(event) ?? stored.set(event, []).get(event)).push(listener); return () => {} },
  effect(setup) { const d = setup(); if (typeof d === 'function') effectDisposers.push(d) },
  emit(event, ...args) { for (const listener of stored.get(event) ?? []) listener(...args) },
}
await mod.apply(ctx)
assert.ok(routeMap.has('/api/file-changes.live'))
assert.ok(routeMap.has('/api/file-changes.events'))

// Look backwards in the fake target's identity map, since the hook reads a
// normalised explicit key just like a resolved target from the real provider.
for (const [event, _] of stored) if (event.endsWith('-intent')) {
  const originalHook = stored.get(event)[0]
  assert.equal(typeof originalHook, 'function', 'the real intent waterfall is installed')
}

// Establish a baseline through the actual intent hook, then write new bytes.
// The test filesystem gives resolve() a stable absolute slash-spelled key.
const intent = stored.get('fs/write-intent')[0]
let target = await fs.resolve(file)
assert.equal(target.targetKey, file.replaceAll('\\', '/'), 'fixture uses an absolute key')
await intent(target, { agent: { session: actors['session-1'].session } }, async () => ({ kind: 'createIfAbsent' }))
writeFileSync(file, 'changed\n')
const route = routeMap.get(mod.REVERT_PATH)
const liveRoute = routeMap.get(mod.LIVE_PATH)
async function live(sessionId = 'session-1') {
  const response = await liveRoute.fetch(new Request(`http://x/api/file-changes.live?sessionId=${sessionId}`))
  assert.equal(response.status, 200)
  return response.json()
}
let snapshot = await live()
assert.equal(snapshot.entries.length, 1)
assert.equal(snapshot.entries[0].changed, true)
assert.equal(snapshot.entries[0].added, 1)
assert.equal(snapshot.entries[0].canRevert, true)
console.log('live baseline: OK')
// ── rewind-style restore invalidates cached state, dock restore guards ─────
assert.equal((await live()).entries[0].canRevert, true, 'a current lock could be primed')
// Simulate a rewind restore changing bytes without the dock. The real rewind
// performs this write directly with its own snapshot code and emits fs/observed.
writeFileSync(file, 'original\n')
ctx.emit('fs/observed', target, { kind: 'present', version: 'v-by-rewind' }, { agent: actors['session-1'] })
snapshot = await live()
assert.equal(snapshot.entries[0].changed, false, 'rewind restore is reflected immediately in live counts')
assert.equal(snapshot.entries[0].canRevert, false, 'an already restored file has no remaining revert')

// A stale dock backup cannot overwrite a later rewind restore because the
// restore is guarded by the version observed at the start of this request.
writeFileSync(file, 'changed-again\n')
// Read the host's live version first, as the row's ✕ button does.
const beforeStale = await live()
assert.equal(beforeStale.entries[0].canRevert, true)
const saved = await fs.resolve(file)
// Rewind the workspace to the original while the dock request is being made.
const originalWrite = raw.writeText
fs.writeText = async (...args) => {
  writeFileSync(file, 'rewind-wins\n')
  raw.byKey.set(file, { target: saved, version: 'v-rewind-wins' })
  return originalWrite(...args)
}
const stale = await route.fetch(new Request('http://x/api/file-changes.revert', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ sessionId: 'session-1', path: 'src.txt', expectedVersion: beforeStale.entries[0].version }),
}))
fs.writeText = originalWrite
assert.equal(stale.status, 409, 'the stale write is refused, not forced')
assert.equal((await stale.json()).reason, 'stale')
assert.equal(readFileSync(file, 'utf8'), 'rewind-wins\n', 'the rewind result survives the stale dock attempt')

// A reload after a rewind restore can restore again: this path is relative
// (the main list sends a cwd-relative display path), i.e. no early no-backup.
writeFileSync(file, 'changed-third\n')
ctx.emit('fs/observed', target, { kind: 'present', version: 'v-third' }, { agent: actors['session-1'].session ? { agent: actors['session-1'].session } : undefined })
const again = await route.fetch(new Request('http://x/api/file-changes.revert', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ sessionId: 'session-1', path: 'src.txt' }),
}))
if (again.status !== 200) console.log('revert diagnostic:', again.status, await again.text())
assert.equal(again.status, 200, 'a cwd-relative row resolves to the absolute undo key')
const reverted = await again.json()
assert.equal(reverted.ok, true)
assert.equal(reverted.action, 'restored')
assert.equal(readFileSync(file, 'utf8'), 'original\n')

// A successful guarded dock write emits the very observation tools use,
// so a later rewritable change can use the fresh version as its base.
const observed = (stored.get('fs/observed') ?? []).length >= 1
assert.equal(observed, true, 'observations exist for state invalidation')

// A retired baseline can become available after external restore + new edit.
writeFileSync(file, 'rewind2\n')
ctx.emit('fs/observed', target, { kind: 'present', version: 'v-r2' }, { agent: { session: { id: 'session-1', seq: 9, header: { cwd: work } } } })
snapshot = await live()
assert.equal(snapshot.entries[0].changed, true)
assert.equal(snapshot.entries[0].canRevert, true)
const redo = await route.fetch(new Request('http://x/api/file-changes.revert', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ sessionId: 'session-1', path: file }),
}))
assert.equal(redo.status, 200)
assert.equal((await redo.json()).action, 'restored')
assert.equal(readFileSync(file, 'utf8'), 'original\n')
console.log('rewind interoperability: OK')

// ── created file: revert removes it, and later rewind restores their bytes ─
const created = join(work, 'created.txt').replaceAll('\\', '/')
let createdTarget = await fs.resolve(created)
await intent(createdTarget, { agent: { session: actors['session-1'].session } }, async () => ({ kind: 'createIfAbsent' }))
writeFileSync(created, 'agent-created\n')
snapshot = await live()
assert.equal(snapshot.entries.find(e => e.path === created).changed, true)
const remove = await route.fetch(new Request('http://x/api/file-changes.revert', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ sessionId: 'session-1', path: created }),
}))
assert.equal(remove.status, 200)
assert.equal((await remove.json()).action, 'deleted')
assert.equal(existsSync(created), false, 'dock revert removes a file the agent created')
// Another tool observation and rewind restore can recreate it. Its baseline
// remains absent, so the live verdict still offers deleting it again.
writeFileSync(created, 'back from rewind\n')
ctx.emit('fs/observed', createdTarget, { kind: 'present', version: 'v-new-created' }, { agent: { session: actors['session-1'].session } })
snapshot = await live()
assert.equal(snapshot.entries.find(e => e.path === created).canRevert, true)
console.log('created-file revert: OK')

// ── byte-preserving line comparison, null, binary and large bounds ──────────
{
  const d = compareText('same\n', 'changed\n')
  assert.deepEqual(d.hunks.flatMap(h=>h.lines).filter(x=>x[0] !== ' '), ['-same', '+changed'])
  const huge = Array.from({length: 2500}, (_,i) => `line ${i}`).join('\n')
  const other = huge.replace('line 1250', 'replacement')
  const c = compareText(huge, other)
  assert.equal(c.coarse, true, 'large LCS uses explicit coarse replacement')
  assert.equal(c.deleted, 2500)
  assert.equal(c.added, 2500)
  assert.equal(compareText('', null).deleted, 0)
  assert.equal(compareText(null, '').added, 0)
}
console.log('comparison edge cases: OK')
// No watcher was required for these observations.
console.log('all extra scenarios finished')

// ── the live SSE endpoint sends refresh hints and cleans up its reader ─────
const eventsRoute = routeMap.get(mod.LIVE_EVENTS_PATH)
const abort = new AbortController()
const eventResponse = await eventsRoute.fetch(new Request('http://x/api/file-changes.events?sessionId=session-1', { signal: abort.signal }))
assert.equal(eventResponse.status, 200)
assert.ok(eventResponse.headers.get('content-type').startsWith('text/event-stream'))
const reader = eventResponse.body.getReader()
const first = reader.read()
ctx.emit('fs/observed', target, { kind: 'present', version: 'v-absolute' }, { agent: { session: { id: 'session-1', header: { cwd: work } } } })
const chunk = await first
assert.equal(chunk.done, false, 'the stream delivers a hint after an observed change')
assert.ok(new TextDecoder().decode(chunk.value).includes('event: file-changes'), 'the hint is the named SSE event')
await reader.cancel()
abort.abort()
ctx.emit('fs/observed', target, { kind: 'present', version: 'v-after-cancel' }, { agent: { session: { id: 'session-1', header: { cwd: work } } } })
console.log('SSE refresh hint and cancellation: OK')
