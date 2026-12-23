/** Shared by all reply actions, the direct panel and history in one activation. */
import type { Context } from '../context-types.ts'
import { sidebarqaApi, type SideBranch, type SideRequest } from './api.ts'
import type { SidebarqaDirectThread } from './store.ts'
import { currentModelOf, mintRequestId } from './session-wire.ts'
import { openNative } from './open-native.ts'
import { captureSideFocus } from './side-focus.ts'
import { promptLocale, t } from './locales.ts'
import { topicFromQuote } from './injection.ts'

/** Keep the initial source block and the most recent exchanges. The Host
 * applies the semantic boundaries and final token budget, never the UI. */
export function directHistory(thread: SidebarqaDirectThread): SideRequest['direct'] {
  const clean = thread.messages.filter(m => m.failure === undefined && m.text.trim() !== '')
  if (clean.length === 0) return undefined
  const turns = [clean[0]!, ...clean.slice(1).slice(-10)]
  return turns.map(({ role, text }, i) => {
    const max = i === 0 ? 48000 : 7800
    if (text.length <= max) return { role, text }
    return { role, text: `${text.slice(0, max / 2)}\n…\n${text.slice(-max / 2)}` }
  })
}

interface Listing {
  branches: SideBranch[]
  archivedDirectIds?: string[]
}
const empty: Listing = { branches: [] }

export interface Launch {
  parentSessionId: string
  messageId?: string
  another?: boolean
  thread?: SidebarqaDirectThread
  quote?: string
  draft?: string
  /** Stable until the panel has handed off this draft, including retries. */
  branchId?: string
}

export function createBranches(ctx: Context) {
  const state = new Map<string, Listing>()
  const listeners = new Set<() => void>()
  const loads = new Map<string, Promise<Listing>>()
  const opening = new Map<string, Promise<void>>()
  const snapshot = (id: string) => state.get(id) ?? empty
  const publish = (id: string, value: Listing) => {
    state.set(id, value)
    for (const notify of listeners) notify()
  }
  const refresh = (id: string): Promise<Listing> => {
    const existing = loads.get(id)
    if (existing) return existing
    const start = snapshot(id)
    const load = sidebarqaApi.sideList(id).then(value => {
      // A newly created branch takes precedence over an older in-flight list.
      if (snapshot(id) === start) publish(id, value)
      return snapshot(id)
    }).finally(() => { loads.delete(id) })
    loads.set(id, load)
    return load
  }
  async function launch(input: Launch, focus: ReturnType<typeof captureSideFocus>): Promise<void> {
    const { parentSessionId, messageId, thread, draft, quote } = input
    if (thread && thread.parentSessionId !== parentSessionId) throw new Error('Mismatched follow-up parent')
    const listed = await refresh(parentSessionId)
    if (thread && listed.archivedDirectIds?.includes(thread.id)) throw new Error(t('histArchived'))
    const key = thread?.id ?? input.branchId
    const previous = input.another ? undefined : listed.branches.findLast(b =>
      key !== undefined ? b.branchId === key : messageId !== undefined && b.messageId === messageId)
    if (previous) {
      await openNative(ctx, { parentSessionId, sessionId: previous.sessionId, fresh: false, draft, focus })
      return
    }
    const label = topicFromQuote(thread?.title.replace(/^❓\s*/, '') || quote || '', t('askSideTitle'))
    const branchId = key ?? mintRequestId()
    const result = await sidebarqaApi.side({
      parentSessionId, branchId, messageId, locale: promptLocale(), label,
      modelSelection: currentModelOf(ctx, parentSessionId),
      direct: thread ? directHistory(thread) : undefined,
      quote: quote?.slice(0, 4000),
    })
    const current = snapshot(parentSessionId)
    publish(parentSessionId, { ...current, branches: [
      ...current.branches.filter(b => b.branchId !== branchId),
      { branchId, messageId, sessionId: result.sessionId, createdAt: Date.now(), label },
    ] })
    await openNative(ctx, { parentSessionId, sessionId: result.sessionId, fresh: result.created, draft, focus })
  }
  return {
    snapshot, refresh,
    ensure(id: string) { if (id && !state.has(id)) void refresh(id).catch(() => {}) },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    open(input: Launch) {
      const key = JSON.stringify([input.parentSessionId, input.thread?.id ?? input.messageId ?? input.branchId])
      const active = opening.get(key)
      if (active) return active
      const focus = captureSideFocus()
      const task = launch(input, focus).catch(error => {
        focus?.cancel()
        throw error
      }).finally(() => { opening.delete(key) })
      opening.set(key, task)
      return task
    },
  }
}
export type Branches = ReturnType<typeof createBranches>
