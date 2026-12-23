import type { Context } from '../context-types.ts'

/** Start before the branch lookup. A later gesture wins, even a click back
 * into the same already-focused main editor. */
export function captureSideFocus() {
  if (typeof document === 'undefined') return undefined
  const controller = new AbortController()
  const { signal } = controller
  const cancel = () => controller.abort()
  let timeout = setTimeout(cancel, 30_000)
  let retry: ReturnType<typeof setTimeout> | undefined
  let observer: MutationObserver | undefined
  signal.addEventListener('abort', () => {
    clearTimeout(timeout)
    clearTimeout(retry)
    observer?.disconnect()
  }, { once: true })
  for (const event of ['pointerdown', 'keydown', 'beforeinput']) {
    document.addEventListener(event, cancel, { capture: true, signal })
  }
  const origin = document.activeElement
  return {
    cancel,
    reveal(ctx: Context, sessionId: string, isActive: () => boolean) {
      if (signal.aborted) return
      // Forking and loading inherited history must not spend the mount budget.
      clearTimeout(timeout)
      timeout = setTimeout(cancel, 10_000)
      const attempt = () => {
        if (signal.aborted) return
        clearTimeout(retry)
        try {
          if (!isActive() || (document.activeElement !== origin && document.activeElement !== document.body)) return cancel()
          const scope = ctx.sessions.scope(sessionId)
          const input = scope && ctx.get('conversation')?.input.for(scope)
          const root = input?.editor?.getRootElement()
          if (input && root?.isConnected && root.isContentEditable && root.getClientRects().length) {
            // A visible editor can still be inert during a dock transition.
            // Don't treat a focus request as success until the child owns it.
            observer?.disconnect()
            observer = undefined
            input.focus()
            if (document.activeElement !== root) root.focus({ preventScroll: true })
            if (document.activeElement === root) return cancel()
          }
          // Scope binding and layout changes need not mutate the DOM.
          retry = setTimeout(attempt, 100)
        } catch (error) {
          cancel()
          console.warn('[dsh-sidebar-qa] side composer focus failed:', error)
        }
      }
      // React may mount the composer long after the tab becomes active. Watch
      // only until handoff; always resolve the editor by child scope, not DOM order.
      if (typeof MutationObserver !== 'undefined') {
        observer = new MutationObserver(attempt)
        observer.observe(document.body, { subtree: true, childList: true, attributeFilter: ['contenteditable', 'inert'] })
      }
      retry = setTimeout(attempt, 0)
    },
  }
}
