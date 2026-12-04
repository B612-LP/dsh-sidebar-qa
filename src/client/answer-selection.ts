import type { SidebarqaModelSelection } from '../context-types.ts'
import type { SidebarqaConfigView } from './api.ts'

/**
 * Resolve the route for this ask. An explicit panel draft always wins.
 *
 * `parent` means "follow the main conversation": the parent's complete
 * selection, its effort included. An explicit "follow the main conversation"
 * that finds no parent model is an ERROR — the user asked for a route and
 * there is none.
 *
 * An EMPTY configured route means "nothing is pinned": the main conversation's
 * model is used when it has one, and undefined otherwise (the caller then
 * falls back to the host's default). A provider id hardcoded in a default dies
 * the moment the host disables that route, and every ask then fails with a
 * message about a route nobody asked for.
 */
export function answerSelection(
  config: SidebarqaConfigView,
  parent: SidebarqaModelSelection | undefined,
  override: SidebarqaModelSelection | undefined,
): SidebarqaModelSelection | undefined {
  if (override !== undefined) return override
  if (config.answerModelSource === 'parent') {
    if (!parent?.provider || !parent.model) throw new Error('parent session model unavailable; cannot inherit answer model')
    return { ...parent }
  }
  if (config.answerProvider === '' || config.answerModel === '') {
    return parent?.provider && parent.model ? { ...parent } : undefined
  }
  return { provider: config.answerProvider, model: config.answerModel, reasoningEffort: config.answerReasoningEffort }
}
