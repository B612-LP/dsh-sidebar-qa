/**
 * The route an UNCONFIGURED session runs with: the host's own default.
 *
 * It is the last resort of the answer route. A fresh session has no model
 * projection of its own, and a plugin that invents a provider id there fails
 * with a message about a route the user never chose. The host's default is not
 * an invention: it is the selection the host itself would run.
 */
import type { Context, SidebarqaModelCatalog, SidebarqaModelSelection, SidebarqaRemoteResult } from '../context-types.ts'

/** Probe the optional Cordis namespace on each retry. Keep this async so a
 * missing method or synchronous transport error reaches the menu's catch. */
export async function loadModelCatalog(ctx: Context): Promise<SidebarqaRemoteResult<SidebarqaModelCatalog>> {
  const models = ctx.get('remote.models')
  if (typeof models?.catalog === 'function') return models.catalog()
  const session = ctx.remote.session
  if (typeof session.modelCatalog === 'function') return session.modelCatalog()
  throw new Error('Model catalog unavailable')
}

/** The host's default route, or undefined when the host cannot tell. */
export async function hostDefaultModel(ctx: Context): Promise<SidebarqaModelSelection | undefined> {
  try {
    const result = await loadModelCatalog(ctx)
    if (!result.ok) return undefined
    const value = result.value.default
    if (typeof value?.provider !== 'string' || value.provider === '') return undefined
    if (typeof value?.model !== 'string' || value.model === '') return undefined
    return value
  } catch {
    return undefined
  }
}
