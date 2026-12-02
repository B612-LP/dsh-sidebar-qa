import type { SidebarqaModelSelection } from '../context-types.ts'
import type { SidebarqaConfigView } from './api.ts'

/** Resolve the route for this ask. An explicit panel draft always wins. */
export function answerSelection(
  config: SidebarqaConfigView,
  parent: SidebarqaModelSelection | undefined,
  override: SidebarqaModelSelection | undefined,
): SidebarqaModelSelection {
  if (override !== undefined) return override
  if (config.answerModelSource === 'parent') {
    if (!parent?.provider || !parent.model) throw new Error('parent session model unavailable; cannot inherit answer model')
    return { ...parent }
  }
  return { provider: config.answerProvider, model: config.answerModel, reasoningEffort: config.answerReasoningEffort }
}
