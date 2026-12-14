/**
 * Client store for dsh-sidebar-qa: the parent→children mapping between
 * follow-up (side) sessions and the session they were asked from (localStorage
 * persisted) plus the transient per-session pending quote. One instance per
 * plugin activation (created in apply(), never a module-level singleton).
 *
 * The mapping is the plugin's self-maintained lineage, generalized to support
 * NESTED follow-ups: a side session can itself be the parent of another side
 * session (select text inside a 追问 and ask again). A session is a "side
 * session" when it appears as a child; its root (main) session is reached by
 * walking the parent chain to the top.
 */
import { DIRECT_THREAD_ID_PREFIX, isDirectThreadId } from './direct-thread-id.ts'
import { removeSubtree, subtreeIds } from './history-scope.ts'
import type { SidebarqaDocSource, SidebarqaModelSelection } from '../context-types.ts'
import type { PromptLocale } from '../prompt-locale.ts'

export { DIRECT_THREAD_ID_PREFIX, isDirectThreadId } from './direct-thread-id.ts'

const STORAGE_KEY = 'dsh-sidebar-qa:map'
const TITLED_STORAGE_KEY = 'dsh-sidebar-qa:titled'
const COLLAPSED_STORAGE_KEY = 'dsh-sidebar-qa:collapsed'
const DIRECT_THREADS_STORAGE_KEY = 'dsh-sidebar-qa:direct'

/** One stored turn of a direct thread. */
export interface DirectThreadMessage {
  role: 'user' | 'assistant'
  text: string
  /** Assistant reasoning, stored separately from the answer and never replayed as text. */
  reasoning?: string
  /** Why an assistant turn did not complete (kept so the transcript can show it). */
  failure?: string
}

/** Only the last failed turn is retryable; its question/context are already in messages. */
export interface DirectRetry extends SidebarqaModelSelection {
  locale: PromptLocale
  strategy: 'trim' | 'compressed'
  degraded: boolean
}

interface DirectWriteOptions {
  /** Save the exact route on failure; any other append clears it. */
  retry?: DirectRetry
  /** Replace the failed tail only if this is still the same failed turn. */
  replaceFailure?: DirectRetry
}

/**
 * A 直答 thread: the whole multi-turn sidebar Q&A asked from one parent
 * session through the direct channel. Local-only by design — the model sees
 * the successful turns' role and text on every turn; reasoning stays local.
 */
export interface SidebarqaDirectThread {
  id: string
  parentSessionId: string
  title: string
  messages: DirectThreadMessage[]
  retry?: DirectRetry
  createdAt: number
  updatedAt: number
}

/** A captured selection awaiting a question. */
export interface PendingQuote {
  text: string
  messageId?: string
  role?: string
  turn?: string
  selectionStart?: number
  selectionEnd?: number
  /**
   * A DOCUMENT selection (from better-sidebar's editor): quote source is a
   * file, not a chat message. Absent on the chat flow.
   */
  doc?: SidebarqaDocSource
}

/** The immutable store snapshot consumed through useSyncExternalStore. */
export interface SidebarqaStoreSnapshot {
  /** parent session id → child (follow-up) session ids (creation order). */
  parentToChildren: Record<string, string[]>
  /** child session id → parent session id (reverse index). */
  childToParent: Record<string, string>
  /** per-session transient pending quote. */
  pendingBySession: Record<string, PendingQuote>
  /** direct thread id → thread (persisted; ids also appear in the lineage map). */
  directThreads: Record<string, SidebarqaDirectThread>
}

export interface SidebarqaStore {
  getSnapshot(): SidebarqaStoreSnapshot
  subscribe(fn: () => void): () => void
  setPendingQuote(sessionId: string, quote: PendingQuote | null): void
  addChild(parentSessionId: string, childSessionId: string): void
  childrenOf(parentSessionId: string): readonly string[]
  parentOf(childSessionId: string): string | undefined
  /** Whether a session is a follow-up session (has a parent in the mapping). */
  isSideSession(sessionId: string): boolean
  /** The root (main) session of a session, walking the parent chain up. */
  rootOf(sessionId: string): string
  /** Whether a side session's post-answer retitle has been attempted. */
  isTitled(sessionId: string): boolean
  /** Mark a side session's post-answer retitle as attempted (fires once). */
  markTitled(sessionId: string): void
  /** Whether a tree node's follow-up subtree is collapsed in 追问记录 (persisted). */
  isCollapsed(sessionId: string): boolean
  /** Flip a tree node's collapse state in 追问记录 (persisted). */
  toggleCollapsed(sessionId: string): void
  /**
   * Remove one session's whole subtree from the mapping (追问记录 "移除" entry
   * for archived / deleted sessions): the id is unlinked from its parent, its
   * descendants lose their rows (they must not resurface as roots), and any
   * derived state (titled / collapsed) for the subtree is cleared.
   */
  removeSession(sessionId: string): void

  // ── Direct (直答) threads ─────────────────────────────────────────────────
  /** The direct thread with this id, or undefined. */
  directThreadOf(threadId: string): SidebarqaDirectThread | undefined
  /** Whether a direct thread with this id exists (the history helpers' lookup). */
  hasDirectThread(threadId: string): boolean
  /**
   * Create an empty direct thread under a parent session and link it into the
   * lineage map (so the panel's switcher and 追问记录 see it like any child).
   * Returns the created thread.
   */
  createDirectThread(parentSessionId: string, title: string): SidebarqaDirectThread
  /** Append turns or commit a retry (immutable update; unknown id or stale retry is a no-op). */
  appendDirectMessages(threadId: string, messages: readonly DirectThreadMessage[], options?: DirectWriteOptions): void
  /** Replace a direct thread's title (unknown id is a no-op). */
  retitleDirectThread(threadId: string, title: string): void
}

/** Never infer a missing or malformed retry route from the current settings. */
function directRetryOf(raw: DirectRetry | undefined, messages: readonly DirectThreadMessage[]): DirectRetry | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const question = messages.at(-2)
  const answer = messages.at(-1)
  if (question?.role !== 'user' || !question.text.trim() || answer?.role !== 'assistant' || !answer.failure) return undefined
  const { provider, model, reasoningEffort, locale, strategy, degraded } = raw
  if (typeof provider !== 'string' || !provider.trim() || typeof model !== 'string' || !model.trim()) return undefined
  if (reasoningEffort !== undefined && (typeof reasoningEffort !== 'string' || !reasoningEffort.trim())) return undefined
  if (locale !== 'zh' && locale !== 'en') return undefined
  if ((strategy !== 'trim' && strategy !== 'compressed') || typeof degraded !== 'boolean') return undefined
  return { provider, model, reasoningEffort, locale, strategy, degraded }
}

/** Parse the persisted direct threads, tolerating any corruption. */
function loadDirectThreads(): Record<string, SidebarqaDirectThread> {
  try {
    const raw = globalThis.localStorage?.getItem(DIRECT_THREADS_STORAGE_KEY)
    if (raw === null || raw === undefined || raw === '') return {}
    const parsed: unknown = JSON.parse(raw)
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, SidebarqaDirectThread> = {}
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      const thread = value as Partial<SidebarqaDirectThread> | null
      if (thread === null || typeof thread !== 'object') continue
      if (typeof thread.id !== 'string' || typeof thread.parentSessionId !== 'string') continue
      const messages: DirectThreadMessage[] = []
      if (Array.isArray(thread.messages)) {
        for (const message of thread.messages as unknown[]) {
          const turn = message as Partial<DirectThreadMessage> | null
          if (turn === null || typeof turn !== 'object') continue
          if (turn.role !== 'user' && turn.role !== 'assistant') continue
          if (typeof turn.text !== 'string') continue
          messages.push({
            role: turn.role,
            text: turn.text,
            ...(turn.role === 'assistant' && typeof turn.reasoning === 'string' && turn.reasoning !== '' ? { reasoning: turn.reasoning } : {}),
            ...(typeof turn.failure === 'string' && turn.failure !== '' ? { failure: turn.failure } : {}),
          })
        }
      }
      out[thread.id] = {
        id: thread.id,
        parentSessionId: thread.parentSessionId,
        title: typeof thread.title === 'string' ? thread.title : '',
        messages,
        // A filtered transcript may no longer end in the original failed pair.
        retry: messages.length === thread.messages?.length ? directRetryOf(thread.retry, messages) : undefined,
        createdAt: typeof thread.createdAt === 'number' ? thread.createdAt : 0,
        updatedAt: typeof thread.updatedAt === 'number' ? thread.updatedAt : 0,
      }
    }
    return out
  } catch {
    return {}
  }
}

/** Persist the direct threads (best-effort; localStorage may be unavailable or full). */
function saveDirectThreads(threads: Record<string, SidebarqaDirectThread>): void {
  try {
    globalThis.localStorage?.setItem(DIRECT_THREADS_STORAGE_KEY, JSON.stringify(threads))
  } catch {
    // ignore — the in-memory threads remain authoritative for the session.
  }
}

/** Parse the persisted map, tolerating any corruption. */
function loadMap(): Record<string, string[]> {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY)
    if (raw === null || raw === undefined || raw === '') return {}
    const parsed: unknown = JSON.parse(raw)
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, string[]> = {}
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (Array.isArray(value)) {
        out[key] = value.filter((item): item is string => typeof item === 'string')
      }
    }
    return out
  } catch {
    return {}
  }
}

/** Persist the map (best-effort; localStorage may be unavailable). */
function saveMap(map: Record<string, string[]>): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(map))
  } catch {
    // ignore — the in-memory map remains authoritative for the session.
  }
}

/** Compute the reverse index from the forward map. */
function reverseIndex(map: Record<string, string[]>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [parentId, childIds] of Object.entries(map)) {
    for (const childId of childIds) out[childId] = parentId
  }
  return out
}

/** Parse the persisted titled-session set, tolerating any corruption. */
function loadTitled(): Set<string> {
  try {
    const raw = globalThis.localStorage?.getItem(TITLED_STORAGE_KEY)
    if (raw === null || raw === undefined || raw === '') return new Set()
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return new Set()
    return new Set(parsed.filter((item): item is string => typeof item === 'string'))
  } catch {
    return new Set()
  }
}

/** Persist the titled-session set (best-effort; localStorage may be unavailable). */
function saveTitled(sessions: Set<string>): void {
  try {
    globalThis.localStorage?.setItem(TITLED_STORAGE_KEY, JSON.stringify([...sessions]))
  } catch {
    // ignore — the in-memory set remains authoritative for the session.
  }
}

/** Parse the persisted collapsed-session set (追问记录 fold state), tolerating corruption. */
function loadCollapsed(): Set<string> {
  try {
    const raw = globalThis.localStorage?.getItem(COLLAPSED_STORAGE_KEY)
    if (raw === null || raw === undefined || raw === '') return new Set()
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return new Set()
    return new Set(parsed.filter((item): item is string => typeof item === 'string'))
  } catch {
    return new Set()
  }
}

/** Persist the collapsed-session set (best-effort; localStorage may be unavailable). */
function saveCollapsed(sessions: Set<string>): void {
  try {
    globalThis.localStorage?.setItem(COLLAPSED_STORAGE_KEY, JSON.stringify([...sessions]))
  } catch {
    // ignore — the in-memory set remains authoritative for the session.
  }
}

/** Create one store instance (call once per plugin activation). */
export function createSidebarqaStore(): SidebarqaStore {
  let parentToChildren = loadMap()
  let titledSessions = loadTitled()
  let collapsedSessions = loadCollapsed()
  let directThreads = loadDirectThreads()
  let pendingBySession: Record<string, PendingQuote> = {}
  const listeners = new Set<() => void>()
  // The snapshot is cached so getSnapshot() returns a STABLE reference until a
  // mutation invalidates it (useSyncExternalStore's no-tearing contract — a
  // fresh object per read would loop React infinitely).
  let cachedSnapshot: SidebarqaStoreSnapshot | null = null

  const notify = (): void => {
    cachedSnapshot = null
    for (const fn of [...listeners]) fn()
  }

  const subscribe = (fn: () => void): (() => void) => {
    listeners.add(fn)
    return () => { listeners.delete(fn) }
  }

  const getSnapshot = (): SidebarqaStoreSnapshot => {
    if (cachedSnapshot === null) {
      cachedSnapshot = {
        parentToChildren,
        childToParent: reverseIndex(parentToChildren),
        pendingBySession,
        directThreads,
      }
    }
    return cachedSnapshot
  }

  return {
    getSnapshot,
    subscribe,
    setPendingQuote(sessionId: string, quote: PendingQuote | null): void {
      const next = { ...pendingBySession }
      if (quote === null) delete next[sessionId]
      else next[sessionId] = quote
      pendingBySession = next
      notify()
    },
    addChild(parentSessionId: string, childSessionId: string): void {
      if (parentSessionId === '' || childSessionId === '') return
      if (parentSessionId === childSessionId) return
      const existing = parentToChildren[parentSessionId] ?? []
      if (existing.includes(childSessionId)) return
      const next = { ...parentToChildren, [parentSessionId]: [...existing, childSessionId] }
      parentToChildren = next
      saveMap(next)
      notify()
    },
    childrenOf(parentSessionId: string): readonly string[] {
      return parentToChildren[parentSessionId] ?? []
    },
    parentOf(childSessionId: string): string | undefined {
      return reverseIndex(parentToChildren)[childSessionId]
    },
    isSideSession(sessionId: string): boolean {
      return reverseIndex(parentToChildren)[sessionId] !== undefined
    },
    rootOf(sessionId: string): string {
      let current = sessionId
      const reverse = reverseIndex(parentToChildren)
      const seen = new Set<string>()
      while (reverse[current] !== undefined && !seen.has(current)) {
        seen.add(current)
        current = reverse[current] as string
      }
      return current
    },
    isTitled(sessionId: string): boolean {
      return titledSessions.has(sessionId)
    },
    markTitled(sessionId: string): void {
      if (titledSessions.has(sessionId)) return
      const next = new Set(titledSessions)
      next.add(sessionId)
      titledSessions = next
      saveTitled(titledSessions)
    },
    isCollapsed(sessionId: string): boolean {
      return collapsedSessions.has(sessionId)
    },
    toggleCollapsed(sessionId: string): void {
      const next = new Set(collapsedSessions)
      if (next.has(sessionId)) next.delete(sessionId)
      else next.add(sessionId)
      collapsedSessions = next
      saveCollapsed(collapsedSessions)
      notify()
    },
    removeSession(sessionId: string): void {
      if (sessionId === '') return
      const known = parentToChildren[sessionId] !== undefined
        || Object.values(parentToChildren).some(children => children.includes(sessionId))
      if (!known) return
      const subtree = subtreeIds(parentToChildren, sessionId)
      const next = removeSubtree(parentToChildren, sessionId)
      parentToChildren = next
      saveMap(next)
      if (subtree.some(id => titledSessions.has(id))) {
        const nextTitled = new Set(titledSessions)
        for (const id of subtree) nextTitled.delete(id)
        titledSessions = nextTitled
        saveTitled(nextTitled)
      }
      if (subtree.some(id => collapsedSessions.has(id))) {
        const nextCollapsed = new Set(collapsedSessions)
        for (const id of subtree) nextCollapsed.delete(id)
        collapsedSessions = nextCollapsed
        saveCollapsed(nextCollapsed)
      }
      if (subtree.some(id => directThreads[id] !== undefined)) {
        const nextThreads = { ...directThreads }
        for (const id of subtree) delete nextThreads[id]
        directThreads = nextThreads
        saveDirectThreads(nextThreads)
      }
      notify()
    },

    directThreadOf(threadId: string): SidebarqaDirectThread | undefined {
      return directThreads[threadId]
    },
    hasDirectThread(threadId: string): boolean {
      return directThreads[threadId] !== undefined
    },
    createDirectThread(parentSessionId: string, title: string): SidebarqaDirectThread {
      const now = Date.now()
      const thread: SidebarqaDirectThread = {
        id: `${DIRECT_THREAD_ID_PREFIX}${now.toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
        parentSessionId,
        title,
        messages: [],
        createdAt: now,
        updatedAt: now,
      }
      directThreads = { ...directThreads, [thread.id]: thread }
      saveDirectThreads(directThreads)
      // Link into the lineage (same invariants as a session child).
      const existing = parentToChildren[parentSessionId] ?? []
      if (parentSessionId !== '' && !existing.includes(thread.id)) {
        parentToChildren = { ...parentToChildren, [parentSessionId]: [...existing, thread.id] }
        saveMap(parentToChildren)
      }
      notify()
      return thread
    },
    appendDirectMessages(threadId: string, messages: readonly DirectThreadMessage[], options?: DirectWriteOptions): void {
      const thread = directThreads[threadId]
      if (thread === undefined || messages.length === 0) return
      const replacing = options?.replaceFailure
      // A late stream must not overwrite a newer question or another retry's answer.
      if (replacing && (thread.retry !== replacing || messages.length !== 1 || messages[0]?.role !== 'assistant')) return
      const previous = replacing ? thread.messages.slice(0, -1) : thread.messages
      const turns = [...previous, ...messages.map(message => ({ ...message }))]
      const next: SidebarqaDirectThread = {
        ...thread,
        messages: turns,
        retry: directRetryOf(options?.retry, turns),
        updatedAt: Date.now(),
      }
      directThreads = { ...directThreads, [threadId]: next }
      saveDirectThreads(directThreads)
      notify()
    },
    retitleDirectThread(threadId: string, title: string): void {
      const thread = directThreads[threadId]
      if (thread === undefined || thread.title === title) return
      directThreads = { ...directThreads, [threadId]: { ...thread, title } }
      saveDirectThreads(directThreads)
      notify()
    },
  }
}
