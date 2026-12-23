import type { Context } from '../context-types.ts'
import { captureSideFocus } from './side-focus.ts'

const SIDECHAT_ID = '@deepseek-ai/dsh-client-ui-sidechat'
const LIST_TIMEOUT_MS = 10_000

// The optional 0.3 sidebar and composer faces we use beyond the QA panel's own
// contracts. Both the stock sidebar and better-sidebar use this same tab type.
type SideTabs = Context['sidebarRightTabs'] & {
  get(kind: string): { id: string } | undefined
}
type SideBar = Pick<Context['sidebarRight'], 'isExpanded'> & {
  mounted: { getSnapshot(): string | undefined }
  openResourceIn(id: string, address: string, options: { kind: 'sidechat'; destination: 'sidebar' }): void
  active(): { kind: string; contentId: string } | undefined
}
type Binding = { ctx: Context }
type SideSessions = Context['sessions'] & {
  retain(id: string, options: { source: 'sidechat'; facets: { conversation: true }; connection: false }): {
    binding: Binding
    release(): void
  }
}
type SideInput = Context['conversation']['input'] & {
  requestDraftInitialization(binding: Binding, options: { prompt: string; whenDraftExists: 'keep' }):
    'applied' | 'preserved' | 'blocked'
}

/** The create RPC and the client's session-list event can arrive in either order. */
async function waitForSide(list: Context['sessions']['list'], id: string): Promise<void> {
  if (list.getSnapshot().byId[id] !== undefined) return
  let unsubscribe: (() => void) | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await new Promise<void>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Timed out waiting for the side conversation')), LIST_TIMEOUT_MS)
      const check = () => { if (list.getSnapshot().byId[id] !== undefined) resolve() }
      unsubscribe = list.subscribe(check)
      check()
    })
  } finally {
    clearTimeout(timer)
    unsubscribe?.()
  }
}

/** Seed only an empty composer (including attachments). A retry with the same text is harmless. */
function seedDraft(ctx: Context, binding: Binding, draft: string): void {
  const input = ctx.get('conversation')?.input as SideInput | undefined
  if (typeof input?.requestDraftInitialization !== 'function') throw new Error('Side composer unavailable')
  const result = input.requestDraftInitialization(binding, { prompt: draft, whenDraftExists: 'keep' })
  if (result === 'blocked') throw new Error('Side composer is busy; draft not transferred')
  if (input.for(binding.ctx).state.getSnapshot().draft !== draft) {
    throw new Error(result === 'preserved'
      ? 'The side conversation already has a draft; it was not overwritten'
      : 'Could not transfer the complete draft to the side conversation')
  }
}

/** The host already pinned the model on creation. Opening or resuming never selects a model or sends a prompt. */
export async function openNative(ctx: Context, input: {
  parentSessionId: string
  sessionId: string
  draft?: string
  fresh: boolean
  focus?: ReturnType<typeof captureSideFocus>
}): Promise<void> {
  const { parentSessionId, sessionId, draft, focus = captureSideFocus() } = input
  if (!parentSessionId || !sessionId || parentSessionId === sessionId) throw new Error('Invalid side conversation')
  const sessions = ctx.sessions as SideSessions
  await waitForSide(sessions.list, sessionId)
  const side = sessions.list.getSnapshot().byId[sessionId]
  if (side?.origin !== 'side' || side.parentId !== parentSessionId) throw new Error('Side conversation does not belong to this session')
  const archived = ctx.workspaces.list.getSnapshot().archivedSessionIds
  if (archived.includes(sessionId) || archived.includes(parentSessionId)) throw new Error('Cannot open an archived conversation')

  const tabs = ctx.get('sidebarRightTabs') as SideTabs | undefined
  const bar = ctx.get('sidebarRight') as SideBar | undefined
  if (tabs?.get?.('sidechat')?.id !== SIDECHAT_ID || typeof bar?.openResourceIn !== 'function') {
    throw new Error('The official side conversation tab is unavailable')
  }
  if (bar.mounted.getSnapshot() !== parentSessionId) throw new Error('The original conversation is no longer on screen')

  // Keep the child scope alive until the official resource takes its own hold.
  const ref = draft ? sessions.retain(sessionId, { source: 'sidechat', facets: { conversation: true }, connection: false }) : undefined
  try {
    if (ref && draft) seedDraft(ctx, ref.binding, draft)
    const address = `dsh-resource://sidechat/session/${encodeURIComponent(sessionId)}`
    bar.openResourceIn(parentSessionId, address, { kind: 'sidechat', destination: 'sidebar' })
    // An unadopted parent store makes openResourceIn silently do nothing.
    const isActive = () => {
      const active = bar.active()
      return bar.mounted.getSnapshot() === parentSessionId && bar.isExpanded()
        && active?.kind === 'sidechat' && active.contentId === address
    }
    if (!isActive()) throw new Error('Could not reveal the side conversation in the sidebar')
    focus?.reveal(ctx, sessionId, isActive)
  } finally {
    ref?.release()
  }
}
