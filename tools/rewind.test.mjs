/**
 * Interoperability test between the dock and the installed rewind SnapshotStore.
 * Everything lives in a temporary directory; this never opens a real session.
 * Run with DSH's Node-based Electron executable (or Node 22+) with the
 * installed DSH profile selected. Discovery uses DSH_HOME / DSH_INSTALL_DIR /
 * DSH_PROFILE_DIR (the DSH shell exports them); no user path is hard-coded.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

/** Use DSH's installed bundled packages when loading the third-party rewind module in a standalone Node test. */
import { register } from 'node:module'
const home = process.env.DSH_HOME ?? join(process.env.USERPROFILE ?? process.env.HOME ?? '.', '.dsh')
const profileDir = process.env.DSH_PROFILE_DIR ?? join(home, 'profiles', process.env.DSH_PROFILE ?? 'desktop')
const installDir = process.env.DSH_INSTALL_DIR
if (installDir === undefined) throw new Error('Set DSH_INSTALL_DIR to the installed @deepseek-ai/dsh directory (the DSH shell already exports it) for this optional interoperability test')
// DSH_INSTALL_DIR names the dsh package under .../node_modules/@deepseek-ai.
const dshModules = pathToFileURL(resolve(installDir, '../../') + (resolve(installDir, '../../').endsWith('node_modules') ? '/' : '/node_modules/')).href
const rewindEntry = join(profileDir, 'node_modules', 'dsh-rewind-plugin', 'lib', 'index.js')
if (!existsSync(rewindEntry)) throw new Error('Optional interoperability test needs dsh-rewind-plugin installed in the selected DSH profile (expected: ' + rewindEntry + ')')
register('data:text/javascript,' + encodeURIComponent(`
export async function resolve(specifier, context, next) {
  if (specifier.startsWith('@deepseek-ai/')) return next(specifier, { ...context, parentURL: ${JSON.stringify(dshModules)} })
  return next(specifier, context)
}
`))
const rewind = await import(pathToFileURL(rewindEntry).href)
const mod = await import('../index.js')
const root = mkdtempSync(join(tmpdir(), 'dsh-dock-rewind-'))
const work = join(root, 'project')
mkdirSync(work)
const file = join(work, 'guide.txt')
writeFileSync(file, 'HEAD\n')
const store = new rewind.SnapshotStore(join(root, 'snapshots'))
const sid = 'rewind-interop-test'
const version = 1
const session = { id: sid, version, messageIds: ['m1', 'm2', 'm3'] }
await store.loadSession(session)

// Message 1 begins: there is no file change yet. The next write is first touch.
await store.createCheckpoints(sid, version, ['m1'])
const firstTouch = await import('node:fs').then(fs => fs)
await store.captureFirstTouch(sid, file)
writeFileSync(file, 'FROM AGENT\n')
// Message 2 boundary captures the agent version, which can be restored later.
await store.createCheckpoints(sid, version, ['m2'])
writeFileSync(file, 'SECOND TURN\n')
await store.createCheckpoints(sid, version, ['m3'])

const p1 = await store.preview(sid, 'm1')
assert.deepEqual(p1.files, [{ path: file, action: 'restore' }])
// Real rewind restore to m1, in its own lock and with its original snapshot.
const back = await store.restoreAfter(sid, 'm1')
assert.deepEqual(back.failed, [])
assert.deepEqual(back.restored, [file])
assert.equal(readFileSync(file, 'utf8'), 'HEAD\n')
console.log('real rewind restore: OK')

// A dock baseline recorded through the same hook type: this proves its undo
// still has a backup and that the dock state can see the rewind result.
const { UndoLog } = await import('../undo.js')
const log = new UndoLog()
log.record(sid, file, 'HEAD\n', 1)
const { createLiveTracker } = await import('../live.js')
let versionCounter = 0
const tokens = new Map()
const fs = {
  stat: async t => { const exists = existsSync(t.targetKey); return exists ? { version: tokens.get(t.targetKey) ?? 'v0', type: 'file' } : undefined },
  readText: async t => readFileSync(t.targetKey, 'utf8'),
  resolve: async p => ({ targetKey: p, displayPath: p }),
}
const live = createLiveTracker(fs, log)
let current = await live.snapshot(sid)
assert.equal(current.entries[0].changed, false, 'rewind restored the dock baseline')
assert.equal(current.entries[0].canRevert, false, 'already restored content is not offered again')

// The user edits again; a new disk state becomes a new undo opportunity.
writeFileSync(file, 'AFTER REWIND\n')
tokens.set(file, 'v-after-rewind')
live.invalidate(sid)
current = await live.snapshot(sid)
assert.equal(current.entries[0].changed, true)
assert.equal(current.entries[0].canRevert, true)
console.log('dock follows rewind restore: OK')

// Rewind to message 2: the live comparison must follow the restored agent bytes,
// not keep letting the old m1 baseline read as current. (No rewind store change
// is made here; the restoration is actual.)
const to2 = await store.restoreAfter(sid, 'm2')
assert.deepEqual(to2.failed, [])
assert.equal(readFileSync(file, 'utf8'), 'FROM AGENT\n')
tokens.set(file, 'v-message2')
live.invalidate(sid)
current = await live.snapshot(sid)
assert.equal(current.entries[0].changed, true, 'a later rewind checkpoint is reflected too')
assert.equal(current.entries[0].canRevert, true)
console.log('subsequent rewind checkpoint: OK')

// Another message boundary after restore must be able to snapshot and use the
// then-current disk again for a further rewind.
await store.createCheckpoints(sid, version, ['m4'])
writeFileSync(file, 'NEW TURN\n')
await store.createCheckpoints(sid, version, ['m5'])
const again = await store.restoreAfter(sid, 'm2')
assert.deepEqual(again.failed, [])
assert.equal(readFileSync(file, 'utf8'), 'FROM AGENT\n', 'm2 still restores the version captured after the dock/rewind edits')
console.log('rewind after another turn: OK')
rmSync(root, { recursive: true, force: true })
console.log('file-changes-dock: rewind interoperability OK')
