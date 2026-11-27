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

/** Inline markdown noise dropped ANYWHERE during relaxed matching. */
const MD_INLINE_NOISE_RE = /[`*~#]/

/**
 * Line-start markers dropped before whitespace: list bullets, blockquotes,
 * ordered-list numbers, heading runs. Mid-text hyphens and digits are real
 * prose and survive — only the line-start state lets them be markers.
 */
const MD_LINE_PREFIX_RE = /^(?:[-+>]|\d{1,3}[.)]|#+)(?=\s)/

interface NormalizedDocText {
  text: string
  /** offsets[i] = index of normalized character i in the ORIGINAL text. */
  offsets: number[]
}

/**
 * The transformations a rendered-DOM selection has already undergone, applied
 * to a text so both sides can meet: whitespace runs (newlines included)
 * collapse to one space, emphasis / code / heading markers disappear, and
 * list / quote / ordered-number prefixes vanish at line starts. The offset
 * map keeps every kept character's original index so a relaxed match still
 * yields REAL line numbers.
 */
function normalizeDocText(source: string): NormalizedDocText {
  const chars: string[] = []
  const offsets: number[] = []
  let pendingSpace = false
  let atLineStart = true
  for (let i = 0; i < source.length; i++) {
    const ch = source[i]!
    if (ch === '\n') {
      pendingSpace = true
      atLineStart = true
      continue
    }
    if (/\s/.test(ch)) {
      pendingSpace = true
      continue
    }
    if (atLineStart) {
      // Swallow the WHOLE marker (`12.`, `#+`, `-`); atLineStart stays true
      // so `- > x` chains strip too. Without consuming the full length, a
      // stray `.` from an ordered marker would leak into the projection.
      const prefix = MD_LINE_PREFIX_RE.exec(source.slice(i, i + 8))
      if (prefix !== null) {
        i += prefix[0].length - 1
        continue
      }
      atLineStart = false
    }
    if (MD_INLINE_NOISE_RE.test(ch)) continue
    if (pendingSpace && chars.length > 0) {
      chars.push(' ')
      offsets.push(i)
    }
    pendingSpace = false
    chars.push(ch)
    offsets.push(i)
  }
  return { text: chars.join(''), offsets }
}

/**
 * Relaxed fallback for {@link linesOfSelection}: when the exact substring
 * fails (a preview selection has lost its `**bold**` markers, collapsed
 * `（  ）` spacing, and block boundaries), match on the normalized
 * projection instead — still unique-hit only, still mapped back to real
 * 1-based source lines. This deliberately goes beyond better-sidebar's exact
 * mirror: rendered previews made exact matching miss far too often.
 */
export function linesOfSelectionRelaxed(source: string, selected: string): SelectionLines | null {
  const exact = linesOfSelection(source, selected)
  if (exact !== null) return exact
  if (source.length > 4_000_000) return null
  const hay = normalizeDocText(source)
  const needle = normalizeDocText(selected)
  let begin = 0
  let end = needle.text.length
  while (begin < end && needle.text[begin] === ' ') begin++
  while (end > begin && needle.text[end - 1] === ' ') end--
  const text = needle.text.slice(begin, end)
  if (text === '') return null
  const at = hay.text.indexOf(text)
  if (at === -1) return null
  if (hay.text.indexOf(text, at + 1) !== -1) return null
  return {
    start: lineAt(source, hay.offsets[at]!),
    end: lineAt(source, hay.offsets[at + text.length - 1]!),
  }
}
