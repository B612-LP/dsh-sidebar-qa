import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '../src/context-types.ts'
import { openNative } from '../src/client/open-native.ts'

const target = { parentSessionId: 'main', sessionId: 'side /?#一', fresh: true }
const address = `dsh-resource://sidechat/session/${encodeURIComponent(target.sessionId)}`
const draft = '  继续问：\n\n下一步？\t  \n'

function setup() {
  const row = { origin: 'side', parentId: 'main', id: target.sessionId }
  const byId: Record<string, typeof row> = { [row.id]: row }
  const archivedSessionIds: string[] = []
  const listeners = new Set<() => void>()
  const binding = { ctx: { id: target.sessionId } }
  const release = vi.fn()
  const retain = vi.fn(() => ({ binding, release }))
  const composer = { draft: '', attachment: false, blocked: false }
  const input = {
    for: vi.fn(() => ({ state: { getSnapshot: () => composer } })),
    requestDraftInitialization: vi.fn((_binding: unknown, options: { prompt: string; whenDraftExists: string }) => {
      if (composer.blocked) return 'blocked'
      if (composer.attachment || composer.draft) return 'preserved'
      composer.draft = options.prompt
      return 'applied'
    }),
  }
  let active: { kind: string; contentId: string } | undefined
  const sidebarRight = {
    mounted: { getSnapshot: () => 'main' },
    openResourceIn: vi.fn((_parent: string, contentId: string, options: { kind: string }) => {
      active = { kind: options.kind, contentId }
    }),
    active: () => active,
    isExpanded: () => active !== undefined,
  }
  const services = {
    sidebarRight,
    sidebarRightTabs: { get: (kind: string) => kind === 'sidechat' ? { id: '@deepseek-ai/dsh-client-ui-sidechat' } : undefined },
    conversation: { input },
  }
  const ctx = {
    get: (name: keyof typeof services) => services[name],
    sessions: {
      retain,
      list: {
        getSnapshot: () => ({ byId }),
        subscribe(fn: () => void) { listeners.add(fn); return () => listeners.delete(fn) },
      },
    },
    workspaces: { list: { getSnapshot: () => ({ archivedSessionIds }) } },
  } as unknown as Context
  return { ctx, row, byId, listeners, archivedSessionIds, binding, retain, release, composer, input, ...services }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function browser() {
  vi.useFakeTimers()
  const page = Object.assign(new EventTarget(), { activeElement: {}, body: {} })
  vi.stubGlobal('document', page)
  const f = setup()
  const root = { isConnected: false, isContentEditable: true, getClientRects: () => [{}], focus: vi.fn(() => { page.activeElement = root }) }
  const focus = vi.fn()
  const scope = vi.fn((id: string) => id === target.sessionId ? f.binding.ctx : undefined)
  Object.assign(f.ctx.sessions, { scope })
  const facade = { state: { getSnapshot: () => f.composer }, editor: { getRootElement: () => root }, focus }
  f.input.for.mockReturnValue(facade)
  return { ...f, page, root, focus, scope }
}

describe('side Agent focus', () => {
  it('waits for the child, focuses once per open, and never replaces an existing draft', async () => {
    const f = browser()
    await openNative(f.ctx, { ...target, draft })
    vi.advanceTimersByTime(32)
    expect(f.focus).not.toHaveBeenCalled()
    f.root.isConnected = true
    vi.runAllTimers()
    expect(f.focus).toHaveBeenCalledOnce()
    expect(f.root.focus).toHaveBeenCalledWith({ preventScroll: true })
    expect(f.scope).toHaveBeenCalledWith(target.sessionId)
    expect(f.input.for).toHaveBeenLastCalledWith(f.binding.ctx)
    f.focus.mockImplementationOnce(() => { f.page.activeElement = f.root })
    await openNative(f.ctx, { ...target, fresh: false })
    vi.runAllTimers()
    expect(f.focus).toHaveBeenCalledTimes(2)
    expect(f.root.focus).toHaveBeenCalledOnce()
    expect(f.input.requestDraftInitialization).toHaveBeenCalledOnce()
    expect(f.composer.draft).toBe(draft)
  })

  it('focuses on the first mount even when creation and rendering are both slow', async () => {
    const f = browser()
    let notify!: () => void
    const disconnect = vi.fn()
    vi.stubGlobal('MutationObserver', class {
      constructor(callback: () => void) { notify = callback }
      observe() {}
      disconnect = disconnect
    })
    const opening = openNative(f.ctx, target)
    vi.advanceTimersByTime(7_000)
    await opening
    vi.advanceTimersByTime(5_000)
    expect(f.focus).not.toHaveBeenCalled()
    f.root.isConnected = true
    notify()
    expect(f.page.activeElement).toBe(f.root)
    vi.runAllTimers()
    expect(f.focus).toHaveBeenCalledOnce()
    expect(disconnect).toHaveBeenCalledOnce()
    expect(f.input.requestDraftInitialization).not.toHaveBeenCalled()
  })

  it('retries a rejected focus during the dock transition, unless the user clicks away', async () => {
    for (const clicked of [false, true]) {
      const f = browser()
      f.root.isConnected = true
      f.root.focus.mockImplementationOnce(() => {})
      await openNative(f.ctx, target)
      vi.advanceTimersByTime(0)
      expect(f.root.focus).toHaveBeenCalledOnce()
      if (clicked) f.page.dispatchEvent(new Event('pointerdown'))
      vi.runAllTimers()
      expect(f.page.activeElement === f.root).toBe(!clicked)
      expect(f.focus).toHaveBeenCalledTimes(clicked ? 1 : 2)
    }
  })

  it.each(['pointerdown', 'keydown', 'beforeinput', 'focus', 'tab', 'parent', 'collapse', 'timeout'])(
    'abandons delayed focus after %s', async reason => {
      const f = browser()
      await openNative(f.ctx, target)
      if (reason === 'tab') f.sidebarRight.active = () => ({ kind: 'sidechat', contentId: 'other' })
      else if (reason === 'parent') f.sidebarRight.mounted.getSnapshot = () => 'other'
      else if (reason === 'collapse') f.sidebarRight.isExpanded = () => false
      else if (reason === 'focus') f.page.activeElement = {}
      else if (reason === 'timeout') vi.advanceTimersByTime(10_000)
      else f.page.dispatchEvent(new Event(reason))
      f.root.isConnected = true
      vi.runAllTimers()
      expect(f.focus).not.toHaveBeenCalled()
    })
})

describe('openNative', () => {
  it('seeds the exact unsent text in the child and hands off to the official docked tab', async () => {
    const f = setup()
    await openNative(f.ctx, { ...target, draft })
    expect(f.retain).toHaveBeenCalledWith(target.sessionId, { source: 'sidechat', facets: { conversation: true }, connection: false })
    expect(f.input.requestDraftInitialization).toHaveBeenCalledWith(f.binding, { prompt: draft, whenDraftExists: 'keep' })
    expect(f.input.for).toHaveBeenCalledWith(f.binding.ctx)
    expect(f.composer.draft).toBe(draft)
    expect(f.sidebarRight.openResourceIn).toHaveBeenCalledWith('main', address, { kind: 'sidechat', destination: 'sidebar' })
    expect(f.input.requestDraftInitialization).toHaveBeenCalledBefore(f.sidebarRight.openResourceIn)
    expect(f.sidebarRight.openResourceIn).toHaveBeenCalledBefore(f.release)
    expect(f.release).toHaveBeenCalledTimes(1)
  })

  it('can retry after a silent no-op without duplicating the draft or leaking a retain', async () => {
    const f = setup()
    f.sidebarRight.openResourceIn.mockImplementationOnce(() => {})
    await expect(openNative(f.ctx, { ...target, draft })).rejects.toThrow('reveal')
    await openNative(f.ctx, { ...target, fresh: false, draft })
    expect(f.composer.draft).toBe(draft)
    expect(f.release).toHaveBeenCalledTimes(2)
  })

  it('just reveals a resumed conversation; never resets its draft or selected model', async () => {
    const f = setup()
    f.composer.draft = draft
    await openNative(f.ctx, { ...target, fresh: false, draft: '' })
    expect(f.sidebarRight.openResourceIn).toHaveBeenCalledTimes(1)
    expect(f.retain).not.toHaveBeenCalled()
    expect(f.input.requestDraftInitialization).not.toHaveBeenCalled()
    expect(f.composer.draft).toBe(draft)
  })

  it.each([
    { draft: '  ', attachment: false, blocked: false },
    { draft: '', attachment: true, blocked: false },
    { draft: '', attachment: false, blocked: true },
  ])('keeps an occupied or blocked composer and surfaces failure: %o', async state => {
    const f = setup()
    Object.assign(f.composer, state)
    await expect(openNative(f.ctx, { ...target, draft })).rejects.toThrow(/draft/i)
    expect(f.composer).toEqual(state)
    expect(f.release).toHaveBeenCalledOnce()
    expect(f.sidebarRight.openResourceIn).not.toHaveBeenCalled()
  })

  it('does not claim success after a lossy composer write', async () => {
    const f = setup()
    f.input.requestDraftInitialization.mockImplementationOnce(() => 'applied')
    await expect(openNative(f.ctx, { ...target, draft })).rejects.toThrow('complete draft')
    expect(f.release).toHaveBeenCalledOnce()
  })

  it('waits for a late list announcement, then unsubscribes', async () => {
    const f = setup()
    delete f.byId[target.sessionId]
    const opening = openNative(f.ctx, target)
    expect(f.listeners.size).toBe(1)
    expect(f.sidebarRight.openResourceIn).not.toHaveBeenCalled()
    f.byId[target.sessionId] = f.row
    f.listeners.forEach(fn => fn())
    await opening
    expect(f.listeners.size).toBe(0)
    expect(f.sidebarRight.openResourceIn).toHaveBeenCalledOnce()
  })

  it('bounds a missing session wait and removes the listener', async () => {
    vi.useFakeTimers()
    const f = setup()
    delete f.byId[target.sessionId]
    const failed = expect(openNative(f.ctx, target)).rejects.toThrow('Timed out')
    await vi.runAllTimersAsync()
    await failed
    expect(f.listeners.size).toBe(0)
    expect(f.sidebarRight.openResourceIn).not.toHaveBeenCalled()
  })

  it('rejects an unavailable official tab, moved parent, unrelated child or archive before touching a draft', async () => {
    for (const invalidate of [
      (f: ReturnType<typeof setup>) => { f.sidebarRightTabs.get = () => ({ id: 'unrelated' }) },
      (f: ReturnType<typeof setup>) => { f.sidebarRight.mounted.getSnapshot = () => 'other' },
      (f: ReturnType<typeof setup>) => { f.row.parentId = 'other' },
      (f: ReturnType<typeof setup>) => { f.row.origin = 'subagent' },
      (f: ReturnType<typeof setup>) => { f.archivedSessionIds.push(target.sessionId) },
    ]) {
      const f = setup()
      invalidate(f)
      await expect(openNative(f.ctx, { ...target, draft })).rejects.toThrow()
      expect(f.retain).not.toHaveBeenCalled()
      expect(f.sidebarRight.openResourceIn).not.toHaveBeenCalled()
    }
  })
})
