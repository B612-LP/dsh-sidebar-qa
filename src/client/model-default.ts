/**
 * The route an UNCONFIGURED session runs with: the host's own default.
 *
 * It is the last resort of the answer route. A fresh session has no model
 * projection of its own, and a plugin that invents a provider id there fails
 * with a message about a route the user never chose. The host's default is not
 * an invention: it is the selection the host itself would run.
 */
import type { SidebarqaModelSelection, SidebarqaSessionRemote } from '../context-types.ts'

/** The host's default route, or undefined when the host cannot tell. */
export async function hostDefaultModel(
  remote: SidebarqaSessionRemote | undefined,
): Promise<SidebarqaModelSelection | undefined> {
  if (remote === undefined) return undefined
  try {
    const result = await remote.modelCatalog()
    if (!result.ok) return undefined
    const value = result.value.default
    if (typeof value?.provider !== 'string' || value.provider === '') return undefined
    if (typeof value?.model !== 'string' || value.model === '') return undefined
    return value
  } catch {
    return undefined
  }
}
