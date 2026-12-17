/**
 * Render test for the browser half.
 *
 * The page's module loader supplies React from its shared module table, which
 * no Node test can import for an unbuilt plugin. This harness supplies a small
 * React shim (the hooks the dock uses) and a fake Client context, then drives
 * the exported factory exactly as `window.__ModuleLoader__` would: register the
 * factory, apply the plugin, capture the dock entry, and render it against
 * synthetic projection rows.
 *
 *   node tools/client.test.mjs
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'client.js'), 'utf8')

// ── React shim ───────────────────────────────────────────────────────────────
// Hooks read/write a per-render slot table; effects run after the render, which
// is enough to assert the tree and the one-shot summary loads.
let hookSlots = []
let hookIndex = 0
let effectQueue = []
let pendingFetch = []

const React = {
  createElement(type, props, ...children) {
    const flat = children.flat(Infinity).filter(child => child !== null && child !== undefined && child !== false)
    return { type, props: props ?? {}, children: flat }
  },
  useState(initial) {
    const at = hookIndex++
    if (!(at in hookSlots)) hookSlots[at] = typeof initial === 'function' ? initial() : initial
    const set = (next) => { hookSlots[at] = typeof next === 'function' ? next(hookSlots[at]) : next }
    return [hookSlots[at], set]
  },
  useMemo(factory, deps) {
    const at = hookIndex++
    const previous = hookSlots[at]
    const same = previous !== undefined && deps !== undefined && deps.length === previous.deps.length
      && deps.every((value, index) => Object.is(value, previous.deps[index]))
    if (same) return previous.value
    const value = factory()
    hookSlots[at] = { value, deps }
    return value
  },
  useEffect(effect, deps) {
    const at = hookIndex++
    const previous = hookSlots[at]
    const same = previous !== undefined && deps !== undefined && deps.length === previous.deps.length
      && deps.every((value, index) => Object.is(value, previous.deps[index]))
    if (!same) {
      hookSlots[at] = { deps }
      effectQueue.push(effect)
    }
  },
  useId() {
    return 'test-id'
  },
}

// ── module loader shim ───────────────────────────────────────────────────────
// The browser half is a classic script that registers itself on the page's
// loader, so it is evaluated here with `window` in scope rather than imported.
let factory
const loaderWindow = {
  __ModuleLoader__: {
    load(descriptor) {
      assert.equal(descriptor.id, '@local/dsh-file-changes-dock')
      factory = descriptor.factory
    },
  },
}
const run = new Function('window', `${source}\n`)
run(loaderWindow)
assert.equal(typeof factory, 'function', 'the bundle registered its factory')
globalThis.fetch = (url) => {
  pendingFetch.push(url)
  const response = {
    ok: true,
    json: async () => replies[url] ?? { turn: 1, files: [], total: 0, added: 0, deleted: 0 },
  }
  return Promise.resolve(response)
}
const replies = {}

// The factory only needs the two React modules.
const plugin = factory((name) => {
  if (name === 'react') return React
  throw new Error(`unexpected module request: ${name}`)
})
assert.deepEqual(plugin.inject, ['slots', 'locale'])
assert.equal(typeof plugin.apply, 'function')

// ── fake Client context ──────────────────────────────────────────────────────
// The bundle inserts its stylesheet on activation; record it instead of mutating
// a real document.
const styleTags = []
globalThis.document = {
  createElement: () => ({ setAttribute() {}, remove() {}, textContent: '' }),
  head: { appendChild: (tag) => { styleTags.push(tag) } },
}

const dictionaries = []
let dockEntry
let injected
const ctx = {
  effect: (factoryFn) => { factoryFn(); return () => {} },
  on: () => () => {},
  get: () => ({ openResource: (address) => { opened.push(address) } }),
  locale: { register: (ns, copy) => { dictionaries.push({ ns, copy }) } },
  slots: {
    inject: (name, register) => { register() },
    register: (options, component) => {
      assert.equal(options.name, 'conversation.input.dock')
      assert.equal(options.id, 'file-changes')
      assert.equal(options.order, 5)
      dockEntry = { options, component }
      return () => {}
    },
  },
}
const opened = []
plugin.apply(ctx)
assert.ok(dockEntry, 'the dock entry registered')
assert.deepEqual(dictionaries.map(entry => entry.ns), ['fileChanges'])
assert.ok(dictionaries[0].copy.zh?.title && dictionaries[0].copy.en?.title, 'both base locales are supplied')

// The slot owner resolves the inject face per session.
injected = dockEntry.options.inject('session-1')
assert.equal(typeof injected.openFile, 'function')
assert.equal(typeof injected.loadChangesSummary, 'function')
assert.equal(typeof injected.loadChangesDiff, 'function', 'comparisons are read through the injected face')
assert.equal(typeof injected.saveFiles, 'function', 'saving goes through the injected face')
assert.equal(typeof injected.checkExists, 'function', 'existence probes go through the injected face')
assert.equal(injected.canOpenFile, true, 'the fake context exposes the sidebar controller')

// ── render one frame ─────────────────────────────────────────────────────────
/**
 * Render the dock once with the supplied hook results.
 *
 * The two per-session stores are real: the harness feeds the live snapshots of
 * the plugin's own summary / diff / saved-set sources, so a click's effect on a
 * later render is asserted end to end rather than simulated.
 * @param options - projection value, summary snapshot, and cwd.
 * @returns the element tree and the queued effects.
 */
function render({ projection, summaries = {}, diffs = {}, saved = new Set(), existence = {}, cwd = 'C:/work', canOpen = true }) {
  hookSlots = []
  hookIndex = 0
  effectQueue = []
  const props = {
    ...injected,
    canOpenFile: canOpen,
    sessionId: 'session-1',
    openFile: injected.openFile,
    loadChangesDiff: injected.loadChangesDiff,
    saveFiles: injected.saveFiles,
    checkExists: injected.checkExists,
    useProjection: (key) => { assert.equal(key, 'fileChanges'); return projection },
    useSessions: (selector) => selector({ byId: { 'session-1': { cwd } } }),
    useChangesSummary: (selector) => selector(summaries),
    useChangesDiff: (selector) => selector(diffs),
    useSavedFiles: (selector) => selector(saved),
    useFileExistence: (selector) => selector(existence),
    t: (key, values) => {
      const template = dictionaries[0].copy.zh[key]
      return values === undefined ? template : String(template).replace(/\{(\w+)\}/g, (w, k) => String(values[k]))
    },
  }
  const tree = dockEntry.component(props)
  return { tree, effects: effectQueue.length, runEffects: () => { for (const effect of effectQueue) effect() } }
}

const byClass = (node, className) => {
  if (node === null || typeof node !== 'object') return undefined
  if (String(node.props?.className ?? '').split(/\s+/).includes(className)) return node
  for (const child of node.children ?? []) {
    const hit = byClass(child, className)
    if (hit !== undefined) return hit
  }
  return undefined
}
const collect = (node, predicate, out = []) => {
  if (node === null || typeof node !== 'object') return out
  if (predicate(node)) out.push(node)
  for (const child of node.children ?? []) collect(child, predicate, out)
  return out
}
/** Every node whose className contains the token (class lists are space-joined). */
const withClass = (node, className) => collect(node, n => String(n.props?.className ?? '').split(/\s+/).includes(className))

/**
 * Render the dock with its list already expanded.
 *
 * Clicking the header flips the shim's `collapsed` slot, and a second render
 * then draws the expanded state — the same path a real click takes.
 * @param options - render inputs, plus the key whose diff panel is open.
 */
function renderOpen(options, diffKey) {
  const first = render(options)
  byClass(first.tree, 'dsh-fc-header').props.onClick()
  hookIndex = 0
  effectQueue = []
  // Slot 0 is `collapsed`, slot 1 is `diffKey`: seed both so the frame draws the
  // state the user reached, without replaying the clicks.
  hookSlots = [hookSlots[0], diffKey]
  const tree = dockEntry.component({
    ...injected,
    canOpenFile: options.canOpen !== false,
    sessionId: 'session-1',
    openFile: injected.openFile,
    loadChangesDiff: injected.loadChangesDiff,
    saveFiles: injected.saveFiles,
    checkExists: injected.checkExists,
    useProjection: () => options.projection,
    useSessions: (selector) => selector({ byId: { 'session-1': { cwd: options.cwd ?? 'C:/work' } } }),
    useChangesSummary: (selector) => selector(options.summaries ?? {}),
    useChangesDiff: (selector) => selector(options.diffs ?? {}),
    useSavedFiles: (selector) => selector(options.saved ?? new Set()),
    useFileExistence: (selector) => selector(options.existence ?? {}),
    t: (key, values) => {
      const template = dictionaries[0].copy.zh[key]
      return values === undefined ? template : String(template).replace(/\{(\w+)\}/g, (w, k) => String(values[k]))
    },
  })
  return { tree, runEffects: () => { for (const effect of effectQueue) effect() } }
}

// Empty session: no strip at all.
assert.equal(render({ projection: { turns: [], files: [] } }).tree, null, 'an untouched session renders nothing')
assert.equal(render({ projection: undefined }).tree, null, 'a session with no projection value renders nothing')

// Turn announcement without a summary yet: the strip still lists the fallback rows.
const projection = {
  turns: [{ turn: 1, seq: 12 }],
  files: [
    { path: 'C:/work/src/app.ts', edits: 2, turn: 1 },
    { path: 'C:/work/README.md', edits: 1, turn: 1 },
  ],
}
let render1 = render({ projection })
// The strip starts fully collapsed: a header row and no file rows at all.
const header = byClass(render1.tree, 'dsh-fc-header')
assert.ok(header, 'the dock draws a header')
assert.equal(header.type, 'button', 'the header is the disclosure control')
assert.equal(header.props['aria-expanded'], false, 'the strip starts collapsed')
assert.equal(header.props['aria-controls'], 'test-id', 'the header points at the list it governs')
assert.equal(collect(render1.tree, node => node.props?.className === 'dsh-fc-row').length, 0, 'a collapsed strip renders no file rows')
assert.equal(byClass(render1.tree, 'dsh-fc-list'), undefined, 'a collapsed strip renders no list at all')
const progress = byClass(render1.tree, 'dsh-fc-progress')
assert.equal(progress.children[0], '2 个文件', 'the collapsed header still counts the files')
assert.equal(render1.effects >= 1, true, 'the summary load effect is scheduled')

// The announced turn is requested exactly once, through the host route.
render1.runEffects()
await Promise.resolve()
assert.deepEqual(pendingFetch, ['api/changes.summary?sessionId=session-1&seq=12'], 'one summary read per announced turn')

// Now the host answers with real git counts: paths outside the cwd are kept,
// absolute paths inside it are relativized, and counts are summed per file.
replies['api/changes.summary?sessionId=session-1&seq=12'] = {
  turn: 1,
  total: 2,
  added: 12,
  deleted: 3,
  files: [
    { path: 'C:/work/src/app.ts', display: 'src/app.ts', added: 10, deleted: 2 },
    { path: 'C:/work/README.md', display: 'README.md', added: 2, deleted: 1 },
  ],
}
const summaries = {}
summaries['api/changes.summary?sessionId=session-1&seq=12'] = replies['api/changes.summary?sessionId=session-1&seq=12']
const render2 = render({ projection, summaries })
const progress2 = byClass(render2.tree, 'dsh-fc-progress')
assert.equal(progress2.children[0], '2 个文件\u2002·\u2002+12\u2002·\u2002-3', 'the collapsed header sums the git counts')

// Expanding shows every row; the same header collapses it again.
const openRender = renderOpen({ projection, summaries })
const rows = withClass(openRender.tree, 'dsh-fc-row')
assert.equal(rows.length, 2, 'expanding shows one row per changed file')
assert.equal(rows[0].props.title, 'src/app.ts', 'the row shows the workspace-relative display path')
assert.ok(rows[0].props['aria-label'].includes('src/app.ts'), 'the row has an accessible open label')
assert.ok(rows[0].props['aria-label'].includes('+10'), 'the accessible name keeps the counts')
const openHeader = byClass(openRender.tree, 'dsh-fc-header')
assert.equal(openHeader.props['aria-expanded'], true, 'the expanded header reports its state')
assert.equal(openHeader.props['aria-label'], '收起全部文件', 'the expanded header offers collapse')

// Clicking a row opens the file in the right sidebar through a session address.
rows[0].props.onClick()
assert.deepEqual(opened, ['dsh-resource://file/session/session-1/C:/work/src/app.ts'])

// ── per-row save and save-all ───────────────────────────────────────────────
const actionButtons = (tree) => withClass(tree, 'dsh-fc-iconbtn')
const buttons = actionButtons(openRender.tree)
assert.equal(buttons.length, 6, 'each row has a diff, a save, and a reject control')
const diffButtons = buttons.filter(b => (b.props['aria-label'] ?? '').startsWith('查看与源文件的差异'))
const saveButtons = buttons.filter(b => (b.props['aria-label'] ?? '').startsWith('标记为已保存'))
const rejectButtons = buttons.filter(b => (b.props['aria-label'] ?? '').startsWith('撤回对'))
assert.equal(diffButtons.length, 2, 'one diff control per row')
assert.equal(saveButtons.length, 2, 'one save control per row')
assert.equal(rejectButtons.length, 2, 'one reject control per row')
assert.equal(diffButtons.every(b => b.props['disabled'] === false), true, 'a summarised row can be compared')

// The row's own save control writes that row's key — not every row's.
saveButtons[0].props.onClick()
const afterOne = renderOpen({ projection, summaries, saved: injected.hooks.savedFiles.getSnapshot() }).tree
assert.equal(withClass(afterOne, 'dsh-fc-row').length, 1, 'the saved row left the list')
assert.equal(withClass(afterOne, 'dsh-fc-row')[0].props.title, 'README.md', 'the other row remains')
// The header now counts the remaining row only.
assert.equal(byClass(afterOne, 'dsh-fc-progress').children[0].split('\u2002')[0], '1 个文件', 'the header follows the visible rows')

// The header's save-all control clears the rest.
byClass(afterOne, 'dsh-fc-saveall').props.onClick()
assert.equal(
  render({ projection, summaries, saved: injected.hooks.savedFiles.getSnapshot() }).tree,
  null,
  'saving every row leaves no strip',
)

// The saved set is per page session and reset when the connection is replaced.
injected.hooks.savedFiles.reset()
const afterReset = renderOpen({ projection, summaries, saved: injected.hooks.savedFiles.getSnapshot() }).tree
assert.equal(withClass(afterReset, 'dsh-fc-row').length, 2, 'a replaced connection lists the work again')

// ── a removed file reads as struck through ──────────────────────────────────
const removalProjection = {
  turns: [],
  files: [
    { path: 'C:/work/gone.cpp', edits: 1, turn: 9, deleted: true },
    { path: 'C:/work/kept.cpp', edits: 2, turn: 9 },
  ],
}
const removalTree = renderOpen({ projection: removalProjection }).tree
const items = withClass(removalTree, 'dsh-fc-item')
assert.equal(items.length, 2, 'both paths are listed')
const struck = items.filter(item => item.props['data-deleted'] === true)
assert.equal(struck.length, 1, 'only the removed path is marked for the strikethrough')
assert.equal(String(struck[0].props.className).includes('dsh-fc-item'), true)
const struckRow = byClass(struck[0], 'dsh-fc-row')
assert.equal(struckRow.props.title, 'gone.cpp', 'the struck row names the removed file')
assert.ok(
  String(struckRow.props['aria-label']).includes('已删除'),
  'the removed row says so in its accessible name',
)
const keptRow = withClass(removalTree, 'dsh-fc-row').find(row => row.props.title === 'kept.cpp')
assert.equal(keptRow.props['aria-label'].includes('已删除'), false, 'an edited path is not called deleted')

// A path the host reports as absent is struck too, which is how a shell `rm`
// reaches the list: no tool result mentions it.
const probed = renderOpen({
  projection: { turns: [], files: [{ path: 'C:/work/rm-by-shell.cpp', edits: 1, turn: 9 }] },
  existence: { 'rm-by-shell.cpp': 'absent' },
}).tree
const probedItems = withClass(probed, 'dsh-fc-item')
assert.equal(probedItems.length, 1, 'the path is still listed')
assert.equal(probedItems[0].props['data-deleted'], true, 'an absent path is struck through')

// A present answer leaves the row alone, and a pending probe changes nothing.
const present = renderOpen({
  projection: { turns: [], files: [{ path: 'C:/work/there.cpp', edits: 1, turn: 9 }] },
  existence: { 'there.cpp': 'present' },
}).tree
assert.equal(withClass(present, 'dsh-fc-item')[0].props['data-deleted'], undefined, 'an existing path is not struck')
const pendingProbe = renderOpen({
  projection: { turns: [], files: [{ path: 'C:/work/checking.cpp', edits: 1, turn: 9 }] },
  existence: { 'checking.cpp': 'checking' },
}).tree
assert.equal(withClass(pendingProbe, 'dsh-fc-item')[0].props['data-deleted'], undefined, 'a pending probe does not strike a row')

// The probe is asked once per path, not once per render.
const probeCalls = []
const realProbe = injected.checkExists
injected.checkExists = (key) => { probeCalls.push(key); return Promise.resolve() }
const probedFrame = renderOpen({ projection: { turns: [], files: [{ path: 'C:/work/probe-me.cpp', edits: 1, turn: 9 }] } })
// The probe runs from an effect, which the harness has to flush.
probedFrame.runEffects()
assert.deepEqual(probeCalls, ['probe-me.cpp'], 'a path with no answer yet is probed')
injected.checkExists = realProbe

// ── reject: the ✕ asks the host to put the file back ────────────────────────
const rejectCalls = []
const realReject = injected.rejectFile
injected.rejectFile = async (path) => {
  rejectCalls.push(path)
  return { ok: true, action: 'restored' }
}
const rejectFrame = renderOpen({ projection, summaries })
const rejectControl = actionButtons(rejectFrame.tree)
  .find(b => (b.props['aria-label'] ?? '').startsWith('撤回对'))
rejectControl.props.onClick()
await Promise.resolve()
await Promise.resolve()
assert.deepEqual(rejectCalls, ['C:/work/src/app.ts'], 'the reject control reverts its own row')

// A refused revert keeps the row and reports the reason in the strip.
injected.rejectFile = async () => ({ ok: false, reason: 'no-backup' })
const refusedFrame = renderOpen({ projection, summaries })
const refusedControl = actionButtons(refusedFrame.tree)
  .find(b => (b.props['aria-label'] ?? '').startsWith('撤回对'))
refusedControl.props.onClick()
await Promise.resolve()
await Promise.resolve()
hookIndex = 0
effectQueue = []
const refusedAfter = dockEntry.component({
  ...injected,
  canOpenFile: true,
  sessionId: 'session-1',
  openFile: injected.openFile,
  loadChangesDiff: injected.loadChangesDiff,
  saveFiles: injected.saveFiles,
  checkExists: injected.checkExists,
  rejectFile: injected.rejectFile,
  useProjection: () => projection,
  useSessions: (selector) => selector({ byId: { 'session-1': { cwd: 'C:/work' } } }),
  useChangesSummary: (selector) => selector(summaries),
  useChangesDiff: (selector) => selector({}),
  useSavedFiles: (selector) => selector(new Set()),
  useFileExistence: (selector) => selector({}),
  t: (key, values) => {
    const template = dictionaries[0].copy.zh[key]
    return values === undefined ? template : String(template).replace(/\{(\w+)\}/g, (w, k) => String(values[k]))
  },
})
const errorLine = byClass(refusedAfter, 'dsh-fc-reject-error')
assert.ok(errorLine, 'a refused revert shows why')
assert.ok(String(errorLine.children[0]).includes('没有该文件的改动前备份'), 'the reason names the missing backup')
injected.rejectFile = realReject

// ── comparison panel ────────────────────────────────────────────────────────
const diffRequest = 'api/changes.diff?sessionId=session-1&seq=12&index=0'
replies[diffRequest] = {
  kind: 'text', path: 'C:/work/src/app.ts', display: 'src/app.ts',
  before: true, after: true, coarse: false,
  hunks: [{ oldStart: 1, oldLines: 2, newStart: 1, newLines: 2, lines: [' keep', '-old', '+new'] }],
}
const diffRender = renderOpen({ projection, summaries }, 'src/app.ts')
assert.ok(byClass(diffRender.tree, 'dsh-fc-diff'), 'the diff panel opens inside the strip')
assert.ok(withClass(diffRender.tree, 'dsh-fc-diff-note').length >= 1, 'the panel says it is reading')
// Opening the panel reads its comparison exactly once, through the host route.
diffRender.runEffects()
await Promise.resolve()
assert.ok(pendingFetch.includes(diffRequest), 'the comparison is read from the host route')

const diffReady = renderOpen(
  { projection, summaries, diffs: { [diffRequest]: replies[diffRequest] } },
  'src/app.ts',
).tree
const drawn = withClass(diffReady, 'dsh-fc-diff-line')
assert.equal(drawn.length, 3, 'every hunk line is drawn')
assert.equal(drawn.filter(l => l.props.className.includes('dsh-fc-diff-added')).length, 1, 'one added line')
assert.equal(drawn.filter(l => l.props.className.includes('dsh-fc-diff-deleted')).length, 1, 'one deleted line')

// Without a right sidebar the rows stay informative but are not actionable.
const noSidebar = renderOpen({ projection, summaries, canOpen: false }).tree
const inertRows = withClass(noSidebar, 'dsh-fc-row')
assert.equal(inertRows.length, 2, 'the rows still list without a sidebar')
assert.equal(inertRows.every(row => row.props.disabled === true), true, 'rows are disabled without a sidebar')

// ── many rows: still one collapsed line ─────────────────────────────────────
const many = {
  turns: [{ turn: 1, seq: 12 }],
  files: Array.from({ length: 6 }, (_, index) => ({ path: `C:/work/f${index}.ts`, edits: 1, turn: 1 })),
}
const folded = render({ projection: many })
assert.equal(withClass(folded.tree, 'dsh-fc-row').length, 0, 'six rows still start fully collapsed')
assert.equal(byClass(folded.tree, 'dsh-fc-header').props['aria-label'], '展开全部 6 个文件', 'the collapsed header offers the whole list')

// Expanded, every row draws and the header collapses it again.
const expandedTree = renderOpen({ projection: many }).tree
assert.equal(withClass(expandedTree, 'dsh-fc-row').length, 6, 'expanding shows all six rows')
assert.equal(byClass(expandedTree, 'dsh-fc-header').props['aria-label'], '收起全部文件', 'the expanded header offers collapse')

// ── binary and oversized rows ───────────────────────────────────────────────
const special = [{
  turn: 1,
  total: 2,
  added: 0,
  deleted: 0,
  files: [
    { path: 'C:/work/logo.png', display: 'logo.png', added: 0, deleted: 0, binary: true },
    { path: 'C:/work/huge.bin', display: 'huge.bin', added: 0, deleted: 0, oversized: true },
  ],
}]
const specialSummaries = { 'api/changes.summary?sessionId=session-1&seq=12': special[0] }
// The collapsed header alone cannot show binary/oversized, so open it.
const specialOpen = renderOpen({
  projection: { turns: [{ turn: 1, seq: 12 }], files: [] },
  summaries: specialSummaries,
}).tree
const specialRows = withClass(specialOpen, 'dsh-fc-row')
assert.equal(specialRows.length, 2)
assert.ok(withClass(specialOpen, 'dsh-fc-muted').length >= 2, 'binary and oversized rows say so')

// ── mixed session: git counts plus tool-only rows ───────────────────────────
const mixedSummaries = { 'api/changes.summary?sessionId=session-1&seq=12': {
  turn: 1, total: 1, added: 5, deleted: 1,
  files: [{ path: 'C:/work/tracked.ts', display: 'tracked.ts', added: 5, deleted: 1 }],
} }
const mixedProjection = { turns: [{ turn: 1, seq: 12 }], files: [{ path: 'C:/work/unTracked.ts', edits: 3, turn: 1 }] }
// The header is always visible, so its honesty is assertable while collapsed.
const mixed = render({ projection: mixedProjection, summaries: mixedSummaries })
const mixedHeader = byClass(mixed.tree, 'dsh-fc-progress').children[0]
assert.ok(mixedHeader.includes('部分有行数'), 'a partly-counted session says so instead of under-reporting')

// ── a failed summary read is retried ────────────────────────────────────────
// The store must forget a failed read, otherwise one 500 downgrades that turn to
// the fallback edit counts for the rest of the connection.
const retryUrl = 'api/changes.summary?sessionId=session-1&seq=99'
const realFetch = globalThis.fetch
let attempts = 0
globalThis.fetch = (url) => {
  attempts += 1
  if (attempts === 1) return Promise.resolve({ ok: false, status: 500, json: async () => ({}) })
  return realFetch(url)
}
await injected.loadChangesSummary(retryUrl)
assert.equal(attempts, 1, 'the first read is attempted')
await injected.loadChangesSummary(retryUrl)
assert.equal(attempts, 2, 'a failed read is retried instead of being cached as final')
globalThis.fetch = realFetch

console.log('file-changes-dock: browser half OK')
