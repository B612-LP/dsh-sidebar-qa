/**
 * Selection capture layer: listen for pointer/keyboard selections inside the
 * conversation, validate them (single message node, not streaming, bounded),
 * and expose the latest valid selection through a small external-store
 * controller the floating popover renders from. Pure DOM — no React here.
 *
 * A selection that does NOT live in a chat message may live in a DOCUMENT
 * (a file better-sidebar's editor draws inside a `[data-sidebar-right-tab]`
 * body). Those are captured too when a doc resolver is provided: the quote
 * carries the file path, and line numbers are filled in asynchronously by
 * reverse-mapping the selected text against the file's source (see
 * `doc-source.ts`).
 */
import type { SidebarqaDocSource } from '../context-types.ts'
import { docTabIdOf, linesOfSelectionRelaxed, matchDocTab, type DocTabInfo } from './doc-source.ts'

/** Maximum selected-text length admitted (task-book bound). */
export const MAX_SELECTION_CHARS = 2000

/** One validated selection, ready for the popover. */
export interface SelectionSnapshot {
  text: string
  kind: string
  anchorKey: string | undefined
  rect: { left: number; top: number; width: number; bottom: number }
  sessionId: string
  /** Present when the selection came from a document tab (kind `'doc'`). */
  doc?: SidebarqaDocSource
}

/** Host-side collaborators the document flow needs (all optional). */
export interface SelectionDocTools {
  /** Map a `[data-sidebar-right-tab]` id to its path tab, or null. */
  resolveDoc(tabId: string, currentSessionId: string): DocTabInfo | null
  /** Read a file's source text, or null on any failure. */
  readDocText(sessionId: string, cwd: string | undefined, path: string): Promise<string | null>
}

/** The popover-ready controller state. */
export interface SelectionState {
  selection: SelectionSnapshot | null
}

/** Resolve the chat-anchor element owning a DOM node (text nodes → parent). */
function chatAnchorOf(node: Node): HTMLElement | null {
  const element = node.nodeType === Node.TEXT_NODE ? node.parentElement : (node as Element | null)
  if (element === null || typeof element.closest !== 'function') return null
  return element.closest<HTMLElement>('[data-chat-anchor-key]')
}

/** Whether the owning message is still streaming (unfinished). */
function isStreaming(anchor: HTMLElement): boolean {
  return anchor.hasAttribute('data-streaming') || anchor.querySelector('[data-streaming]') !== null
}

/** Derive the quoted_context role from the chat-flow kind. */
export function roleOfKind(kind: string): 'user' | 'assistant' {
  return kind.toLowerCase().includes('user') ? 'user' : 'assistant'
}

/** Capture and validate the current window selection, or null when invalid. */
export function captureSelection(
  currentSessionId: string,
  docTools?: SelectionDocTools,
): SelectionSnapshot | null {
  const sel = window.getSelection()
  if (sel === null || sel.isCollapsed || sel.rangeCount === 0) return null
  const text = sel.toString()
  if (text.trim() === '' || text.length > MAX_SELECTION_CHARS) return null
  const range = sel.getRangeAt(0)
  const startAnchor = chatAnchorOf(range.startContainer)
  const endAnchor = chatAnchorOf(range.endContainer)
  if (startAnchor !== null && startAnchor === endAnchor) {
    if (isStreaming(startAnchor)) return null
    const kind = startAnchor.dataset.chatFlowKind ?? ''
    const anchorKey = startAnchor.dataset.chatAnchorKey
    const rect = range.getBoundingClientRect()
    return {
      text,
      kind,
      anchorKey,
      rect: { left: rect.left, top: rect.top, width: rect.width, bottom: rect.bottom },
      sessionId: currentSessionId,
    }
  }
  // Not a chat message selection — a document tab, when both ends share one
  // tab body and a resolver can name the file. Everything else stays invalid.
  if (docTools === undefined) return null
  const startTab = docTabIdOf(range.startContainer)
  if (startTab === null || startTab !== docTabIdOf(range.endContainer)) return null
  const info = docTools.resolveDoc(startTab, currentSessionId)
  if (info === null) return null
  const rect = range.getBoundingClientRect()
  const doc: SidebarqaDocSource = {
    path: info.path,
    ...(info.cwd !== undefined && info.cwd !== '' ? { cwd: info.cwd } : {}),
  }
  return {
    text,
    kind: 'doc',
    anchorKey: startTab,
    rect: { left: rect.left, top: rect.top, width: rect.width, bottom: rect.bottom },
    sessionId: info.sessionId,
    doc,
  }
}

export interface SelectionController {
  getSnapshot(): SelectionState
  subscribe(fn: () => void): () => void
  clear(): void
  dispose(): void
}

/** Debounce for selectionchange (ms). */
const DEBOUNCE_MS = 200

/** Create one selection controller (call once per plugin activation). */
export function createSelectionController(
  getSessionId: () => string,
  docTools?: SelectionDocTools,
): SelectionController {
  let selection: SelectionSnapshot | null = null
  const listeners = new Set<() => void>()
  let debounceTimer: number | undefined
  // Monotonic token guarding the async line enrich: only the LATEST capture's
  // enrich may write, and only while the captured snapshot is still current.
  let enrichSeq = 0

  // useSyncExternalStore requires a STABLE snapshot reference between
  // notifications — a fresh object each call would loop React (#185).
  let state: SelectionState = { selection: null }

  const notify = (): void => {
    state = { selection }
    for (const fn of [...listeners]) fn()
  }

  const recompute = (): void => {
    const next = captureSelection(getSessionId(), docTools)
    const changed = (selection === null) !== (next === null)
      || (selection !== null && next !== null && (
        selection.text !== next.text
        || selection.anchorKey !== next.anchorKey
        || selection.sessionId !== next.sessionId
        || selection.kind !== next.kind
        || selection.rect.top !== next.rect.top || selection.rect.left !== next.rect.left
        || selection.rect.width !== next.rect.width || selection.rect.bottom !== next.rect.bottom
      ))
    if (!changed) return
    selection = next
    notify()
    scheduleDocLineEnrich()
  }

  /**
   * Fill in the doc quote's line numbers in the background: read the file's
   * source and reverse-map the selected text (unique match only). The popover
   * is already up without lines; this only upgrades it. Discarded silently
   * when the selection moved on (stale snapshot) or the read fails.
   */
  const scheduleDocLineEnrich = (): void => {
    const snapshot = selection
    if (snapshot === null || snapshot.doc === undefined) return
    if (snapshot.doc.startLine !== undefined) return
    if (docTools === undefined) return
    const seq = ++enrichSeq
    const { doc } = snapshot
    docTools.readDocText(snapshot.sessionId, doc.cwd, doc.path)
      .catch(() => null)
      .then((source) => {
        if (seq !== enrichSeq || selection !== snapshot || source === null) return
        const lines = linesOfSelectionRelaxed(source, snapshot.text)
        if (lines === null) return
        selection = {
          ...snapshot,
          doc: { ...doc, startLine: lines.start, endLine: lines.end },
        }
        notify()
      })
  }

  const onSelectionChange = (): void => {
    if (debounceTimer !== undefined) window.clearTimeout(debounceTimer)
    debounceTimer = window.setTimeout(recompute, DEBOUNCE_MS)
  }

  // A scroll (including native smooth scroll to selection) changes the viewport
  // rectangle without firing selectionchange. Never resurrect a dismissed bar.
  const reposition = (): void => {
    if (!selection) return
    const range = window.getSelection()
    if (!range?.rangeCount || range.isCollapsed) return
    const rect = range.getRangeAt(0).getBoundingClientRect()
    if (rect.top === selection.rect.top && rect.left === selection.rect.left) return
    selection = { ...selection, rect: { left: rect.left, top: rect.top, bottom: rect.bottom, width: rect.width } }
    notify()
  }
  document.addEventListener('scroll', reposition, true)
  document.addEventListener('selectionchange', onSelectionChange)
  document.addEventListener('mouseup', recompute)
  document.addEventListener('keyup', onSelectionChange)

  return {
    getSnapshot: () => state,
    subscribe(fn: () => void): () => void {
      listeners.add(fn)
      return () => { listeners.delete(fn) }
    },
    clear(): void {
      selection = null
      notify()
    },
    dispose(): void {
      document.removeEventListener('scroll', reposition, true)
      document.removeEventListener('selectionchange', onSelectionChange)
      document.removeEventListener('mouseup', recompute)
      document.removeEventListener('keyup', onSelectionChange)
      if (debounceTimer !== undefined) window.clearTimeout(debounceTimer)
    },
  }
}
