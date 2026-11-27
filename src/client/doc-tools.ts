/**
 * The document flow's host collaborators, assembled once per activation from
 * OPTIONAL services: better-sidebar (tab registry + host-routed fs API).
 *
 * Everything here degrades silently to "no document capture" — the module's
 * contract with `selection.ts` is a null return, never a throw. The service is
 * probed with `ctx.get` on EVERY call (not cached): better-sidebar may compose
 * into the context after this plugin's apply, and a cached undefined would
 * never recover. `ctx.get` is a cheap registry read; capture runs on
 * debounced selection changes, not per frame.
 */
import type { Context, SidebarqaBetterSidebarService } from '../context-types.ts'
import { matchDocTab, type DocTabInfo } from './doc-source.ts'
import type { SelectionDocTools } from './selection.ts'

/** Read the better-sidebar service, or null when the plugin is absent. */
function betterSidebarOf(ctx: Context): SidebarqaBetterSidebarService | null {
  const service = (ctx as { get(name: string): unknown }).get('betterSidebar') as
    | SidebarqaBetterSidebarService
    | undefined
  if (service === undefined || service === null) return null
  return service
}

/** One fs.read envelope value (only the text variant matters here). */
interface FsReadValue {
  kind: string
  content?: string
}

/**
 * Build the document tools. `resolveDoc` maps a `[data-sidebar-right-tab]`
 * marker to its path tab; `readDocText` reads source text through
 * better-sidebar's host-routed API so the line-number enrich works identically
 * on the desktop app (same origin) and behind a reverse proxy (prefix kept by
 * `hostRouteUrl`).
 */
export function createDocTools(ctx: Context): SelectionDocTools {
  const resolveDoc = (tabId: string, currentSessionId: string): DocTabInfo | null => {
    const service = betterSidebarOf(ctx)
    if (service === null || typeof service.nativePathTabs !== 'function') return null
    let tabs: readonly unknown[]
    try {
      tabs = service.nativePathTabs()
    } catch {
      return null
    }
    if (!Array.isArray(tabs)) return null
    return matchDocTab(tabId, tabs as Parameters<typeof matchDocTab>[1], currentSessionId)
  }

  const readDocText = async (
    sessionId: string,
    cwd: string | undefined,
    path: string,
  ): Promise<string | null> => {
    const service = betterSidebarOf(ctx)
    if (service === null || typeof service.hostRouteUrl !== 'function') return null
    let url: string
    try {
      url = service.hostRouteUrl('sidebar/api/fs.read')
    } catch {
      return null
    }
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(cwd === undefined ? { sessionId, path } : { sessionId, cwd, path }),
    })
    if (!response.ok) return null
    const envelope = (await response.json()) as { ok: boolean; value?: FsReadValue }
    if (!envelope.ok || envelope.value === undefined) return null
    if (envelope.value.kind !== 'text' || typeof envelope.value.content !== 'string') return null
    return envelope.value.content
  }

  return { resolveDoc, readDocText }
}
