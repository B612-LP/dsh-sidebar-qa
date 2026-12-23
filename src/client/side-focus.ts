import type { Context } from '../context-types.ts'

/** Start before the branch lookup. A later gesture wins, even a click back
 * into the same already-focused main editor. */
export function captureSideFocus() {
  if (typeof document === 'undefined') return undefined
  const controller = new AbortController()
  const { signal } = controller
  const cancel = () => controller.abort()
  const timeout = setTimeout(cancel, 10_000)
  signal.addEventListener('abort', () => clearTimeout(timeout), { once: true })
  for (const event of ['pointerdown', 'keydown', 'beforeinput']) {
    document.addEventListener(event, cancel, { capture: true, signal })
  }
  const origin = document.activeElement
  return {
    cancel,
    reveal(ctx: Context, sessionId: string, isActive: () => boolean) {
      // The sidebar publishes its active address before React binds the child
      // editor. Borrow the live child only; never guess by DOM order or write a draft.
      const deadline = Date.now() + 2_000
      const attempt = () => {
        if (signal.aborted || Date.now() >= deadline) return cancel()
        try {
          if (!isActive() || (document.activeElement !== origin && document.activeElement !== document.body)) return cancel()
          const scope = ctx.sessions.scope(sessionId)
          const input = scope && ctx.get('conversation')?.input.for(scope)
          const root = input?.editor?.getRootElement()
          if (!input || !root?.isConnected || !root.isContentEditable || !root.getClientRects().length) {
            setTimeout(attempt, 32)
            return
          }
          cancel()
          // The host restores the selection, but during a dock transition it
          // can leave DOM focus on the launch button. Only target this editor.
          input.focus()
          if (document.activeElement !== root) root.focus({ preventScroll: true })
        } catch (error) {
          // Failure to focus must not turn a successful handoff into a retry.
          cancel()
          console.warn('[dsh-sidebar-qa] side composer focus failed:', error)
        }
      }
      // Animation frames can be suspended in an occluded desktop window.
      setTimeout(attempt, 0)
    },
  }
}
