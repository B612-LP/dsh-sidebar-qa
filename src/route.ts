/**
 * Route resolution: WHICH provider/model actually answers a direct answer.
 *
 * A provider id is only a NAME. The host registers an ADAPTER per route, and
 * a route whose bundle row is disabled (or whose bundle is not installed) never
 * gets one: every call on it fails with `no adapter registered for provider
 * "<id>"`. A plugin that hardcodes such an id — or that a user configured once
 * and then disabled in the host — fails EVERY time it is used, with an error
 * that mentions the route rather than the cause.
 *
 * The host's own registry is the only authority: `llm.listProviders()` lists
 * exactly the routes with a registered adapter. A route that is not in it
 * cannot answer, no matter what the config says.
 *
 * So the answer route resolves BEFORE it streams: the requested route first,
 * and — when that route is dead — the client's suggested alternative (the main
 * conversation's model) when THAT one is alive. The applied alternative travels
 * back to the panel in the stream's `start` frame, so the user is told which
 * model actually answered instead of reading a bare failure.
 */
import type { SidebarqaLlmService } from './context-types.ts'
import { catalogModelId } from './model-compat.ts'

/** One provider/model route, with the optional thinking effort. */
export interface SidebarqaRoute {
  provider: string
  model: string
  reasoningEffort?: string
}

/**
 * Resolve a configured model id against the provider's catalog at use time
 * (only the known DeepSeek aliases need it; anything else passes through).
 * Never throws — an unreachable catalog falls back to the configured id.
 */
export async function resolveModelId(llm: SidebarqaLlmService, provider: string, model: string): Promise<string> {
  if (model !== 'deepseek-v4-flash' && model !== 'deepseek-flash') return model
  try {
    return catalogModelId(model, await llm.listModels(provider))
  } catch {
    return model
  }
}

/**
 * Is this provider route REGISTERED in the host's llm runtime?
 *
 * `listProviders()` returns the routes that have an adapter — the same
 * registry `llm.stream` dispatches on. A route that is missing from it fails
 * every call. An unreadable registry returns `undefined` ("unknown"): the
 * fallback is a courtesy, never a reason to break a request that may be fine.
 */
export function isRouteRegistered(llm: SidebarqaLlmService, provider: string): boolean | undefined {
  if (provider === '') return false
  try {
    return llm.listProviders().some(entry => entry.id === provider)
  } catch {
    return undefined
  }
}

/** The route that answers, plus why it is not the requested one. */
export interface ResolvedRoute {
  /** The route to stream with. */
  route: SidebarqaRoute
  /** Set when the requested route could NOT be used and an alternative answered. */
  fallback?: {
    provider: string
    model: string
    reasoningEffort?: string
    reason: string
  }
}

/**
 * Resolve the route of one direct answer.
 *
 * The requested route wins whenever it is registered. When it is not, the
 * candidate the client suggested (the main conversation's model) takes over —
 * but only if it is registered itself. When neither is usable the requested
 * route is returned unchanged, so the request still fails with the host's own
 * message: a fallback is a courtesy, not a silent substitution.
 * @param llm - the host's llm runtime.
 * @param requested - the route the client asked for.
 * @param candidate - the alternative route the client suggested (optional).
 * @returns the route to use and, when it differs, the reason.
 */
export async function resolveAnswerRoute(
  llm: SidebarqaLlmService,
  requested: SidebarqaRoute,
  candidate?: SidebarqaRoute,
): Promise<ResolvedRoute> {
  const requestedModel = await resolveModelId(llm, requested.provider, requested.model)
  // Only a DEFINITELY dead route is replaced; an unreadable registry leaves the
  // request alone.
  if (isRouteRegistered(llm, requested.provider) !== false) {
    return { route: { ...requested, model: requestedModel } }
  }
  if (candidate !== undefined && candidate.provider !== '' && candidate.model !== ''
    && candidate.provider !== requested.provider && isRouteRegistered(llm, candidate.provider) === true) {
    const model = await resolveModelId(llm, candidate.provider, candidate.model)
    return {
      route: { provider: candidate.provider, model, ...(candidate.reasoningEffort === undefined ? {} : { reasoningEffort: candidate.reasoningEffort }) },
      fallback: {
        provider: candidate.provider,
        model,
        ...(candidate.reasoningEffort === undefined ? {} : { reasoningEffort: candidate.reasoningEffort }),
        reason: `provider "${requested.provider}" is not registered on this host`,
      },
    }
  }
  return { route: { ...requested, model: requestedModel } }
}
