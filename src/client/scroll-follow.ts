/** Keep following while the reader remains close to the bottom of the panel. */
export const SCROLL_BOTTOM_TOLERANCE = 80

export function isNearBottom(scrollTop: number, scrollHeight: number, clientHeight: number): boolean {
  return scrollHeight - clientHeight - scrollTop <= SCROLL_BOTTOM_TOLERANCE
}
