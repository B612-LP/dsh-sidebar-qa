import { useEffect, useState, useSyncExternalStore } from 'react'
import { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { Context, SidebarqaSessionListSnapshot } from '../context-types.ts'
import type { Branches } from './branches.ts'
import { slotsServiceOf } from './slots.ts'
import { useLocaleRevision } from './use-locale.ts'
import { t } from './locales.ts'
import { iconOf } from './host-primitives.ts'
import { Glyph } from './primitives.ts'
import css from './reply-action.module.css'

interface ReplyProps {
  sessionId: string
  messageId: string
  useSessions<T>(selector: (list: SidebarqaSessionListSnapshot) => T): T
  useWorkspaces<T>(selector: (list: { archivedSessionIds: readonly string[] }) => T): T
}
const question = iconOf('IconQuestionOutline', 16)

/** Use the finalized assistant message id, not the DOM selection key or latest turn. */
function ReplyAction({ branches, sessionId, messageId, useSessions, useWorkspaces }: ReplyProps & { branches: Branches }) {
  useLocaleRevision()
  const eligible = useSessions(list => {
    const row = list.byId[sessionId]
    return row !== undefined && row.origin !== 'side' && row.origin !== 'subagent'
  })
  const bindings = useSyncExternalStore(branches.subscribe, () => branches.snapshot(sessionId))
  const count = useWorkspaces(list => list.archivedSessionIds.includes(sessionId) ? -1 : bindings.branches.filter(
    b => b.messageId === messageId && !list.archivedSessionIds.includes(b.sessionId)).length)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { if (eligible) branches.ensure(sessionId) }, [branches, sessionId, eligible])
  if (!eligible || count < 0 || !messageId) return null
  const launch = (another: boolean) => {
    // Keep the hovered control stable while the native sidebar opens.
    // aria-disabled preserves the accessible state; guard both keyboard and pointer activation.
    if (busy) return
    setBusy(true)
    setError('')
    void branches.open({ parentSessionId: sessionId, messageId, another }).catch(err => {
      setError(t('askSideError', { detail: err instanceof Error ? err.message : String(err) }))
    }).finally(() => { setBusy(false) })
  }
  const label = t(count > 0 ? 'askOpenAgent' : 'askSideHere')
  return <>
    <Tooltip label={busy ? t('askUpgrading') : label} side="bottom">
      <button type="button" aria-label={label} className={css.action} aria-disabled={busy} onClick={() => launch(false)}>
        <Glyph icon={question} />
        {count > 0 && <span className={css.dot} />}
      </button>
    </Tooltip>
    {count > 0 && <Tooltip label={t('askSideMore')} side="bottom">
      <button type="button" aria-label={t('askSideMore')} className={css.action} aria-disabled={busy} onClick={() => launch(true)}>
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8h10M8 3v10" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
      </button>
    </Tooltip>}
    {error && <span role="alert" className={css.error} title={error}>{error}</span>}
  </>
}

export function installReplyAction(ctx: Context, branches: Branches): void {
  ctx.inject(['slots'], sctx => {
    const slots = slotsServiceOf(sctx)
    if (!slots) return
    const name = 'conversation.chat.assistant-actions'
    sctx.effect(() => slots.inject(name, () => slots.register({ name, id: 'sidebarqa.reply', order: 31 },
      (props: ReplyProps) => <ReplyAction {...props} branches={branches} />)), 'dsh-sidebar-qa: anchored side Agent')
  })
}
