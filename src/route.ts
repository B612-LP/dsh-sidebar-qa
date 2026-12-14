/** Direct answers use one selected route. Only same-provider model aliases are resolved. */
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

/** Report adapter registration, or undefined when the registry is unreadable. */
export function isRouteRegistered(llm: SidebarqaLlmService, provider: string): boolean | undefined {
  if (provider === '') return false
  try {
    return llm.listProviders().some(entry => entry.id === provider)
  } catch {
    return undefined
  }
}

export interface ResolvedRoute {
  route: SidebarqaRoute
  /** @deprecated Direct answers no longer substitute routes. */
  fallback?: SidebarqaRoute & { reason: string }
}

/**
 * An unavailable adapter must fail on the requested route. In particular, a
 * legacy caller's candidate must never cause a call to the parent model.
 */
export async function resolveAnswerRoute(
  llm: SidebarqaLlmService,
  requested: SidebarqaRoute,
  _legacyCandidate?: SidebarqaRoute,
): Promise<ResolvedRoute> {
  const { provider, reasoningEffort } = requested
  const model = await resolveModelId(llm, provider, requested.model)
  return { route: { provider, model, ...(reasoningEffort === undefined ? {} : { reasoningEffort }) } }
}
