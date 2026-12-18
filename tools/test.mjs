/**
 * Unit tests for the changed-files projection fold.
 *
 * No test runner is installed for this workspace, so the fold is exercised
 * directly: the same exported functions the Host half registers are imported,
 * fed a synthetic committed event stream, and the wire value is asserted.
 *
 *   node tools/test.mjs
 */
import assert from 'node:assert/strict'

const mod = await import('../index.js')
assert.equal(typeof mod.apply, 'function', 'host half exports apply')
assert.deepEqual(
  mod.inject,
  ['sessionProjections', 'fs', 'connection'],
  'host half declares the projection, filesystem, and route services',
)

// The fold is internal; register into a fake registry to obtain it the way the
// Host does, then drive it with events. The intent hooks and the revert route are
// captured here too, so the undo path is exercised rather than assumed.
const intentListeners = new Map()
const routes = new Map()
let disk = new Map()

const fakeTarget = path => ({
  targetKey: path,
  displayPath: path,
})

const fakeFs = {
  processPath: target => target.targetKey,
  resolve: async (path) => fakeTarget(path),
  stat: async (target) => (disk.has(target.targetKey) ? { version: 'v1' } : undefined),
  readText: async (target) => {
    const content = disk.get(target.targetKey)
    if (content === undefined) throw new Error('ENOENT')
    return content
  },
  writeText: async (target, content) => {
    disk.set(target.targetKey, content)
    return { operation: disk.has(target.targetKey) ? 'update' : 'create', version: 'v2', before: null, after: content }
  },
  deleteFile: async (target) => {
    const before = disk.get(target.targetKey)
    disk.delete(target.targetKey)
    return { before: before ?? null, after: null, version: 'v3' }
  },
}

let definition
const ctx = {
  sessionProjections: {
    register: async (value) => {
      definition = value
      return { stateOf: () => undefined, readerFor: () => () => undefined, dispose: async () => {} }
    },
  },
  fs: fakeFs,
  connection: {
    fetch: {
      register: (route) => {
        routes.set(route.path, route)
        return async () => {}
      },
    },
  },
  on: (event, listener) => {
    intentListeners.set(event, listener)
    return () => {}
  },
  // The real service calls the setup and keeps its disposer; a fake that merely
  // stored the closure would never register anything, so call it here.
  effect: (setup) => {
    const dispose = setup()
    return () => { if (typeof dispose === 'function') dispose() }
  },
}
await mod.apply(ctx)
assert.ok(definition, 'registration reached the registry')
assert.equal(definition.key, 'fileChanges')
assert.equal(definition.wire.summary, false, 'the strip is not a session-summary value')
for (const event of ['fs/write-intent', 'fs/edit-intent', 'fs/delete-intent']) {
  assert.equal(typeof intentListeners.get(event), 'function', `${event} is observed`)
}
assert.ok(routes.has(mod.REVERT_PATH), 'the revert route is registered')

const applyEvent = (state, event) => definition.apply(state, event)
const viewOf = state => definition.wire.view(state)
const parse = value => definition.stateSchema.parse(value)

const seqOf = (state) => viewOf(state).turns.map(turn => turn.seq)

// ── empty log ────────────────────────────────────────────────────────────────
let state = definition.init({ id: 's1' }, 0)
assert.deepEqual(viewOf(state), { turns: [], files: [] })

// ── an unrelated event keeps the state reference ─────────────────────────────
for (const unrelated of ['turn/start', 'assistant/message', 'user/message', 'session/end-seed']) {
  assert.equal(applyEvent(state, { type: unrelated, seq: 0, data: {} }), state, `${unrelated} is ignored`)
}

// ── workspace/changes announcements ─────────────────────────────────────────
state = applyEvent(state, { type: 'workspace/changes', seq: 4, data: { turn: 1 } })
assert.deepEqual(viewOf(state).turns, [{ turn: 1, seq: 4 }])

// A later announcement for the same turn replaces the earlier sequence.
state = applyEvent(state, { type: 'workspace/changes', seq: 9, data: { turn: 1 } })
assert.deepEqual(viewOf(state).turns, [{ turn: 1, seq: 9 }], 'the latest announcement wins')

// A malformed payload is refused rather than folded.
const before = state
state = applyEvent(state, { type: 'workspace/changes', seq: 10, data: { turn: 'x' } })
assert.equal(state, before, 'a malformed turn number is ignored')

state = applyEvent(state, { type: 'workspace/changes', seq: 11, data: { turn: 2 } })
assert.deepEqual(viewOf(state).turns, [{ turn: 1, seq: 9 }, { turn: 2, seq: 11 }], 'turns stay ordered')

// ── fallback paths from file tools ──────────────────────────────────────────
// `write` reports its canonical path on the result metadata.
state = applyEvent(state, {
  type: 'tool/call', seq: 12,
  data: { turn: 2, step: 1, callId: 'c1', name: 'write', arguments: '{"file_path":"a.txt","content":"x"}' },
})
assert.deepEqual(viewOf(state).files, [], 'a call alone lists nothing')
state = applyEvent(state, {
  type: 'tool/result', seq: 13,
  data: { turn: 2, step: 1, message: { source: { callId: 'c1' } }, meta: { path: '/w/a.txt', diffs: [{ path: '/w/a.txt', oldText: null, newText: 'x' }] } },
})
assert.deepEqual(viewOf(state).files, [{ path: '/w/a.txt', edits: 1, turn: 2 }])

// A failed result contributes nothing.
state = applyEvent(state, {
  type: 'tool/call', seq: 14,
  data: { turn: 2, step: 1, callId: 'c2', name: 'edit', arguments: '{"file_path":"b.txt"}' },
})
const afterCall = state
state = applyEvent(state, {
  type: 'tool/result', seq: 15,
  data: { turn: 2, step: 1, message: { source: { callId: 'c2' }, isError: true }, meta: { path: '/w/b.txt' } },
})
assert.equal(state, afterCall, 'a failed mutation is not a change')

// Editing the same path again bumps its counter in place.
state = applyEvent(state, {
  type: 'tool/call', seq: 16,
  data: { turn: 3, step: 1, callId: 'c3', name: 'edit', arguments: '{"file_path":"/w/a.txt"}' },
})
state = applyEvent(state, {
  type: 'tool/result', seq: 17,
  data: { turn: 3, step: 1, message: { source: { callId: 'c3' } }, meta: { path: '/w/a.txt' } },
})
assert.deepEqual(viewOf(state).files, [{ path: '/w/a.txt', edits: 2, turn: 3 }], 'one row per path')

// `apply_patch` reports one diff per touched file.
state = applyEvent(state, {
  type: 'tool/call', seq: 18,
  data: { turn: 3, step: 2, callId: 'c4', name: 'apply_patch', arguments: '{}' },
})
state = applyEvent(state, {
  type: 'tool/result', seq: 19,
  data: {
    turn: 3, step: 2, message: { source: { callId: 'c4' } },
    meta: { diffs: [{ path: '/w/b.txt', oldText: 'a', newText: 'b' }, { path: '/w/c.txt', oldText: 'a', newText: 'c' }] },
  },
})
assert.deepEqual(viewOf(state).files.map(file => file.path), ['/w/a.txt', '/w/b.txt', '/w/c.txt'])

// `str_replace_editor` names its target in the call, not in the result metadata.
state = applyEvent(state, {
  type: 'tool/call', seq: 20,
  data: { turn: 3, step: 3, callId: 'c5', name: 'str_replace_editor', arguments: '{"command":"str_replace","path":"/w/d.txt","old_str":"a","new_str":"b"}' },
})
assert.deepEqual(viewOf(state).files.map(file => file.path), ['/w/a.txt', '/w/b.txt', '/w/c.txt'], 'a pending call still lists nothing')
state = applyEvent(state, {
  type: 'tool/result', seq: 21,
  data: { turn: 3, step: 3, message: { source: { callId: 'c5' } } },
})
assert.deepEqual(viewOf(state).files.map(file => file.path), ['/w/a.txt', '/w/b.txt', '/w/c.txt', '/w/d.txt'])

// A non-mutating editor command is not a change.
const beforeView = viewOf(state)
state = applyEvent(state, {
  type: 'tool/call', seq: 22,
  data: { turn: 3, step: 4, callId: 'c6', name: 'str_replace_editor', arguments: '{"command":"view","path":"/w/e.txt"}' },
})
assert.equal(viewOf(state), beforeView, 'view is not a mutation')

// A result whose call this unit never classified as a mutation is not a change:
// `read` and shell results also carry `meta.path`.
state = applyEvent(state, {
  type: 'tool/call', seq: 22,
  data: { turn: 3, step: 5, callId: 'c7', name: 'read', arguments: '{"file_path":"/w/read.txt"}' },
})
const afterRead = state
state = applyEvent(state, {
  type: 'tool/result', seq: 23,
  data: { turn: 3, step: 5, message: { source: { callId: 'c7' } }, meta: { path: '/w/read.txt' } },
})
assert.equal(state, afterRead, 'a read result carrying a path is not a file change')

// A result with no remembered call is likewise ignored.
state = applyEvent(state, {
  type: 'tool/result', seq: 24,
  data: { turn: 3, step: 6, message: { source: { callId: 'unknown' } }, meta: { path: '/w/ghost.txt' } },
})
assert.equal(state, afterRead, 'an unmatched result contributes nothing')
assert.equal(viewOf(state).files.some(file => file.path === '/w/read.txt' || file.path === '/w/ghost.txt'), false)

// ── wire identity ──────────────────────────────────────────────────────────
// Bookkeeping in `calls` must not republish: the view is keyed on `files`.
state = applyEvent(state, {
  type: 'tool/call', seq: 30,
  data: { turn: 3, step: 7, callId: 'pending', name: 'write', arguments: '{"file_path":"/w/z.txt","content":""}' },
})
const published = viewOf(state)
assert.deepEqual(published.files.map(file => file.path), ['/w/a.txt', '/w/b.txt', '/w/c.txt', '/w/d.txt'], 'a pending call adds no row')
assert.equal(viewOf(state), published, 'a pending call keeps the published value')
assert.equal(definition.wire.view(state), published, 'repeat reads reuse the memo')

// A real change mints a new value.
state = applyEvent(state, {
  type: 'tool/result', seq: 31,
  data: { turn: 3, step: 7, message: { source: { callId: 'pending' } }, meta: { path: '/w/z.txt' } },
})
assert.notEqual(viewOf(state), published, 'a new files array publishes')
assert.deepEqual(viewOf(state).files.map(file => file.path), ['/w/a.txt', '/w/b.txt', '/w/c.txt', '/w/d.txt', '/w/z.txt'])

// ── removal marking ────────────────────────────────────────────────────────
// `apply_patch` deleting a file is the one signal for "this path is gone": the
// applied diff of a deletion looks like an update that empties the file.
const patchArgs = {
  input: [
    '*** Begin Patch',
    '*** Add File: added.txt',
    '+hello',
    '*** Update File: moved.txt',
    '*** Move to: renamed.txt',
    '@@',
    '-old',
    '+new',
    '*** Delete File: gone/deep/file.txt',
    '*** End Patch',
  ].join('\n'),
}
state = applyEvent(state, {
  type: 'tool/call', seq: 40,
  data: { turn: 4, step: 1, callId: 'p1', name: 'apply_patch', arguments: JSON.stringify(patchArgs) },
})
state = applyEvent(state, {
  type: 'tool/result', seq: 41,
  data: {
    turn: 4, step: 1, message: { source: { callId: 'p1' } },
    meta: { diffs: [
      { path: '/w/added.txt', oldText: null, newText: 'hello' },
      { path: '/w/renamed.txt', oldText: 'old', newText: 'new' },
      { path: '/w/renamed.txt', oldText: 'old', newText: 'new' },
      { path: '/w/gone/deep/file.txt', oldText: 'x', newText: '' },
    ] },
  },
})
const byPath = Object.fromEntries(viewOf(state).files.map(file => [file.path, file]))
assert.equal(byPath['/w/gone/deep/file.txt']?.deleted, true, 'a patch-deleted file is marked')
assert.equal(byPath['/w/added.txt']?.deleted, undefined, 'an added file is not marked')
assert.equal(byPath['/w/renamed.txt']?.deleted, undefined, 'a moved-to file is not marked')

// A move's SOURCE leaves nothing behind, so the source path is marked too. The
// patch names it relative to the working directory while the result is absolute.
state = applyEvent(state, {
  type: 'tool/call', seq: 44,
  data: { turn: 6, step: 1, callId: 'p3', name: 'apply_patch', arguments: JSON.stringify({
    input: ['*** Begin Patch', '*** Update File: src/old-name.cpp', '*** Move to: src/new-name.cpp', '@@', '-a', '+b', '*** End Patch'].join('\n'),
  }) },
})
state = applyEvent(state, {
  type: 'tool/result', seq: 45,
  data: {
    turn: 6, step: 1, message: { source: { callId: 'p3' } },
    // The host reports the destination and the now-absent source.
    meta: { diffs: [
      { path: '/w/src/new-name.cpp', oldText: 'a', newText: 'b' },
      { path: '/w/src/old-name.cpp', oldText: 'a', newText: '' },
    ] },
  },
})
const moved = Object.fromEntries(viewOf(state).files.map(file => [file.path, file]))
assert.equal(moved['/w/src/old-name.cpp']?.deleted, true, 'a move marks its source path')
assert.equal(moved['/w/src/new-name.cpp']?.deleted, undefined, 'a move does not mark its destination')

// A later recreation clears the mark, because the path exists again.
state = applyEvent(state, {
  type: 'tool/call', seq: 42,
  data: { turn: 5, step: 1, callId: 'p2', name: 'write', arguments: '{"file_path":"/w/gone/deep/file.txt","content":"back"}' },
})
state = applyEvent(state, {
  type: 'tool/result', seq: 43,
  data: { turn: 5, step: 1, message: { source: { callId: 'p2' } }, meta: { path: '/w/gone/deep/file.txt' } },
})
const recreated = viewOf(state).files.find(file => file.path === '/w/gone/deep/file.txt')
assert.equal(recreated?.deleted, undefined, 'recreating the path clears the mark')

// ── revert: the ✕ restores the pre-change bytes ──────────────────────────────
// A write through the intent waterfall snapshots the old content first.
disk = new Map([['/w/revert-me.txt', 'original content']])
const writeIntent = intentListeners.get('fs/write-intent')
let delegated = 0
const decision = await writeIntent(
  fakeTarget('/w/revert-me.txt'),
  { agent: { session: { id: 's1', seq: 7 } } },
  async () => { delegated += 1; return { kind: 'createIfAbsent' } },
)
assert.equal(delegated, 1, 'the delegated decision still runs')
assert.deepEqual(decision, { kind: 'createIfAbsent' }, 'the listener returns the delegated decision unchanged')

// The agent now overwrites the file; the backup still holds the original.
disk.set('/w/revert-me.txt', 'agent version')
const route = routes.get(mod.REVERT_PATH)
const revert = await route.fetch(new Request('http://x/api/file-changes.revert', {
  method: 'POST',
  body: JSON.stringify({ sessionId: 's1', path: '/w/revert-me.txt' }),
}))
assert.equal(revert.status, 200, 'the revert route accepts recorded coordinates')
const reverted = await revert.json()
assert.equal(reverted.action, 'restored')
assert.equal(disk.get('/w/revert-me.txt'), 'original content', 'the file holds its pre-change bytes again')

// A second attempt has nothing left to restore.
const again = await route.fetch(new Request('http://x/api/file-changes.revert', {
  method: 'POST',
  body: JSON.stringify({ sessionId: 's1', path: '/w/revert-me.txt' }),
}))
assert.equal(again.status, 409, 'a second revert is refused rather than guessing')
assert.equal((await again.json()).reason, 'no-backup')

// A file the agent CREATED is removed by revert: its pre-change state was absent.
disk = new Map()
await writeIntent(
  fakeTarget('/w/brand-new.txt'),
  { agent: { session: { id: 's1', seq: 8 } } },
  async () => undefined,
)
disk.set('/w/brand-new.txt', 'created by the agent')
const removeCreated = await route.fetch(new Request('http://x/api/file-changes.revert', {
  method: 'POST',
  body: JSON.stringify({ sessionId: 's1', path: '/w/brand-new.txt' }),
}))
assert.equal(removeCreated.status, 200)
assert.equal((await removeCreated.json()).action, 'deleted', 'reverting a created file removes it')
assert.equal(disk.has('/w/brand-new.txt'), false)

// A path never seen by the intent hooks cannot be reverted.
const unknown = await route.fetch(new Request('http://x/api/file-changes.revert', {
  method: 'POST',
  body: JSON.stringify({ sessionId: 's1', path: '/w/never-touched.txt' }),
}))
assert.equal(unknown.status, 409, 'an unrecorded path is refused')

// Bad coordinates are a client error, not a server fault.
const bad = await route.fetch(new Request('http://x/api/file-changes.revert', {
  method: 'POST',
  body: JSON.stringify({}),
}))
assert.equal(bad.status, 400, 'missing coordinates are rejected')

// ── PTC nested tool dispatches ─────────────────────────────────────────────
// A run_code call dispatches file tools through its own PTC event pair. The
// start carries arguments as an object; the result carries metadata directly
// on data, with its isError flag at top level. Both must be folded as changes.
let ptc = definition.init({ id: 'ptc' }, 0)
ptc = applyEvent(ptc, {
  type: 'tool/ptc-dispatch-start', seq: 50,
  data: { subCallId: 'root:ptc:1', rootCallId: 'root', name: 'write',
    arguments: { file_path: '/w/nested.txt', content: 'first' } },
})
assert.deepEqual(viewOf(ptc).files, [], 'a nested dispatch start alone adds no row')
ptc = applyEvent(ptc, {
  type: 'tool/ptc-dispatch', seq: 51,
  data: { subCallId: 'root:ptc:1', rootCallId: 'root', name: 'write',
    arguments: { file_path: '/w/nested.txt', content: 'first' }, isError: false,
    meta: { path: '/w/nested.txt', diffs: [{ path: '/w/nested.txt', oldText: null, newText: 'first' }] } },
})
assert.deepEqual(viewOf(ptc).files, [{ path: '/w/nested.txt', edits: 1, turn: 0 }],
  'a successful nested write lists its file')
// A failed nested dispatch does not record a row.
ptc = applyEvent(ptc, { type: 'tool/ptc-dispatch-start', seq: 52,
  data: { subCallId: 'root:ptc:2', name: 'edit', arguments: { file_path: '/w/nested-fail.txt' } } })
ptc = applyEvent(ptc, { type: 'tool/ptc-dispatch', seq: 53,
  data: { subCallId: 'root:ptc:2', name: 'edit', isError: true,
    meta: { path: '/w/nested-fail.txt' } } })
assert.deepEqual(viewOf(ptc).files.map(file => file.path), ['/w/nested.txt'])
// A second nested edit to the same path bumps the count.
ptc = applyEvent(ptc, { type: 'tool/ptc-dispatch-start', seq: 54,
  data: { subCallId: 'root:ptc:3', name: 'edit', arguments: { file_path: '/w/nested.txt' } } })
ptc = applyEvent(ptc, { type: 'tool/ptc-dispatch', seq: 55,
  data: { subCallId: 'root:ptc:3', name: 'edit', isError: false, meta: { path: '/w/nested.txt' } } })
assert.deepEqual(viewOf(ptc).files, [{ path: '/w/nested.txt', edits: 2, turn: 0 }])
// Nested apply_patch reports one diff per file and its delete/move markers apply.
const ptcPatch = ['*** Begin Patch', '*** Update File: moved-old.txt', '*** Move to: moved-new.txt', '@@', '-a', '+b',
  '*** Delete File: gone.txt', '*** End Patch'].join('\n')
ptc = applyEvent(ptc, { type: 'tool/ptc-dispatch-start', seq: 56,
  data: { subCallId: 'root:ptc:4', name: 'apply_patch', arguments: { input: ptcPatch } } })
ptc = applyEvent(ptc, { type: 'tool/ptc-dispatch', seq: 57,
  data: { subCallId: 'root:ptc:4', name: 'apply_patch', isError: false,
    meta: { diffs: [{ path: '/w/moved-new.txt', oldText: 'a', newText: 'b' }, { path: '/w/gone.txt', oldText: 'x', newText: '' }] } } })
assert.equal(viewOf(ptc).files.find(file => file.path === '/w/gone.txt')?.deleted, true)
assert.equal(viewOf(ptc).files.find(file => file.path === '/w/moved-new.txt')?.deleted, undefined)
assert.equal(viewOf(ptc).files.some(file => file.path.split('/').includes('moved-old.txt')), false)
// Non-mutation nested tools are ignored.
ptc = applyEvent(ptc, { type: 'tool/ptc-dispatch-start', seq: 58,
  data: { subCallId: 'root:ptc:5', name: 'read', arguments: { file_path: '/w/read.txt' } } })
const beforePtcRead = ptc
ptc = applyEvent(ptc, { type: 'tool/ptc-dispatch', seq: 59,
  data: { subCallId: 'root:ptc:5', name: 'read', isError: false, meta: { path: '/w/read.txt' } } })
assert.equal(ptc, beforePtcRead, 'nested read is not a change')
assert.equal(definition.stateVersion, 3, 'v2 empty checkpoints must refold with nested dispatch support')

// ── checkpoint compatibility ───────────────────────────────────────────────
const roundTrip = parse(JSON.parse(JSON.stringify(state)))
assert.deepEqual(viewOf(roundTrip), viewOf(state), 'the state survives a checkpoint round trip')
// A rejected row is what makes the registry refold the log from the start;
// quietly returning an empty state would keep its watermark and lose history.
assert.throws(() => parse({}), 'a malformed row is rejected')
assert.throws(() => parse({ turns: [{ turn: 'x' }], files: [], calls: {} }), 'a bad turn entry is rejected')
assert.throws(() => parse({ turns: [], files: [{ path: '' }], calls: {} }), 'a bad file entry is rejected')
// An unknown extra field is forward-compatible and must still seed a fold.
assert.deepEqual(viewOf(parse({ turns: [], files: [], calls: {}, future: 1 })), { turns: [], files: [] })

console.log('file-changes-dock: host fold OK')
