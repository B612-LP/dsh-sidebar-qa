import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '../src/context-types.ts'
import { SideLifecycle, keyOf, type Binding, type SideHeader } from '../src/side-lifecycle.ts'

const parentSessionId = 'session-parent'
const sessionId = 'session-ff37e8ce-517f-4178-9ca2-63572e353932'
const row: Binding = { parentSessionId, sessionId, branchId: 'direct:upgrade', label: 'Branch', createdAt: 777, phase: 'ready' }
const key = keyOf(parentSessionId, row.branchId)
function fixture() {
  const records = new Map([[key, row]])
  const cold = new Map<string, { header: SideHeader }>([
    [sessionId, { header: { id: sessionId, origin: 'side', parentSession: parentSessionId } }],
    [parentSessionId, { header: { id: parentSessionId } }],
    ['official', { header: { id: 'official', origin: 'side', parentSession: parentSessionId } }],
  ])
  const table = {
    get: (key: string) => records.get(key), entries: () => records.entries(),
    put: async (key: string, value: Binding) => { records.set(key, value) },
    delete: async (key: string) => records.delete(key),
  }
  const archived = new Set<string>()
  const close = vi.fn()
  const live = { status: 'idle', session: { id: sessionId } }
  const hooks = new Map<string, (value: unknown) => void>()
  const services = {
    agents: { get: () => live },
    sessions: { get: vi.fn() },
    storageDomain: { open: vi.fn(async () => ({ table: () => table, close })) },
    sessionPersistence: { stat: vi.fn(async (id: string) => cold.get(id)) },
    workspaceRegistry: {
      get archivedSessionIds() { return [...archived] },
      archiveSession: vi.fn(async (id: string) => { archived.add(id) }),
      unarchiveSession: vi.fn(async (id: string) => { archived.delete(id) }),
    },
  }
  let dispose!: () => Promise<void>
  const ctx = {
    get: (key: keyof typeof services) => services[key],
    on: (event: string, handler: (value: unknown) => void) => hooks.set(event, handler),
    effect: (start: () => typeof dispose) => { dispose = start() },
  } as unknown as Context
  const lifecycle = new SideLifecycle(ctx)
  async function flush() {
    await vi.runOnlyPendingTimersAsync()
    await lifecycle.run(async () => {})
  }
  const changed = () => hooks.get('domain/changed')!({ domain: 'workspace', table: '' })
  return {
    services, records, cold, archived, hooks, changed, live, lifecycle, flush, close,
    registry: services.workspaceRegistry, dispose: () => dispose(),
  }
}

describe('side lifecycle', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('defers cascading until after workspace commits, touching only registered children', async () => {
    const f = fixture()
    await f.flush()
    f.changed()
    f.archived.add(parentSessionId)
    expect(f.registry.archiveSession).not.toHaveBeenCalled()
    await f.flush()
    expect(f.registry.archiveSession.mock.calls).toEqual([[sessionId]])
    expect(f.records.get(key)?.phase).toEqual('archived-by-parent')
    expect(await f.lifecycle.list(parentSessionId)).toEqual({ branches: [], archivedDirectIds: [row.branchId] })
    f.archived.delete(parentSessionId)
    f.changed()
    await f.flush()
    expect(f.registry.unarchiveSession.mock.calls).toEqual([[sessionId]])
    expect(f.records.get(key)?.phase).toEqual('ready')
    expect(await f.lifecycle.list(parentSessionId)).toMatchObject({ branches: [{ sessionId }], archivedDirectIds: [] })
    expect(f.cold.has('official')).toBe(true)
    await f.dispose()
    expect(f.close).toHaveBeenCalledOnce()
  })

  it('never reopens a child the user had already archived independently', async () => {
    const f = fixture()
    f.archived.add(sessionId)
    f.archived.add(parentSessionId)
    await f.flush()
    f.archived.delete(parentSessionId)
    f.changed()
    await f.flush()
    expect(f.registry.unarchiveSession).not.toHaveBeenCalled()
    expect(f.archived.has(sessionId)).toBe(true)
    expect(f.records.get(key)?.phase).toBe('ready')
  })

  it('defers an active branch to the idle edge without ever requesting a stop', async () => {
    const f = fixture()
    f.archived.add(parentSessionId)
    f.live.status = 'running'
    await f.flush()
    expect(f.registry.archiveSession).not.toHaveBeenCalled()
    expect(f.records.get(key)).toEqual(row)
    f.live.status = 'idle'
    f.hooks.get('agent/status')!({ agent: f.live, status: 'idle' })
    await f.flush()
    expect(f.registry.archiveSession.mock.calls).toEqual([[sessionId]])
  })

  it('does not mistake live removal for deletion; orphan cleanup archives, never purges', async () => {
    const f = fixture()
    f.hooks.get('api-session/removed')!(parentSessionId)
    await f.flush()
    expect(f.registry.archiveSession).not.toHaveBeenCalled()
    expect(f.records.has(key)).toBe(true)
    f.cold.delete(parentSessionId)
    f.hooks.get('api-session/removed')!(parentSessionId)
    await f.flush()
    expect(f.registry.archiveSession.mock.calls).toEqual([[sessionId]])
    expect(f.cold.has(sessionId)).toBe(true)
    expect(f.records.size).toBe(0)
  })

  it.each([
    undefined, { id: sessionId, origin: 'side', parentSession: 'other' },
    { id: sessionId, origin: 'subagent', parentSession: parentSessionId },
    { id: sessionId, origin: 'side', parentSession: parentSessionId, isSeeded: true },
  ])('forgets a missing or mismatched binding without touching the session', async header => {
    const f = fixture()
    if (header) f.cold.set(sessionId, { header })
    else f.cold.delete(sessionId)
    f.archived.add(parentSessionId)
    await f.flush()
    expect(f.registry.archiveSession).not.toHaveBeenCalled()
    expect(f.records.size).toBe(0)
  })

  it('recovers unfinished reservations after restart and preserves data on a failed stat', async () => {
    const f = fixture()
    f.records.set(key, { ...row, phase: 'creating' })
    f.services.sessionPersistence.stat.mockRejectedValueOnce(new Error('disk unavailable'))
    await expect(f.lifecycle.list(parentSessionId)).rejects.toThrow('disk unavailable')
    expect(f.records.has(key)).toBe(true)
    expect(f.registry.archiveSession).not.toHaveBeenCalled()
    await f.flush()
    expect(f.registry.archiveSession.mock.calls).toEqual([[sessionId]])
    expect(f.records.size).toBe(0)
  })

  it('cancels pending work on disposal', async () => {
    const f = fixture()
    f.archived.add(parentSessionId)
    await f.dispose()
    await vi.runAllTimersAsync()
    expect(f.services.storageDomain.open).not.toHaveBeenCalled()
    expect(f.registry.archiveSession).not.toHaveBeenCalled()
  })
})
