/** Browser live-state and invalidation tests: node tools/client-live.test.mjs */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'client.js'), 'utf8')
let hookSlots = [], hookIndex = 0, effects = [], effectsRun = 0, dockEntry
const React = {
  createElement(type, props, ...children) { return { type, props: props ?? {}, children: children.flat(Infinity).filter(x => x !== null && x !== undefined && x !== false) } },
  useState(initial) { const at = hookIndex++; if (!(at in hookSlots)) hookSlots[at] = typeof initial === 'function' ? initial() : initial; return [hookSlots[at], next => { hookSlots[at] = typeof next === 'function' ? next(hookSlots[at]) : next }] },
  useMemo(factory, deps) { const at = hookIndex++; const old = hookSlots[at]; const same = old && deps && deps.length === old.deps.length && deps.every((x,i) => Object.is(x,old.deps[i])); if (same) return old.value; const value = factory(); hookSlots[at] = { value, deps }; return value },
  useEffect(effect, deps) { effectsRun += 1; effects.push({ effect, deps }) },
  useId() { return 'live-test-id' },
}
globalThis.document = { createElement: () => ({ setAttribute() {}, remove() {}, textContent: '' }), head: { appendChild() {} } }
let factory
new Function('window', source)({ __ModuleLoader__: { load(d) { factory = d.factory } } })
const plugin = factory(name => { assert.equal(name, 'react'); return React })
const listeners = {}
const dictionaries = {}
let opened = []
const ctx = {
  effect(setup) { setup() }, on() { return () => {} }, get() { return { openResource: x => opened.push(x) } },
  locale: { register(ns, copy) { dictionaries[ns] = copy } },
  slots: { inject(name, fn) { fn() }, register(options, component) { dockEntry = { options, component }; return () => {} } },
}
plugin.apply(ctx)
const injected = dockEntry.options.inject('session-1')
const liveFetches = []
let liveReply = undefined
globalThis.fetch = async (url) => { liveFetches.push(String(url)); if (String(url).startsWith('api/file-changes.live')) return { ok: liveReply !== null, status: liveReply ? 200 : 500, json: async () => liveReply }; return { ok: true, status: 200, json: async () => ({ turn: 1, total: 0, added: 0, deleted: 0, files: [] }) } }
const liveURL = 'api/file-changes.live?sessionId=session-1'
const summaryURL = 'api/changes.summary?sessionId=session-1&seq=12'
const projection = { turns: [{ turn: 1, seq: 12 }], files: [{ path: 'C:/work/a.txt', edits: 1, turn: 1 }] }
const summary = { turn: 1, total: 1, added: 10, deleted: 2, files: [{ path: 'C:/work/a.txt', display: 'a.txt', added: 10, deleted: 2 }] }
let subscribed = 0, unsubscribeCount = 0
const listenersKnown = []
liveReply = { revision: 0, observedAt: 1, entries: [{ path: 'C:/work/a.txt', exists: true, binary: false, kind: 'text', baselineExists: true, changed: true, comparable: true, added: 1, deleted: 0, coarse: false, canRevert: true, version: 'v10' }] }
const liveSnapshot = { [liveURL]: liveReply }
function props(snap = liveSnapshot) {
  return { ...injected, hooks: injected.hooks, sessionId: 'session-1',
    useLiveChanges: selector => selector(snap),
    useProjection: () => projection, useSessions: selector => selector({ byId: { 'session-1': { cwd: 'C:/work' } } }),
    useChangesSummary: selector => selector({ [summaryURL]: summary }), useChangesDiff: selector => selector({}),
    useSavedFiles: selector => selector(new Set()), useFileExistence: selector => selector({}),
    t: (key, values) => { const tpl = dictionaries.fileChanges.zh[key]; return values === undefined ? tpl : String(tpl).replace(/\{(\w+)\}/g, (w,k) => String(values[k])) },
  }
}
function find(tree, name) { if (!tree || typeof tree !== 'object') return []; const a = tree.props?.className === name ? [tree] : []; for (const c of tree.children ?? []) a.push(...find(c, name)); return a }
function render(over = {}) { hookIndex = 0; effects = []; const p = props(); for (const [k,v] of Object.entries(over)) p[k] = v; return dockEntry.component(p) }
// First render: live call is requested through the injected face.
let tree = render()
assert.equal(liveFetches.filter(x => x === liveURL).length, 0, 'fetch runs from an effect, not during render')
globalThis.fetch = async (url) => { liveFetches.push(String(url)); if (String(url).startsWith('api/file-changes.live')) return { ok: liveReply !== null, status: liveReply ? 200 : 500, json: async () => liveReply }; return { ok: true, status: 200, json: async () => String(url) === summaryURL ? summary : ({ turn: 1, total: 0, added: 0, deleted: 0, files: [] }) } }
for (const e of effects) await e.effect()
await Promise.resolve(); await Promise.resolve()
assert.equal(liveFetches.filter(x => x === liveURL).length, 1, 'a current state is fetched on mount')
const snap = injected.hooks.liveChanges.getSnapshot()
assert.equal(snap[liveURL].entries[0].added, 1)
// Re-render with the store snapshot, expand, live counts replace history counts.
tree = render({ useLiveChanges: selector => selector(snap) })
const header = find(tree, 'dsh-fc-header')[0]
assert.ok(header.props['aria-label'].includes('1'), 'current counts appear in the collapsed header')
header.props.onClick()
tree = render({ useLiveChanges: selector => selector(snap) })
let rows = find(tree, 'dsh-fc-row')
assert.equal(rows.length, 1)
assert.ok(rows[0].props['aria-label'].includes('+1'), 'current added count is drawn, not old +10')
assert.equal(rows[0].props['aria-label'].includes('-2'), false, 'old removed count is not drawn')
// Open a comparison: it is live data, and must not read the stale turn diff.
const diffButton = find(tree, 'dsh-fc-iconbtn').find(b => String(b.props['aria-label']).startsWith('查看与源文件的差异'))
assert.equal(diffButton.props.disabled, false)
diffButton.props.onClick()
tree = render({ useLiveChanges: selector => selector(snap) })
const diff = find(tree, 'dsh-fc-diff')[0]
assert.ok(diff, 'comparison drawn')
assert.equal(diff.props['data-file-changes-diff'], 'current')
assert.ok(!liveFetches.some(x => x.startsWith('api/changes.diff')), 'a current verdict replaces the stale historical diff')
// A tool write / rewind notification refreshes the snapshot, removing restored rows.
liveReply = { revision: 1, observedAt: 2, entries: [{ path: 'C:/work/a.txt', exists: true, binary: false, kind: 'text', baselineExists: true, changed: false, comparable: true, added: 0, deleted: 0, coarse: false, canRevert: false, version: 'v11' }] }
injected.hooks.liveChanges.reset()
await injected.loadLive(liveURL, true)
await Promise.resolve()
tree = render({ useLiveChanges: selector => selector(injected.hooks.liveChanges.getSnapshot()) })
assert.equal(tree, null, 'a file restored by rewind leaves the changed-files strip')
console.log('file-changes-dock: browser live state OK')
