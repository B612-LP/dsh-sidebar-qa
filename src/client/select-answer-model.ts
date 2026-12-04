import type { SidebarqaModelSelection, SidebarqaSessionRemote } from '../context-types.ts'
import type { SidebarqaConfigView } from './api.ts'
import { remoteErrorText, unwrapRemote } from './session-wire.ts'
import { answerSelection } from './answer-selection.ts'
import { hostDefaultModel } from './model-default.ts'

export interface AnswerModelSelection {
  selection: SidebarqaModelSelection
  fallback: boolean
}

/** Pin a real child model before prompting; never silently use the global default.
 * Only an unavailable configured model may fall back. A deliberate panel pick,
 * transport error or missing parent is an error, not permission to change routes.
 * The host's selectModel also updates its default for future sessions.
 */
export async function selectAnswerModel(
  remote: SidebarqaSessionRemote,
  sessionId: string,
  config: SidebarqaConfigView,
  parent: SidebarqaModelSelection | undefined,
  override: SidebarqaModelSelection | undefined,
): Promise<AnswerModelSelection> {
  const pinned = answerSelection(config, parent, override)
  // Nothing is pinned and the main conversation has no model of its own:
  // use the host's default — the route this host runs an unconfigured
  // session with. A provider id guessed here would fail the same way a
  // hardcoded default does.
  const selection = pinned ?? await hostDefaultModel(remote)
  if (selection === undefined) throw new Error('no answer model configured')
  const result = await remote.selectModel({ sessionId, ...selection })
  if (result.ok) return { selection: result.value.selected, fallback: false }
  if (override === undefined && config.answerModelSource !== 'parent' && result.error.code === 'session/model-unavailable' && parent !== undefined) {
    const accepted = unwrapRemote(await remote.selectModel({ sessionId, ...parent }), 'select parent model')
    return { selection: accepted.selected, fallback: true }
  }
  throw new Error(`select answer model failed: ${remoteErrorText(result.error)}`)
}
