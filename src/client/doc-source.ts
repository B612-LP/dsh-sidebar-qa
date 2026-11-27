/**
 * Document-selection support: map a DOM selection inside better-sidebar's
 * editor back to its file tab, and reverse-map selected text to source line
 * numbers. Pure helpers are dependency-free for unit testing; the two DOM
 * readers are thin.
 *
 * The mapping relies on ONE host fact: the right sidebar stamps every tab
 * body with `data-sidebar-right-tab={tab.id}` (ui-sidebar-right's TabSlot),
 * and better-sidebar's `nativePathTabs()` rows carry that same id next to the
 * bound path. A selection inside the editor therefore resolves exactly — no
 * heuristics about visible panes or focused editors.
 */
import type { SidebarqaBetterSidebarPathTab, SidebarqaDocSource } from '../context-types.ts'

/** The host's per-tab-body DOM marker (ui-sidebar-right TabSlot). */
const TAB_MARKER = 'data-sidebar-right-tab'

/** One resolved document tab: where a selection's quote came from. */
export interface DocTabInfo {
  /** The seat session the tab is drawn in (the ask's parent session). */
  sessionId: string
  path: string
  cwd: string | undefined
}

/** Read the tab marker value owning a DOM node, or null outside tab bodies. */
export function docTabIdOf(node: Node): string | null {
  const element = node.nodeType === Node.TEXT_NODE ? node.parentElement : (node as Element | null)
  if (element === null || typeof element.closest !== 'function') return null
  const host = element.closest<HTMLElement>(`[${TAB_MARKER}]`)
  return host?.getAttribute(TAB_MARKER) ?? null
}

/**
 * Resolve a tab marker id to its path tab. Tab ids restart per session, so a
 * row whose seat equals the CURRENT session wins; the first remaining match
 * is the fallback (a foreign session's tab is still a valid target — the ask
 * parents to that session).
 */
export function matchDocTab(
  tabId: string,
  tabs: readonly SidebarqaBetterSidebarPathTab[],
  currentSessionId: string,
): DocTabInfo | null {
  let fallback: DocTabInfo | null = null
  for (const tab of tabs) {
    if (tab.id !== tabId) continue
    const info: DocTabInfo = { sessionId: tab.sessionId, path: tab.path, cwd: tab.cwd }
    if (tab.sessionId === currentSessionId) return info
    fallback ??= info
  }
  return fallback
}

/** Strip a `file://` prefix when a path carries one (defensive). */
function plainPath(path: string): string {
  return path.startsWith('file://') ? path.slice('file://'.length) : path
}

/**
 * The path as the model should see it: workspace-relative when the tab's cwd
 * is known and the path sits inside it, absolute otherwise.
 */
export function docHeaderPath(doc: SidebarqaDocSource): string {
  const path = plainPath(doc.path)
  const { cwd } = doc
  if (cwd === undefined || cwd === '') return path
  const prefix = cwd.endsWith('/') ? cwd : `${cwd}/`
  return path.startsWith(prefix) ? path.slice(prefix.length) : path
}

/**
 * The popover / quoted_context label: `name.ts L12-15`, or just the name when
 * the lines could not be mapped.
 */
export function docQuoteLabel(doc: SidebarqaDocSource): string {
  const name = plainPath(doc.path).split('/').at(-1) ?? doc.path
  const { startLine, endLine } = doc
  if (startLine === undefined) return name
  if (endLine === undefined || endLine === startLine) return `${name} L${startLine}`
  return `${name} L${startLine}-${endLine}`
}

/**
 * The composer-insert header for a document quote: better-sidebar's `headerOf`
 * shape (`rel`, `rel:N`, `rel:N-M`) so an insert built by either plugin reads
 * the same way in the draft. Differs from {@link docQuoteLabel}, whose `L` form
 * is the ask surface's identity label.
 */
export function docInsertHeader(doc: SidebarqaDocSource): string {
  const rel = docHeaderPath(doc)
  const { startLine, endLine } = doc
  if (startLine === undefined) return rel
  if (endLine === undefined || endLine === startLine) return `${rel}:${startLine}`
  return `${rel}:${startLine}-${endLine}`
}

/**
 * The composer payload for a document quote: the source header line, then the
 * raw selection. quote-draft's blockquote pass wraps both lines, so the draft
 * keeps the file reference AND the text as one quote.
 */
export function docInsertText(doc: SidebarqaDocSource, text: string): string {
  return `${docInsertHeader(doc)}\n${text}`
}

/** 1-based source line of a character offset. */
function lineAt(source: string, at: number): number {
  let line = 1
  for (let i = 0; i < at && i < source.length; i++) {
    if (source[i] === '\n') line++
  }
  return line
}

export interface SelectionLines {
  start: number
  end: number
}

/**
 * Reverse-map a selection back to source line numbers. The DOM selection is
 * plain text (block boundaries come out as `\n`), so this is best-effort: a
 * single trailing newline is stripped first, and only an EXACTLY-ONE
 * occurrence yields lines — an ambiguous or missing match returns null (the
 * label then carries the path without line numbers). Mirrors better-sidebar's
 * own preview mapping so the two plugins agree.
 */
export function linesOfSelection(source: string, selected: string): SelectionLines | null {
  const text = selected.endsWith('\n') ? selected.slice(0, -1) : selected
  if (text === '') return null
  const at = source.indexOf(text)
  if (at === -1) return null
  if (source.indexOf(text, at + 1) !== -1) return null
  return {
    start: lineAt(source, at),
    end: lineAt(source, at + Math.max(text.length - 1, 0)),
  }
}
