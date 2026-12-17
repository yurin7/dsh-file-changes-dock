/**
 * Changed-files dock, browser half.
 *
 * A resident strip above the composer that lists every file the session has
 * modified, in the host's own "task"/"queue" dock language: same surface,
 * radius, header rhythm and collapse behaviour, built from theme tokens only.
 *
 * Two sources feed it, exactly as the host does it:
 *  - `useProjection('fileChanges')` (this bundle's Host half) reports the
 *    `workspace/changes` announcements and the paths touched by file-mutating
 *    tools, so a session that is not inside a git work tree still lists work.
 *  - `/api/changes.summary` (the host's own authenticated route) turns each
 *    announcement into per-file `+/-` line counts.
 *
 * Clicking a row opens the file in the right sidebar through the resource
 * address grammar (`dsh-resource://file/session/<id>/<path>`).
 */

window.__ModuleLoader__.load({
  id: '@local/dsh-file-changes-dock',

  factory(require) {
    const React = require('react')
    const h = React.createElement

    /** Dictionary namespace owned by this bundle. */
    const NS = 'fileChanges'

    /** Lines one comparison panel draws before it says the rest was cut. */
    const DIFF_LINE_CAP = 400

    // ── copy ────────────────────────────────────────────────────────────────

    const COPY = {
      zh: {
        title: '改动文件',
        files: '{n} 个文件',
        added: '+{n}',
        deleted: '-{n}',
        edits: '{n} 次编辑',
        partial: '部分有行数',
        binary: '二进制',
        oversized: '过大',
        deletedFile: '已删除',
        expand: '展开全部 {n} 个文件',
        collapse: '收起全部文件',
        open: '在侧栏打开 {name}',
        openWithCounts: '在侧栏打开 {name}，{counts}',
        saveOne: '标记为已保存：{name}',
        savedOne: '已保存 {name}',
        saveAll: '全部保存',
        savedAll: '已保存全部 {n} 个文件',
        rejectOne: '撤回对 {name} 的改动',
        rejectedOne: '已撤回 {name} 的改动',
        rejectFailed: '撤回失败：{reason}',
        rejectNoBackup: '没有该文件的改动前备份，或文件已被其他操作更新',
        rejectUnavailable: '当前宿主没有提供撤回能力',
        liveLoading: '正在核对当前文件…',
        liveRestored: '已恢复为改动前内容',
        liveUnavailable: '当前文件内容无法核对',
        liveBinary: '二进制文件，无法核对当前差异',
        liveOversized: '文件过大，无法核对当前差异',
        liveStale: '文件在其他操作后已更新，请刷新后再试',
        liveCurrent: '以下为当前磁盘内容与改动前内容的对比，不再是历史轮次快照。',
        diffOne: '查看与源文件的差异：{name}',
        diffTitle: '与源文件的差异',
        diffClose: '关闭差异',
        diffLoading: '正在读取差异…',
        diffMissing: '宿主已不再提供这次改动',
        diffBinary: '二进制文件，没有可显示的差异',
        diffOversized: '文件过大，没有可显示的差异',
        diffEmpty: '内容没有变化',
        diffCreated: '新增文件',
        diffDeleted: '文件已删除',
        diffCoarse: '行差异超时，按整文件替换显示',
        diffTruncated: '差异过长已截断',
      },
      en: {
        title: 'Changed files',
        files: '{n} files',
        added: '+{n}',
        deleted: '-{n}',
        edits: '{n} edits',
        partial: 'line counts partial',
        binary: 'binary',
        oversized: 'too large',
        deletedFile: 'deleted',
        expand: 'Show all {n} files',
        collapse: 'Collapse all files',
        open: 'Open {name} in the sidebar',
        openWithCounts: 'Open {name} in the sidebar, {counts}',
        saveOne: 'Mark as saved: {name}',
        savedOne: 'Saved {name}',
        saveAll: 'Save all',
        savedAll: 'Saved all {n} files',
        rejectOne: 'Revert the change to {name}',
        rejectedOne: 'Reverted {name}',
        rejectFailed: 'Revert failed: {reason}',
        rejectNoBackup: 'no backup of this file from before the change, or another action updated the file',
        rejectUnavailable: 'this host does not offer reverting',
        liveLoading: 'Checking the current file…',
        liveRestored: 'Restored to its pre-change content',
        liveUnavailable: 'The current file cannot be compared',
        liveBinary: 'Binary file; the current change cannot be compared',
        liveOversized: 'File too large; the current change cannot be compared',
        liveStale: 'The file changed in another action. Refresh and try again.',
        liveCurrent: 'This compares the current disk content with the pre-change content, not a historical turn snapshot.',
        diffOne: 'Diff against the original: {name}',
        diffTitle: 'Diff against the original',
        diffClose: 'Close the diff',
        diffLoading: 'Reading the diff…',
        diffMissing: 'The host no longer serves this change',
        diffBinary: 'Binary file, no textual diff',
        diffOversized: 'File too large, no diff',
        diffEmpty: 'No content change',
        diffCreated: 'New file',
        diffDeleted: 'File deleted',
        diffCoarse: 'Line diff timed out; shown as a whole-file replacement',
        diffTruncated: 'Diff truncated',
      },
    }

    /** Fill `{name}` placeholders; unknown keys stay literal. */
    function fill(template, values) {
      return String(template).replace(/\{(\w+)\}/g, (whole, key) => (
        Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : whole
      ))
    }

    // ── styles ──────────────────────────────────────────────────────────────

    const STYLE = `
.dsh-fc-root {
  box-sizing: border-box;
  flex: none;
  overflow: hidden;
  margin: 0 auto;
  width: calc(
    100% -
    var(--dsh-composer-side-clearance) -
    var(--dsh-composer-side-clearance) -
    var(--dsh-composer-dock-inset) -
    var(--dsh-composer-dock-inset) -
    var(--dsh-composer-dock-inset) -
    var(--dsh-composer-dock-inset)
  );
  max-width: calc(
    var(--dsh-composer-card-max-width) -
    var(--dsh-composer-dock-inset) -
    var(--dsh-composer-dock-inset) -
    var(--dsh-composer-dock-inset) -
    var(--dsh-composer-dock-inset)
  );
  border: 0;
  /* The native task panel's own stroke indirection. */
  --dsw-elevation-stroke-color: var(--dsw-alias-border-l1);
  border-radius: var(--dsw-radius-lg);
  background: var(--dsw-specific-menu);
  backdrop-filter: var(--dsw-menu-backdrop-filter);
  box-shadow: var(--dsw-elevation-panel);
  --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2);
  --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2);
}
/* The body owns the whole surface: collapsed there is only the header row. */
.dsh-fc-body { display: flex; flex-direction: column; gap: 8px; padding: 6px 12px; }
.dsh-fc-header {
  display: flex; align-items: center; gap: 10px; width: 100%;
  padding: 0; border: none; background: transparent; text-align: left;
  font: inherit; cursor: pointer; color: inherit;
}
.dsh-fc-header:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px; border-radius: var(--dsw-radius-sm);
}
.dsh-fc-lead { display: grid; flex: none; place-items: center; color: var(--dsw-alias-label-tertiary); }
.dsh-fc-title { flex: none; font-size: 13px; line-height: 24px; font-weight: 500; color: var(--dsw-alias-label-primary); }
.dsh-fc-progress {
  flex: 1 1 auto; min-width: 0; overflow: hidden;
  font-size: 13px; line-height: 20px; color: var(--dsw-alias-label-tertiary);
  text-overflow: ellipsis; white-space: nowrap;
}
.dsh-fc-chevron { display: grid; flex: none; place-items: center; color: var(--dsw-alias-label-tertiary); }
.dsh-fc-list {
  display: flex; flex-direction: column; gap: 8px;
  margin: 0; padding: 0; list-style: none;
  max-height: 180px; overflow-y: auto;
}
.dsh-fc-row {
  display: flex; align-items: center; gap: 10px; box-sizing: border-box;
  width: 100%; min-height: 20px; padding: 0; border: none; border-radius: var(--dsw-radius-md);
  background: transparent; color: var(--dsw-alias-label-secondary);
  font: inherit; font-size: 13px; line-height: 20px; text-align: left; cursor: pointer;
}
.dsh-fc-row:disabled { cursor: default; }
@media (hover: hover) { .dsh-fc-row:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); } }
.dsh-fc-row:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: -2px;
}
.dsh-fc-path {
  flex: 1 1 auto; min-width: 0; overflow: hidden;
  font-family: var(--ds-font-family-code, ui-monospace, monospace); font-size: 12px;
  text-overflow: ellipsis; white-space: nowrap;
}
.dsh-fc-dir { color: var(--dsw-alias-label-tertiary); }
.dsh-fc-counts {
  display: inline-flex; flex: none; gap: 6px; white-space: nowrap;
  font-family: var(--ds-font-family-code, ui-monospace, monospace); font-size: 11px; line-height: 18px;
  color: var(--dsw-alias-label-tertiary);
}
.dsh-fc-added { color: var(--dsw-alias-state-success-primary); }
.dsh-fc-deleted { color: var(--dsw-alias-state-error-primary); }
.dsh-fc-muted { color: var(--dsw-alias-label-tertiary); }

/* The header row and its save-all control share one line. */
.dsh-fc-top { display: flex; align-items: center; gap: 8px; }
.dsh-fc-top .dsh-fc-header { flex: 1 1 auto; width: auto; min-width: 0; }
.dsh-fc-saveall {
  display: inline-flex; flex: none; align-items: center; gap: 4px;
  padding: 2px 8px; border: none; border-radius: var(--dsw-radius-sm);
  background: transparent; color: var(--dsw-alias-label-tertiary);
  font: inherit; font-size: 12px; line-height: 18px; cursor: pointer;
}
@media (hover: hover) { .dsh-fc-saveall:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-secondary); } }
.dsh-fc-saveall:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: -2px;
}
.dsh-fc-saveall svg { flex: none; }

/* One row: the open target fills the line, its two controls sit after it. */
.dsh-fc-item { display: flex; align-items: center; gap: 4px; }
.dsh-fc-item .dsh-fc-row { flex: 1 1 auto; width: auto; min-width: 0; }
/* A removed path reads as struck through, the way a deleted file reads in a diff list. */
.dsh-fc-item[data-deleted='true'] .dsh-fc-path {
  text-decoration: line-through;
  text-decoration-thickness: 1px;
  color: var(--dsw-alias-label-tertiary);
}
.dsh-fc-item[data-deleted='true'] .dsh-fc-dir { text-decoration: line-through; }
.dsh-fc-actions { display: inline-flex; flex: none; align-items: center; gap: 2px; }
.dsh-fc-iconbtn {
  display: grid; flex: none; place-items: center;
  width: 22px; height: 22px; padding: 0; border: none;
  border-radius: var(--dsw-radius-sm); background: transparent;
  color: var(--dsw-alias-label-tertiary); cursor: pointer;
  font: inherit; font-size: 14px; line-height: 1;
}
@media (hover: hover) { .dsh-fc-iconbtn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-secondary); } }
.dsh-fc-iconbtn:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: -2px;
}
.dsh-fc-iconbtn:disabled { cursor: default; opacity: 0.4; }
.dsh-fc-iconbtn[aria-pressed='true'] { color: var(--dsw-alias-state-business-primary); background: var(--dsw-alias-interactive-bg-hover); }
/* Rejecting is destructive, so its hover reads as the danger state. */
@media (hover: hover) { .dsh-fc-reject:hover:not(:disabled) { color: var(--dsw-alias-state-error-primary); } }
.dsh-fc-reject-error {
  margin: 0; padding: 2px 0;
  font-size: 12px; line-height: 18px; color: var(--dsw-alias-state-error-primary);
}

/* The comparison panel sits inside the strip, under the rows it describes. */
.dsh-fc-diff {
  display: flex; flex-direction: column; gap: 6px;
  box-sizing: border-box; margin-top: 2px; padding: 8px;
  border: 0.5px solid var(--dsw-alias-border-l1);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-base);
}
.dsh-fc-diff-head { display: flex; align-items: center; gap: 8px; min-width: 0; }
.dsh-fc-diff-title { flex: none; font-size: 12px; font-weight: 500; color: var(--dsw-alias-label-secondary); }
.dsh-fc-diff-path {
  flex: 1 1 auto; min-width: 0; overflow: hidden;
  font-family: var(--ds-font-family-code, ui-monospace, monospace); font-size: 11px;
  color: var(--dsw-alias-label-tertiary);
  text-overflow: ellipsis; white-space: nowrap;
}
.dsh-fc-diff-note { margin: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }
.dsh-fc-diff-scroll {
  max-height: 240px; overflow: auto;
  font-family: var(--ds-font-family-code, ui-monospace, monospace); font-size: 11.5px; line-height: 17px;
}
.dsh-fc-diff-line { display: flex; gap: 6px; white-space: pre; }
.dsh-fc-diff-mark { flex: none; width: 8px; color: var(--dsw-alias-label-tertiary); user-select: none; }
.dsh-fc-diff-text { min-width: 0; color: var(--dsw-alias-label-secondary); }
.dsh-fc-diff-added { background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 12%, transparent); }
.dsh-fc-diff-added .dsh-fc-diff-text { color: var(--dsw-alias-state-success-primary); }
.dsh-fc-diff-deleted { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 12%, transparent); }
.dsh-fc-diff-deleted .dsh-fc-diff-text { color: var(--dsw-alias-state-error-primary); }
`

    /** Insert the stylesheet once per page, owned by the plugin effect. */
    function installStyles() {
      const tag = document.createElement('style')
      tag.setAttribute('data-plugin', 'dsh-file-changes-dock')
      tag.textContent = STYLE
      document.head.appendChild(tag)
      return () => { tag.remove() }
    }

    // ── host summary reads ──────────────────────────────────────────────────

    /** Route the host already serves for one announced turn's changed files. */
    const SUMMARY_ROUTE = 'api/changes.summary'

    /** Browser-relative summary coordinates; mirrors the host's own client. */
    function summaryUrl(sessionId, seq) {
      const query = new URLSearchParams({ sessionId: String(sessionId), seq: String(seq) })
      return `${SUMMARY_ROUTE}?${query.toString()}`
    }

    const isRecord = value => typeof value === 'object' && value !== null && !Array.isArray(value)

    /** Accept only a summary whose files all carry the counts the rows read. */
    function isSummary(value) {
      if (!isRecord(value) || !Array.isArray(value.files)) return false
      return value.files.every(file => isRecord(file)
        && typeof file.path === 'string'
        && typeof file.display === 'string'
        && Number.isFinite(file.added)
        && Number.isFinite(file.deleted))
    }

    /**
     * Read-once cache of summary responses, exposed as an observable source so
     * the slot can bind it as a `useChangesSummary` hook seat.
     *
     * A settled read is final while the connection stands: a summary the host
     * answered cannot change, and re-asking would only add requests. A FAILED
     * read (transport error, non-ok status) is not final — it forgets its entry
     * so the next render can retry, because one 500 must not permanently
     * downgrade a turn to the fallback edit counts.
     */
    function createSummaryStore() {
      let entries = new Map()
      let snapshot = Object.freeze({})
      const listeners = new Set()
      const generation = { current: 0 }

      const publish = () => {
        snapshot = Object.freeze(Object.fromEntries(entries))
        for (const listener of [...listeners]) listener()
      }

      return {
        getSnapshot: () => snapshot,
        subscribe: (listener) => {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
        /**
         * Fetch one summary. `'loading'` is distinct from a summary so a row can
         * keep its shape while the counts are on the way.
         * @param url - document-relative summary route.
         */
        async load(url) {
          if (entries.has(url)) return
          const mine = generation.current
          entries.set(url, 'loading')
          publish()
          let value
          try {
            const response = await fetch(url, { credentials: 'same-origin' })
            if (!response.ok) {
              // A 404 means the host no longer holds this turn; anything else is
              // transient and retried on the next render.
              value = response.status === 404 ? 'missing' : undefined
            } else {
              const body = await response.json()
              value = isSummary(body) ? body : 'missing'
            }
          } catch {
            value = undefined
          }
          if (mine !== generation.current) return
          if (value === undefined) entries.delete(url)
          else entries.set(url, value)
          publish()
        },
        /** A replaced connection may reach a host that no longer serves these. */
        reset() {
          generation.current += 1
          entries = new Map()
          publish()
        },
        dispose() {
          generation.current += 1
          listeners.clear()
        },
      }
    }

    // ── comparison reads ────────────────────────────────────────────────────

    /** Route the host serves for one listed file's turn comparison. */
    const DIFF_ROUTE = 'api/changes.diff'

    /** Route this bundle's host half serves to put one file back. */
    const REVERT_ROUTE = 'api/file-changes.revert'

    /** Route returning each touched file's current disk state against its baseline. */
    const LIVE_ROUTE = 'api/file-changes.live'

    function liveUrl(sessionId) {
      const query = new URLSearchParams({ sessionId: String(sessionId) })
      return `${LIVE_ROUTE}?${query.toString()}`
    }

    /** Whether a host live answer carries the rows this client can draw. */
    function isLive(value) {
      if (!isRecord(value) || !Array.isArray(value.entries)) return false
      return value.entries.every(entry => isRecord(entry) && typeof entry.path === 'string'
        && (entry.changed === null || typeof entry.changed === 'boolean'))
    }

    /**
     * Observable verdicts from the host's current-disk scan. Unlike the turn
     * summary this answer is allowed to become stale: an event from the host
     * (tool write, dock revert, rewind restore) asks for a fresh read. Only the
     * newest request may publish, and a failed read is forgotten for retry.
     */
    function createLiveStore() {
      let entries = new Map()
      let snapshot = Object.freeze({})
      let generation = 0
      const reads = new Map()
      const listeners = new Set()
      const publish = () => {
        snapshot = Object.freeze(Object.fromEntries(entries))
        for (const listener of [...listeners]) listener()
      }
      return {
        getSnapshot: () => snapshot,
        subscribe: (listener) => {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
        /** A host event replaces a settled snapshot with a fresh read. */
        refresh(url) {
          if (entries.get(url) === undefined || entries.get(url) === 'loading') return
          return this.load(url, true)
        },
        /** Read a snapshot; a superseded read never overwrites a newer one. */
        async load(url, force = false) {
          const mine = generation
          const prior = entries.get(url)
          if (!force && prior !== undefined && prior !== 'loading') return
          const read = (reads.get(url) ?? 0) + 1
          reads.set(url, read)
          if (prior === undefined) {
            entries.set(url, 'loading')
            publish()
          }
          let value
          try {
            const response = await fetch(url, { credentials: 'same-origin' })
            if (response.ok) {
              const body = await response.json()
              value = isLive(body) ? body : undefined
            }
          } catch {
            value = undefined
          }
          // A forced reload can overlap the startup read. Only its newest
          // answer may be published even though both requests succeeded.
          if (mine !== generation || read !== reads.get(url)) return
          if (value === undefined) {
            if (entries.get(url) === 'loading') entries.delete(url)
          } else {
            entries.set(url, value)
          }
          publish()
        },
        reset() {
          generation += 1
          reads.clear()
          entries = new Map()
          publish()
        },
        dispose() {
          generation += 1
          listeners.clear()
        },
      }
    }

    /** Comparison coordinates for one row's newest listing. */
    function diffUrl(sessionId, source) {
      const query = new URLSearchParams({
        sessionId: String(sessionId),
        seq: String(source.seq),
        index: String(source.index),
      })
      return `${DIFF_ROUTE}?${query.toString()}`
    }

    /** A comparison is either text hunks, or a refusal naming why none is served. */
    function isDiff(value) {
      if (!isRecord(value)) return false
      if (value.kind === 'binary' || value.kind === 'oversized') return true
      if (value.kind !== 'text') return false
      return Array.isArray(value.hunks) && value.hunks.every(hunk => isRecord(hunk)
        && Array.isArray(hunk.lines)
        && hunk.lines.every(line => typeof line === 'string' && /^[+ -]/.test(line)))
    }

    /**
     * Cache of comparison responses keyed by their coordinates, exposed as an
     * observable source for a `useChangesDiff` hook seat. Unlike a summary a
     * comparison carries whole file texts, so it is only read when a diff panel
     * is actually opened, and a failed read is forgotten for a retry.
     */
    function createDiffStore() {
      let entries = new Map()
      let snapshot = Object.freeze({})
      const listeners = new Set()
      const generation = { current: 0 }
      const publish = () => {
        snapshot = Object.freeze(Object.fromEntries(entries))
        for (const listener of [...listeners]) listener()
      }
      return {
        getSnapshot: () => snapshot,
        subscribe: (listener) => {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
        /**
         * Read one comparison.
         * @param url - document-relative comparison route.
         */
        async load(url) {
          if (entries.has(url)) return
          const mine = generation.current
          entries.set(url, 'loading')
          publish()
          let value
          try {
            const response = await fetch(url, { credentials: 'same-origin' })
            if (response.status === 404) value = 'missing'
            else if (response.ok) {
              const body = await response.json()
              value = isDiff(body) ? body : 'missing'
            }
          } catch {
            value = undefined
          }
          if (mine !== generation.current) return
          if (value === undefined) entries.delete(url)
          else entries.set(url, value)
          publish()
        },
        reset() {
          generation.current += 1
          entries = new Map()
          publish()
        },
        dispose() {
          generation.current += 1
          listeners.clear()
        },
      }
    }

    /**
     * One existence probe per path, answered by the host's own file `stat`.
     *
     * `apply_patch` deletion is the precise signal, but a file removed by a shell
     * command leaves no trace in any tool result. This store covers that case by
     * asking the host whether the path still exists. It is a snapshot, not a
     * watch: it answers for the moment it ran and is re-asked when the
     * projection changes, so a file deleted and recreated in one turn can read
     * as gone until the next change — acceptable for a list whose purpose is
     * "what did this session touch", and the reason the patch marker is kept as
     * the authoritative signal rather than replaced by this.
     */
    function createExistenceStore() {
      let entries = new Map()
      let snapshot = Object.freeze({})
      const listeners = new Set()
      const generation = { current: 0 }
      const pending = new Set()
      const publish = () => {
        snapshot = Object.freeze(Object.fromEntries(entries))
        for (const listener of [...listeners]) listener()
      }
      return {
        getSnapshot: () => snapshot,
        subscribe: (listener) => {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
        /**
         * Probe one path once.
         * @param key - cache key (session-scoped path spelling).
         * @param probe - performs the host read; resolves true when the file exists.
         */
        async check(key, probe) {
          if (entries.has(key)) return
          const mine = generation.current
          entries.set(key, 'checking')
          publish()
          const task = (async () => {
            let value
            try {
              value = (await probe()) ? 'present' : 'absent'
            } catch {
              // A probe that could not run says nothing about the file.
              value = undefined
            }
            if (mine !== generation.current) return
            if (value === undefined) entries.delete(key)
            else entries.set(key, value)
            publish()
          })()
          pending.add(task)
          try { await task } finally { pending.delete(task) }
        },
        reset() {
          generation.current += 1
          entries = new Map()
          pending.clear()
          publish()
        },
        dispose() {
          generation.current += 1
          listeners.clear()
          pending.clear()
        },
      }
    }

    /**
     * The set of file keys the user has marked saved.
     *
     * Saving is a local acknowledgement, not a filesystem action: the agent
     * already wrote the file, so the only thing left to do with a row is stop
     * showing it. The set lives for the page session and is dropped when the
     * connection is replaced, because a different host may list different work.
     */
    function createSavedSet() {
      let saved = new Set()
      let snapshot = Object.freeze(new Set())
      const listeners = new Set()
      const publish = () => {
        snapshot = new Set(saved)
        for (const listener of [...listeners]) listener()
      }
      return {
        getSnapshot: () => snapshot,
        subscribe: (listener) => {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
        /**
         * Mark one key saved, or every supplied key.
         * @param keys - file keys (workspace-relative spellings).
         */
        add(keys) {
          let changed = false
          for (const key of keys) {
            if (saved.has(key)) continue
            saved.add(key)
            changed = true
          }
          if (changed) publish()
        },
        reset() {
          saved = new Set()
          publish()
        },
        dispose() {
          listeners.clear()
        },
      }
    }

    // ── path helpers ────────────────────────────────────────────────────────

    const toPosix = path => String(path).replace(/\\/g, '/')
    /** Workspace-relative spelling used as the row key and label. */
    function relativeTo(cwd, path) {
      const target = toPosix(path)
      if (typeof cwd !== 'string' || cwd.length === 0) return target
      const root = toPosix(cwd).replace(/\/+$/, '')
      if (root.length === 0) return target
      const prefix = `${root}/`
      if (target.toLowerCase() === root.toLowerCase()) return '.'
      return target.toLowerCase().startsWith(prefix.toLowerCase()) ? target.slice(prefix.length) : target
    }

    /** The `dsh-resource://file/session/<id>/<path>` address the sidebar claims. */
    function fileAddress(sessionId, path) {
      const normalized = toPosix(path).replace(/^(?:\.\/)+/, '')
      const encoded = normalized
        .split('/')
        .map(segment => encodeURIComponent(segment).replace(/%3A/gi, ':'))
        .join('/')
      return `dsh-resource://file/session/${encodeURIComponent(String(sessionId))}/${encoded}`
    }

    /** Split a display path into its directory part and file name. */
    function splitPath(display) {
      const at = display.lastIndexOf('/')
      return at < 0 ? { dir: '', name: display } : { dir: display.slice(0, at + 1), name: display.slice(at + 1) }
    }

    // ── row model ───────────────────────────────────────────────────────────

    /**
     * Merge the two sources into one ordered row list.
     *
     * Summary rows win: they may sum several turns and carry real `+/-` counts.
     * Fallback rows (file-tool edits outside a git work tree, or before the
     * host has answered) fill in behind them with their edit count.
     *
     * Each row keeps the coordinates of the newest summary that listed it
     * (`source`), because the host's comparison route is addressed by
     * `(sessionId, eventSeq, fileIndex)` — not by path.
     * @param projection - this bundle's folded session value.
     * @param summaries - the summary cache snapshot.
     * @param sessionId - viewed session.
     * @param cwd - its working directory, for relativizing absolute paths.
     * @param dismissed - paths the user saved, which stop being listed.
     * @param existence - the existence snapshot, or undefined before any probe.
     * @returns rows in first-seen order.
     */
    function buildRows(projection, summaries, sessionId, cwd, dismissed, existence) {
      const rows = new Map()
      const turns = Array.isArray(projection?.turns) ? projection.turns : []
      for (const turn of turns) {
        const summary = summaries[summaryUrl(sessionId, turn.seq)]
        if (!isRecord(summary) || !Array.isArray(summary.files)) continue
        for (let index = 0; index < summary.files.length; index += 1) {
          const file = summary.files[index]
          const key = relativeTo(cwd, file.path)
          const row = rows.get(key) ?? {
            key,
            path: file.path,
            display: file.display || key,
            added: 0,
            deletedLines: 0,
            binary: false,
            oversized: false,
          }
          row.added += Number(file.added) || 0
          row.deletedLines += Number(file.deleted) || 0
          row.binary = row.binary || file.binary === true
          row.oversized = row.oversized || file.oversized === true
          // Turns are visited in ascending order, so the last write wins and the
          // row compares against its most recent turn.
          row.source = { seq: turn.seq, index }
          rows.set(key, row)
        }
      }
      const files = Array.isArray(projection?.files) ? projection.files : []
      for (const file of files) {
        if (typeof file?.path !== 'string') continue
        const key = relativeTo(cwd, file.path)
        // The projection is the only source of "this path is gone": the host's
        // summary lists a deletion with ordinary `+0/-0` counts, which is
        // indistinguishable from an edit that changes nothing.
        const deleted = file.deleted === true
        const existing = rows.get(key)
        if (existing !== undefined) {
          if (deleted) existing.deleted = true
          continue
        }
        rows.set(key, {
          key,
          path: file.path,
          display: key,
          counted: false,
          edits: Number(file.edits) || 0,
          ...deleted ? { deleted: true } : {},
        })
      }
      if (dismissed !== undefined && dismissed.size > 0) {
        for (const row of [...rows.values()]) {
          if (dismissed.has(row.key)) rows.delete(row.key)
        }
      }
      // A probe that answered `absent` strikes the row even when no tool reported
      // a deletion (a shell `rm`, for instance). `present` and `checking` change
      // nothing: the patch marker stays the authority for a deletion.
      if (existence !== undefined) {
        for (const row of rows.values()) {
          if (existence[row.key] === 'absent') row.deleted = true
        }
      }
      return [...rows.values()]
    }

    /**
     * Header summary: file count plus the summed line counts.
     *
     * A mixed session (some turns answered with git counts, others still only
     * known through file-tool edits) says so explicitly, so a small total beside
     * `n 次编辑` rows does not read as a wrong or missing number.
     * @param rows - the merged rows.
     * @param t - bound translate.
     * @returns the header progress line.
     */
    function headerSummary(rows, t) {
      let added = 0
      let removedLines = 0
      let counted = 0
      for (const row of rows) {
        if (row.counted === false) continue
        counted += 1
        added += row.added
        removedLines += row.deletedLines
      }
      const parts = [fill(t('files'), { n: rows.length })]
      if (counted > 0 && (added > 0 || removedLines > 0)) {
        if (added > 0) parts.push(fill(t('added'), { n: added }))
        if (removedLines > 0) parts.push(fill(t('deleted'), { n: removedLines }))
        if (counted < rows.length) parts.push(t('partial'))
      }
      return parts.join('\u2002·\u2002')
    }

    /**
     * The counts cell text for one row, shared by the visible cell and its
     * accessible name.
     *
     * `row.deleted` marks a removed path, while `row.deletedLines` is git's
     * removed-line count — two different facts that a summary and the
     * projection report separately.
     */
    function countsText(row, t) {
      if (row.deleted === true) return t('deletedFile')
      if (row.unavailable === true) return t('liveUnavailable')
      if (row.counted === false) return fill(t('edits'), { n: row.edits })
      if (row.binary === true) return t('binary')
      if (row.oversized === true) return t('oversized')
      const parts = []
      if (row.added > 0) parts.push(fill(t('added'), { n: row.added }))
      if (row.deletedLines > 0) parts.push(fill(t('deleted'), { n: row.deletedLines }))
      return parts.join(' ')
    }

    /**
     * The counts cell: git additions and deletions keep their own colors, every
     * other state (edit count, binary, oversized, removed path) reads as muted
     * secondary text.
     * @param row - one merged row.
     * @param t - bound translate.
     * @returns the cell's children.
     */
    function countsNodes(row, t) {
      if (row.deleted === true || row.counted === false || row.binary === true || row.oversized === true) {
        return [h('span', { key: 'muted', className: 'dsh-fc-muted' }, countsText(row, t))]
      }
      const nodes = []
      if (row.added > 0) {
        nodes.push(h('span', { key: 'a', className: 'dsh-fc-added' }, fill(t('added'), { n: row.added })))
      }
      if (row.deletedLines > 0) {
        nodes.push(h('span', { key: 'd', className: 'dsh-fc-deleted' }, fill(t('deleted'), { n: row.deletedLines })))
      }
      return nodes
    }

    /**
     * Render one comparison into rows of `{ kind, text }`.
     *
     * Hunks arrive with three context lines and every line still carrying its
     * `+`, `-`, or space prefix; the panel strips the marker into a `kind` so the
     * stylesheet owns the colors.
     * @param diff - a validated comparison.
     * @param limit - maximum lines drawn.
     * @returns the drawn lines and whether the cap clipped them.
     */
    function diffLines(diff, limit) {
      const lines = []
      let clipped = false
      for (const hunk of diff.hunks ?? []) {
        for (const raw of hunk.lines) {
          if (lines.length >= limit) { clipped = true; break }
          const marker = raw[0]
          const kind = marker === '+' ? 'added' : marker === '-' ? 'deleted' : 'context'
          lines.push({ kind, text: raw.slice(1) })
        }
        if (clipped) break
      }
      return { lines, clipped }
    }

    // ── icon ────────────────────────────────────────────────────────────────

    /** A document-with-pencil mark, drawn inline: the host's own icons are not importable. */
    function ChangeIcon() {
      return h('svg', {
        width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none',
        'aria-hidden': true, focusable: false,
      },
      h('path', {
        d: 'M4 1.75h5.1L12.75 5.4v8.85a1 1 0 0 1-1 1h-7.5a1 1 0 0 1-1-1V2.75a1 1 0 0 1 1-1Z',
        stroke: 'currentColor', strokeWidth: 1.2, strokeLinejoin: 'round',
      }),
      h('path', { d: 'M9 1.9V5.5h3.6', stroke: 'currentColor', strokeWidth: 1.2, strokeLinejoin: 'round' }),
      h('path', {
        d: 'M5.4 11.9 9.6 7.7l1.1 1.1-4.2 4.2-1.6.5.5-1.6Z',
        stroke: 'currentColor', strokeWidth: 1.1, strokeLinejoin: 'round',
      }))
    }

    function Chevron({ open }) {
      return h('svg', {
        width: 14, height: 14, viewBox: '0 0 14 14', fill: 'none',
        'aria-hidden': true, focusable: false,
      }, h('path', {
        d: open ? 'M3.5 8.75 7 5.25l3.5 3.5' : 'M3.5 5.25 7 8.75l3.5-3.5',
        stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round', strokeLinejoin: 'round',
      }))
    }

    /** A checkmark: "this row is saved". */
    function CheckIcon() {
      return h('svg', {
        width: 14, height: 14, viewBox: '0 0 14 14', fill: 'none',
        'aria-hidden': true, focusable: false,
      }, h('path', {
        d: 'M2.8 7.4 5.6 10.2 11.2 4.6',
        stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round',
      }))
    }

    /** A split-view mark: "compare against the original". */
    function DiffIcon() {
      return h('svg', {
        width: 14, height: 14, viewBox: '0 0 14 14', fill: 'none',
        'aria-hidden': true, focusable: false,
      },
      h('path', {
        d: 'M7 1.8v10.4M2.4 2.6h9.2a.9.9 0 0 1 .9.9v7a.9.9 0 0 1-.9.9H2.4a.9.9 0 0 1-.9-.9v-7a.9.9 0 0 1 .9-.9Z',
        stroke: 'currentColor', strokeWidth: 1.2, strokeLinejoin: 'round',
      }))
    }

    /** A boxed downward arrow: "save". */
    function SaveIcon() {
      return h('svg', {
        width: 14, height: 14, viewBox: '0 0 14 14', fill: 'none',
        'aria-hidden': true, focusable: false,
      },
      h('path', {
        d: 'M7 2.2v6.1M4.6 6.1 7 8.5l2.4-2.4M2.6 10.4v.9a.9.9 0 0 0 .9.9h7a.9.9 0 0 0 .9-.9v-.9',
        stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round', strokeLinejoin: 'round',
      }))
    }

    /** A cross: "reject this change". */
    function RejectIcon() {
      return h('svg', {
        width: 14, height: 14, viewBox: '0 0 14 14', fill: 'none',
        'aria-hidden': true, focusable: false,
      }, h('path', {
        d: 'M3.8 3.8l6.4 6.4M10.2 3.8l-6.4 6.4',
        stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round',
      }))
    }

    // ── component ───────────────────────────────────────────────────────────

    /**
     * The resident strip. It renders nothing while the session has no change
     * to show, so an untouched conversation keeps the composer at its normal
     * size.
     *
     * It starts fully collapsed: one header line carrying the totals, and no
     * file rows at all. That is the native task panel's own reading — a caption
     * that tells you the state, which you open only when you want the list — and
     * it keeps the strip to a single row above the composer no matter how many
     * files a long session touched.
     */
    function FileChangesDock(props) {
      const {
        useProjection, useSessions, useChangesSummary, useChangesDiff, useSavedFiles, useFileExistence,
        t, sessionId, openFile, canOpenFile, saveFiles, loadChangesDiff, checkExists, rejectFile,
      } = props
      const projection = useProjection('fileChanges')
      const summaries = useChangesSummary(value => value)
      const diffs = useChangesDiff(value => value)
      const saved = useSavedFiles(value => value)
      const existence = useFileExistence(value => value)
      const cwd = useSessions(state => state.byId[sessionId]?.cwd)
      const useLiveChanges = props.useLiveChanges ?? (() => undefined)
      const liveSnapshots = useLiveChanges(value => value)
      const live = liveSnapshots?.[liveUrl(sessionId)]
      const [collapsed, setCollapsed] = React.useState(true)
      const [diffKey, setDiffKey] = React.useState(undefined)
      const [rejectError, setRejectError] = React.useState(undefined)
      const listId = React.useId ? React.useId() : 'dsh-fc-list'

      const turnRows = React.useMemo(
        () => buildRows(projection, summaries, sessionId, cwd, saved, existence),
        [projection, summaries, sessionId, cwd, saved, existence],
      )
      // Keep the row's history coordinates, but let a settled current-disk
      // verdict replace the counts and removability it used to show.
      const rows = React.useMemo(() => {
        if (!isLive(live)) return turnRows
        const current = new Map(live.entries.map(entry => [relativeTo(cwd, entry.path), entry]))
        const merged = []
        for (const row of turnRows) {
          const check = current.get(row.key)
          if (check === undefined) { merged.push(row); continue }
          if (check.changed === false) continue
          const next = { ...row, live: check }
          delete next.deleted
          if (check.kind === 'text' && check.changed === true) {
            next.counted = true
            next.binary = false
            next.oversized = false
            next.added = Number(check.added) || 0
            next.deletedLines = Number(check.deleted) || 0
            // The old baseline never existed and the path is gone now: there
            // is no current difference left. A real deletion of an old file is
            // still shown as deleted with its removed lines.
            if (check.exists === false && check.baselineExists === false) continue
            if (check.exists === false) next.deleted = true
          } else if (check.kind === 'binary') {
            next.counted = false; next.binary = true; next.oversized = false
          } else if (check.kind === 'oversized') {
            next.counted = false; next.binary = false; next.oversized = true
          } else {
            next.counted = false; next.binary = false; next.oversized = false
            next.unavailable = true
          }
          merged.push(next)
        }
        return merged
      }, [turnRows, live, cwd])

      const liveUrlForSession = liveUrl(sessionId)
      // Read the current state on open and whenever the host's invalidation
      // stream says a file moved. A filtered EventSource is per session and is
      // shut down together with this component; it never carries file bytes.
      React.useEffect(() => {
        if (typeof props.loadLive !== 'function') return
        // Keeps the history reads above independent for older hosts (and
        // renderers without a live store). A reader with live data already
        // loaded does not refetch it on each projection change.
        if (props.useLiveChanges === undefined) return
        void props.loadLive(liveUrlForSession, false)
        if (typeof props.subscribeLive !== 'function') return
        return props.subscribeLive(liveUrlForSession)
      }, [liveUrlForSession, props.loadLive, props.subscribeLive, useLiveChanges])
      const liveEntry = isLive(live) ? live.entries.find(entry => relativeTo(cwd, entry.path) === diffKey) : undefined
      const showLiveComparison = liveEntry !== undefined && props.useLiveChanges !== undefined

      // Announcements arrive before the host summary does; read each one once.
      React.useEffect(() => {
        const turns = Array.isArray(projection?.turns) ? projection.turns : []
        for (const turn of turns) {
          const url = summaryUrl(sessionId, turn.seq)
          if (summaries[url] === undefined) void props.loadChangesSummary(url)
        }
      }, [projection, summaries, sessionId, props.loadChangesSummary])

      // A shell deletion leaves no tool trace, so the paths the projection knows
      // are asked about once per change: an absent answer strikes the row.
      React.useEffect(() => {
        if (typeof checkExists !== 'function') return
        const files = Array.isArray(projection?.files) ? projection.files : []
        for (const file of files) {
          if (typeof file?.path !== 'string') continue
          const key = relativeTo(cwd, file.path)
          if (existence[key] === undefined) void checkExists(key, file.path)
        }
      }, [projection, cwd, existence, checkExists])

      // The historical comparison is read only while its panel is open.
      // While a current-disk verdict is available it takes precedence: a
      // historical hunk would otherwise keep showing bytes rewind already
      // restored. Rows without a baseline still use the historical panel.
      const openRow = diffKey === undefined ? undefined : rows.find(row => row.key === diffKey)
      const openUrl = openRow?.source === undefined ? undefined : diffUrl(sessionId, openRow.source)
      React.useEffect(() => {
        if (openUrl === undefined || showLiveComparison) return
        if (diffs[openUrl] === undefined) loadChangesDiff(openUrl)
      }, [openUrl, diffs, loadChangesDiff, showLiveComparison])

      React.useEffect(() => {
        if (rows.length === 0 && !collapsed) setCollapsed(true)
        if (diffKey !== undefined && !rows.some(row => row.key === diffKey)) setDiffKey(undefined)
      }, [rows, collapsed, diffKey])

      if (rows.length === 0) return null

      const openable = typeof openFile === 'function' && canOpenFile !== false
      const expandLabel = fill(t('expand'), { n: rows.length })
      const saveOne = (row) => { saveFiles([row.key]) }
      const saveAll = () => { saveFiles(rows.map(row => row.key)) }
      const canReject = typeof rejectFile === 'function'

      /**
       * Reject one file's change: the host puts its pre-change bytes back, and
       * the row leaves this list because there is nothing left to review.
       *
       * The row is only dropped after the host confirms, so a refusal (no backup,
       * no service) leaves it in place and shows the reason in the strip instead
       * of disappearing as if it had worked.
       */
      const rejectOne = async (row) => {
        if (!canReject) {
          setRejectError(t('rejectUnavailable'))
          return
        }
        setRejectError(undefined)
        let outcome
        try {
          outcome = await (row.live !== undefined ? rejectFile(row.path, row.live.version) : rejectFile(row.path))
        } catch (error) {
          setRejectError(fill(t('rejectFailed'), {
            reason: error instanceof Error ? error.message : String(error),
          }))
          return
        }
        if (outcome?.ok === true) {
          // With a live store the result is the current bytes, not an
          // acknowledgement: force a read so a stale summary cannot leave the
          // row behind. Older hosts have no live face and keep the old flow.
          if (typeof props.loadLive === 'function' && props.useLiveChanges !== undefined) {
            void props.loadLive(liveUrlForSession, true)
          } else saveFiles([row.key])
          return
        }
        const reason = outcome?.reason === 'no-backup' ? t('rejectNoBackup')
          : outcome?.reason === 'stale' ? t('liveStale')
          : String(outcome?.reason ?? '')
        setRejectError(fill(t('rejectFailed'), { reason }))
      }

      const diffPanel = () => {
        if (openRow === undefined || diffKey === undefined) return null
        if (showLiveComparison && liveEntry !== undefined) {
          const current = liveEntry
          let body
          if (!current.comparable && (current.kind === 'binary' || current.kind === 'oversized')) {
            body = h('p', { className: 'dsh-fc-diff-note' }, t(current.kind === 'binary' ? 'liveBinary' : 'liveOversized'))
          } else if (current.changed === null) {
            body = h('p', { className: 'dsh-fc-diff-note' }, t('liveUnavailable'))
          } else {
            const drawn = diffLines(current, DIFF_LINE_CAP)
            const notes = [t('liveCurrent')]
            if (current.exists === false && current.baselineExists === true) notes.push(t('diffDeleted'))
            else if (current.exists === true && current.baselineExists === false) notes.push(t('diffCreated'))
            else if (drawn.lines.length === 0 && current.changed !== true) notes.push(t('liveRestored'))
            if (current.coarse === true) notes.push(t('diffCoarse'))
            if (drawn.clipped) notes.push(t('diffTruncated'))
            body = h(React.Fragment, null,
              h('p', { className: 'dsh-fc-diff-note' }, notes.join(' · ')),
              h('div', { className: 'dsh-fc-diff-scroll' },
                drawn.lines.map((line, index) => h('div', {
                  key: index,
                  className: `dsh-fc-diff-line dsh-fc-diff-${line.kind}`,
                }, h('span', { className: 'dsh-fc-diff-mark' }, line.kind === 'added' ? '+' : line.kind === 'deleted' ? '-' : ' '),
                h('span', { className: 'dsh-fc-diff-text' }, line.text)))))
          }
          return h('div', { className: 'dsh-fc-diff', 'data-file-changes-diff': 'current' },
            h('div', { className: 'dsh-fc-diff-head' },
              h('span', { className: 'dsh-fc-diff-title' }, t('diffTitle')),
              h('span', { className: 'dsh-fc-diff-path', title: openRow.display }, openRow.display),
              h('button', {
                type: 'button', className: 'dsh-fc-iconbtn',
                'aria-label': t('diffClose'), title: t('diffClose'),
                onClick: () => { setDiffKey(undefined) },
              }, h('span', { 'aria-hidden': true }, '×'))),
            body)
        }
        if (openUrl === undefined) return null
        const state = diffs[openUrl]
        let body
        if (state === undefined || state === 'loading') {
          body = h('p', { className: 'dsh-fc-diff-note' }, t('diffLoading'))
        } else if (state === 'missing') {
          body = h('p', { className: 'dsh-fc-diff-note' }, t('diffMissing'))
        } else if (state.kind === 'binary') {
          body = h('p', { className: 'dsh-fc-diff-note' }, t('diffBinary'))
        } else if (state.kind === 'oversized') {
          body = h('p', { className: 'dsh-fc-diff-note' }, t('diffOversized'))
        } else {
          const drawn = diffLines(state, DIFF_LINE_CAP)
          const notes = []
          if (state.before === false) notes.push(t('diffCreated'))
          if (state.after === false) notes.push(t('diffDeleted'))
          if (drawn.lines.length === 0 && notes.length === 0) notes.push(t('diffEmpty'))
          if (state.coarse === true) notes.push(t('diffCoarse'))
          if (drawn.clipped) notes.push(t('diffTruncated'))
          body = h(React.Fragment, null,
            notes.length === 0 ? null : h('p', { className: 'dsh-fc-diff-note' }, notes.join(' · ')),
            h('div', { className: 'dsh-fc-diff-scroll' },
              drawn.lines.map((line, index) => h('div', {
                key: index,
                className: `dsh-fc-diff-line dsh-fc-diff-${line.kind}`,
              }, h('span', { className: 'dsh-fc-diff-mark' }, line.kind === 'added' ? '+' : line.kind === 'deleted' ? '-' : ' '),
              h('span', { className: 'dsh-fc-diff-text' }, line.text)))))
        }
        return h('div', { className: 'dsh-fc-diff', 'data-file-changes-diff': '' },
          h('div', { className: 'dsh-fc-diff-head' },
            h('span', { className: 'dsh-fc-diff-title' }, t('diffTitle')),
            h('span', { className: 'dsh-fc-diff-path', title: openRow.display }, openRow.display),
            h('button', {
              type: 'button',
              className: 'dsh-fc-iconbtn',
              'aria-label': t('diffClose'),
              title: t('diffClose'),
              onClick: () => { setDiffKey(undefined) },
            }, h('span', { 'aria-hidden': true }, '×'))),
          body)
      }

      return h('section', { className: 'dsh-fc-root', 'data-file-changes-dock': '', 'aria-label': t('title') },
        h('div', { className: 'dsh-fc-body' },
          h('div', { className: 'dsh-fc-top' },
            h('button', {
              type: 'button',
              className: 'dsh-fc-header',
              'aria-expanded': !collapsed,
              'aria-controls': listId,
              'aria-label': collapsed ? expandLabel : t('collapse'),
              onClick: () => { setCollapsed(value => !value) },
            },
            h('span', { className: 'dsh-fc-lead', 'aria-hidden': true }, h(ChangeIcon)),
            h('span', { className: 'dsh-fc-title' }, t('title')),
            h('span', { className: 'dsh-fc-progress' }, headerSummary(rows, t)),
            h('span', { className: 'dsh-fc-chevron', 'aria-hidden': true }, h(Chevron, { open: collapsed }))),
            h('button', {
              type: 'button',
              className: 'dsh-fc-saveall',
              title: t('saveAll'),
              'aria-label': fill(t('savedAll'), { n: rows.length }),
              onClick: saveAll,
            }, h('span', { 'aria-hidden': true }, h(SaveIcon)), h('span', null, t('saveAll')))),
          collapsed
            ? null
            : h(React.Fragment, null,
              rejectError === undefined
                ? null
                : h('p', { className: 'dsh-fc-reject-error', role: 'status' }, rejectError),
              h('ul', { className: 'dsh-fc-list', id: listId },
                rows.map(row => {
                  const { dir, name } = splitPath(row.display)
                  const counts = countsText(row, t)
                  // The accessible name restates the counts the visible cell shows;
                  // an aria-label replaces the content, so leaving them out would
                  // hide the only interesting number from assistive tech.
                  const label = counts.length === 0
                    ? fill(t('open'), { name: row.display })
                    : fill(t('openWithCounts'), { name: row.display, counts })
                  return h('li', {
                    key: row.key,
                    className: 'dsh-fc-item',
                    'data-deleted': row.deleted === true ? true : undefined,
                  },
                    h('button', {
                      type: 'button',
                      className: 'dsh-fc-row',
                      title: row.display,
                      'aria-label': label,
                      disabled: !openable,
                      onClick: () => { if (openable) openFile(row.path) },
                    },
                    h('span', { className: 'dsh-fc-path' },
                      dir.length > 0 ? h('span', { className: 'dsh-fc-dir' }, dir) : null,
                      h('span', null, name)),
                    h('span', { className: 'dsh-fc-counts' }, countsNodes(row, t))),
                    h('span', { className: 'dsh-fc-actions' },
                      h('button', {
                        type: 'button',
                        className: 'dsh-fc-iconbtn',
                        title: fill(t('diffOne'), { name: row.display }),
                        'aria-label': fill(t('diffOne'), { name: row.display }),
                        'aria-pressed': diffKey === row.key,
                        disabled: row.source === undefined,
                        onClick: () => { setDiffKey(current => current === row.key ? undefined : row.key) },
                      }, h('span', { 'aria-hidden': true }, h(DiffIcon))),
                      h('button', {
                        type: 'button',
                        className: 'dsh-fc-iconbtn',
                        title: fill(t('saveOne'), { name: row.display }),
                        'aria-label': fill(t('saveOne'), { name: row.display }),
                        onClick: () => { saveOne(row) },
                      }, h('span', { 'aria-hidden': true }, h(CheckIcon))),
                      h('button', {
                        type: 'button',
                        className: 'dsh-fc-iconbtn dsh-fc-reject',
                        title: fill(t('rejectOne'), { name: row.display }),
                        'aria-label': fill(t('rejectOne'), { name: row.display }),
                        // A live verdict without a remaining change has nothing
                        // to revert. Without a live verdict the server decides;
                        // older hosts keep the original enabled control.
                        disabled: !canReject || (showLiveComparison && row.live?.canRevert === false),
                        onClick: () => { void rejectOne(row) },
                      }, h('span', { 'aria-hidden': true }, h(RejectIcon)))))
                })),
              diffPanel())))
    }

    // ── plugin body ─────────────────────────────────────────────────────────

    /**
     * Required client services. The sidebar controller is looked up at click
     * time instead of being injected, so the strip still lists rows in a
     * composition without a right sidebar.
     */
    const inject = ['slots', 'locale']

    /**
     * Register the dictionaries and the dock entry.
     * @param ctx - client root context.
     */
    function apply(ctx) {
      const summaries = createSummaryStore()
      const diffs = createDiffStore()
      const saved = createSavedSet()
      const existence = createExistenceStore()
      const live = createLiveStore()
      /** Shared SSE handles by live snapshot URL, each with its slot subscribers. */
      const liveStreams = new Map()
      const unsubscribeLive = (sessionId) => {
        const url = liveUrl(sessionId)
        if (typeof EventSource !== 'function') return () => {}
        let stream = liveStreams.get(url)
        if (stream === undefined) {
          try {
            const source = new EventSource(`api/file-changes.events?${new URLSearchParams({ sessionId: String(sessionId) })}`)
            stream = { source, listeners: new Set() }
            const onSignal = () => { for (const listener of [...stream.listeners]) listener() }
            stream.onSignal = onSignal
            source.addEventListener('file-changes', onSignal)
            source.addEventListener('open', onSignal)
            liveStreams.set(url, stream)
          } catch {
            return () => {}
          }
        }
        const listener = () => { void live.refresh(url) }
        stream.listeners.add(listener)
        return () => {
          const current = liveStreams.get(url)
          if (current === undefined) return
          current.listeners.delete(listener)
          if (current.listeners.size === 0) {
            current.source.removeEventListener('file-changes', current.onSignal)
            current.source.removeEventListener('open', current.onSignal)
            current.source.close()
            liveStreams.delete(url)
          }
        }
      }
      ctx.effect(() => () => {
        for (const stream of liveStreams.values()) stream.source.close()
        liveStreams.clear()
      }, 'file-changes-dock: live streams')
      ctx.effect(() => installStyles(), 'file-changes-dock: styles')
      // `ctx.effect(setup)` returns a disposer from `setup`; calling dispose at
      // setup time would empty the cache the first render just filled.
      ctx.effect(() => () => { summaries.dispose() }, 'file-changes-dock: summary store')
      ctx.effect(() => () => { diffs.dispose() }, 'file-changes-dock: diff store')
      ctx.effect(() => () => { saved.dispose() }, 'file-changes-dock: saved set')
      ctx.effect(() => () => { existence.dispose() }, 'file-changes-dock: existence store')
      ctx.effect(() => () => { live.dispose() }, 'file-changes-dock: live store')
      ctx.on('connection/reset', () => {
        summaries.reset()
        diffs.reset()
        // Saved rows belong to the host that listed them.
        saved.reset()
        existence.reset()
        live.reset()
      })
      ctx.effect(() => ctx.locale.register(NS, COPY), 'file-changes-dock: dictionaries')

      /** Resolve the right sidebar lazily; absence is a real "cannot open" state. */
      const opener = () => {
        try {
          return ctx.get('sidebarRight')
        } catch {
          return undefined
        }
      }
      // One console warning is enough to diagnose a composition without the
      // file Remote; repeating it per row would flood the console.
      let probeWarned = false
      // A composition without the right sidebar renders the rows as non-
      // interactive text instead of promising an action that cannot happen.
      const canOpenFile = opener() !== undefined

      /**
       * Ask the host whether one path still exists, through the same
       * `workspaceFiles.stat` the file resource system uses. A missing path
       * answers `ok: false`, which is the "gone" outcome this probe wants.
       *
       * The service is resolved per call rather than captured: a composition
       * without it must simply skip the probe, and one that adds it later gets
       * it without a reload.
       * @param path - absolute path as the projection recorded it.
       * @returns whether the file exists now; true when the probe cannot run,
       *   because an unknown answer must never strike a row.
       */
      const statExists = async (sessionId, path) => {
        let files
        try {
          files = ctx.get('remote')?.workspaceFiles
        } catch {
          files = undefined
        }
        if (files === undefined || typeof files.stat !== 'function') {
          if (!probeWarned) {
            probeWarned = true
            console.warn('[file-changes-dock] remote.workspaceFiles is unavailable; deleted files are only detected through apply_patch')
          }
          return true
        }
        try {
          const result = await files.stat(sessionId, path, new AbortController().signal)
          return result?.ok === true
        } catch {
          // An unreachable probe proves nothing; never strike a row over it.
          return true
        }
      }

      ctx.effect(() => ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
        name: 'conversation.input.dock',
        id: 'file-changes',
        // Between the task list (0) and the goal strip (10): session-scoped
        // bookkeeping the human checks while reading, not an action control.
        order: 5,
        locale: NS,
        inject: (sessionId) => ({
          hooks: { changesSummary: summaries, changesDiff: diffs, savedFiles: saved, fileExistence: existence, liveChanges: live },
          loadChangesSummary: url => summaries.load(url),
          loadChangesDiff: url => diffs.load(url),
          loadLive: (url, force = false) => live.load(url, force),
          subscribeLive: (url) => {
            const query = new URLSearchParams(url.slice(url.indexOf('?') + 1))
            return unsubscribeLive(query.get('sessionId'))
          },
          saveFiles: keys => { saved.add(keys) },
          checkExists: (key, path) => existence.check(key, () => statExists(sessionId, path)),
          canOpenFile,
          rejectFile: async (path, expectedVersion) => {
            try {
              const response = await fetch(REVERT_ROUTE, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                credentials: 'same-origin',
                body: JSON.stringify(expectedVersion === undefined ? { sessionId, path } : { sessionId, path, expectedVersion }),
              })
              if (response.status === 404) return { ok: false, reason: 'unavailable' }
              const body = await response.json().catch(() => ({}))
              if (response.ok && body?.ok === true) {
                // The projection still lists the path; forget its diff and probe
                // so the row does not immediately come back as "absent".
                existence.reset()
                return body
              }
              return { ok: false, reason: body?.reason ?? `http-${response.status}` }
            } catch (error) {
              return { ok: false, reason: error instanceof Error ? error.message : String(error) }
            }
          },
          openFile: (path) => {
            const sidebar = opener()
            if (sidebar === undefined) return
            // `openResource` throws synchronously on an address no registered
            // type claims; a rejected return value is also possible.
            try {
              const result = sidebar.openResource(fileAddress(sessionId, path))
              if (result !== undefined && typeof result.catch === 'function') {
                result.catch((error) => { console.warn('[file-changes-dock] openResource rejected:', error) })
              }
            } catch (error) {
              console.warn('[file-changes-dock] openResource failed:', error)
            }
          },
        }),
      }, FileChangesDock)), 'file-changes-dock: dock entry')
    }

    return { inject, apply }
  },
})
