/**
 * Identity of a 直答 thread id — a leaf module (no imports) so the store,
 * the history scope helpers and the panel can all recognise one without
 * import cycles.
 *
 * A direct thread is NOT a DSH session: it exists only in the plugin's local
 * store. Every consumer that would otherwise look an id up in the session
 * feed (availability, status, workspace filtering, titles) recognises it by
 * this prefix instead and reads it from the store.
 */
export const DIRECT_THREAD_ID_PREFIX = 'direct:'

/** Whether an id names a direct thread (by prefix; says nothing about existence). */
export function isDirectThreadId(id: string): boolean {
  return id.startsWith(DIRECT_THREAD_ID_PREFIX)
}
