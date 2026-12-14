import { describe, expect, it, vi } from 'vitest'
import type { Context } from '../src/context-types.ts'
import { createSideApi } from '../src/side-agent.ts'
import type { Binding, SideHeader } from '../src/side-lifecycle.ts'

const parentSessionId = 'session-main'
const request = {
  parentSessionId, branchId: 'direct:1', messageId: 'message-a', locale: 'zh', label: '  Test\n   title ',
  direct: [{ role: 'user', text: 'earlier question' }, { role: 'assistant', text: 'earlier answer' }],
}
const selected = { provider: 'p', model: 'm', reasoningEffort: 'high' }
function fixture() {
  const parent: SideHeader = { id: parentSessionId, cwd: '/workspace/project' }
  const records = new Map<string, Binding>()
  const sessions = new Map<string, { header: SideHeader }>([[parentSessionId, { header: parent }]])
  const table = {
    put: vi.fn(async (k: string, v: Binding) => { records.set(k, v) }),
    get: (k: string) => records.get(k), entries: () => records.entries(), delete: (k: string) => records.delete(k),
  }
  const workspace = {
    sessionIds: [parentSessionId], attachSession: vi.fn(async (id: string) => { workspace.sessionIds.push(id) }),
  }
  const dispose = vi.fn()
  const observation = {
    header: parent, [Symbol.dispose]: dispose,
    projections: { values: { agentPreset: 'main-preset', modelSelection: { pending: selected } } },
  }
  const archivedSessionIds: string[] = []
  const child = {
    session: {}, model: { select: vi.fn() }, inject: vi.fn(), send: vi.fn(), run: vi.fn(),
  }
  type Create = { sessionId: string; meta: Omit<SideHeader, 'id'>; setup(ctx: Context, agent: typeof child): Promise<void> }
  const create = vi.fn(async ({ sessionId, meta, setup }: Create) => {
    sessions.set(sessionId, { header: { id: sessionId, ...meta } })
    await setup(ctx, child)
  })
  const services = {
    sessions,
    sessionPersistence: { stat: vi.fn(async () => undefined) },
    sessionQuery: { observeSession: vi.fn(async () => observation), readSession: vi.fn(), traceSession: vi.fn() },
    workspaceRegistry: {
      list: () => [workspace], archivedSessionIds,
      archiveSession: vi.fn(async (id: string) => { archivedSessionIds.push(id) }),
    },
    agentPresets: { resolve: vi.fn(async () => ({ id: 'resolved' })), mount: vi.fn() },
    agentDefaultModel: { currentSelection: vi.fn(), saveSelection: vi.fn() },
    agents: { create, get: vi.fn() }, sessionTitle: { rename: vi.fn() },
    llm: { isModelInCatalog: vi.fn(async () => true), resolveCallConfig: vi.fn(), call: vi.fn() },
    storageDomain: { open: vi.fn(async () => ({ table: () => table, close: vi.fn() })) },
  }
  const ctx = {
    ...services, get: (key: keyof typeof services) => services[key], effect: vi.fn(),
  } as unknown as Context
  return { side: createSideApi(ctx), ctx, services, child, create, workspace, observation, dispose, table, records, parent }
}

describe('side host', () => {
  it('creates an unseeded native side with local selection and a single deferred recall', async () => {
    const f = fixture()
    const { sessionId, created } = await f.side(request)
    expect(created).toBe(true)
    expect(f.create.mock.calls[0]?.[0]).toEqual({
      sessionId, agentOptions: selected, setup: expect.any(Function),
      meta: { cwd: '/workspace/project', origin: 'side', parentSession: parentSessionId, agentPreset: 'resolved' },
    })
    expect(f.services.agentPresets.resolve).toHaveBeenCalledWith('main-preset')
    expect(f.services.agentPresets.mount).toHaveBeenCalledWith(f.ctx, 'resolved')
    expect(f.services.sessionTitle.rename).toHaveBeenCalledWith(f.child.session, 'Test title')
    expect(f.services.sessionQuery.readSession).not.toHaveBeenCalled()
    expect(f.services.llm.resolveCallConfig).toHaveBeenCalledWith(selected)
    expect(f.child.model.select).toHaveBeenCalledWith(selected)
    expect(f.services.agentDefaultModel.saveSelection).not.toHaveBeenCalled()
    expect(f.child.inject).toHaveBeenCalledExactlyOnceWith({
      id: expect.any(String), role: 'user', source: { kind: 'dsh-sidebar-qa', form: 'recall' },
      content: [{ type: 'text', text: expect.stringContaining('earlier answer') }],
    })
    expect(f.child.send).not.toHaveBeenCalled()
    expect(f.child.run).not.toHaveBeenCalled()
    expect(f.services.llm.call).not.toHaveBeenCalled()
    expect(f.workspace.attachSession).toHaveBeenCalledWith(sessionId)
    expect(f.dispose).toHaveBeenCalledOnce()
    expect(JSON.stringify([...f.records.values()])).not.toContain('earlier answer')
    expect(await f.side.list({ parentSessionId })).toEqual({ archivedDirectIds: [], branches: [{
      sessionId, branchId: 'direct:1', messageId: 'message-a', label: 'Test title', createdAt: expect.any(Number),
    }] })
  })

  it('serializes duplicate requests and reopens the same unasked branch after a reload', async () => {
    const f = fixture()
    const [first, second] = await Promise.all([f.side(request), f.side(request)])
    expect(first.created).toBe(true)
    expect(second).toEqual({ sessionId: first.sessionId, created: false })
    expect(await createSideApi(f.ctx)({ parentSessionId, branchId: request.branchId, locale: 'en' })).toEqual(second)
    expect(f.create).toHaveBeenCalledOnce()
    expect(f.child.inject).toHaveBeenCalledOnce()
    expect(f.workspace.attachSession).toHaveBeenCalledOnce()
    expect(f.services.llm.resolveCallConfig).toHaveBeenCalledOnce()
  })

  it('repairs workspace attachment on retry rather than leaving duplicate sessions', async () => {
    const f = fixture()
    f.workspace.attachSession.mockRejectedValueOnce(new Error('busy'))
    await expect(f.side(request)).rejects.toThrow('busy')
    expect((await f.side.list({ parentSessionId })).branches).toHaveLength(0)
    const retry = await f.side(request)
    expect(retry).toEqual({ created: false, sessionId: f.create.mock.calls[0]?.[0].sessionId })
    expect(f.workspace.attachSession).toHaveBeenCalledTimes(2)
    expect(f.create).toHaveBeenCalledOnce()
    expect(f.child.inject).toHaveBeenCalledOnce()
  })

  it('releases failed setup reservations, archives residual headers and never stops activity', async () => {
    const f = fixture()
    f.services.agentPresets.mount.mockRejectedValueOnce(new Error('mount'))
    await expect(f.side(request)).rejects.toThrow('mount')
    expect(f.services.workspaceRegistry.archiveSession.mock.calls).toEqual([[f.create.mock.calls[0]?.[0].sessionId]])
    expect(f.records.size).toBe(0)
    expect(f.dispose).toHaveBeenCalledOnce()
    expect(f.child.inject).not.toHaveBeenCalled()
    expect((await f.side(request)).created).toBe(true)
  })

  it('prefers the explicitly chosen route and never silently substitutes an unavailable model', async () => {
    const f = fixture()
    const modelSelection = { provider: 'other', model: 'override' }
    f.services.llm.isModelInCatalog.mockResolvedValueOnce(false)
    await expect(f.side({ ...request, modelSelection })).rejects.toThrow('not available')
    expect(f.services.llm.isModelInCatalog).toHaveBeenCalledWith('other', 'override')
    expect(f.services.agentDefaultModel.currentSelection).not.toHaveBeenCalled()
    expect(f.create).not.toHaveBeenCalled()
    expect(f.table.put).not.toHaveBeenCalled()
    await f.side({ ...request, modelSelection })
    expect(f.child.model.select).toHaveBeenCalledWith(modelSelection)
  })

  it.each(['subagent', 'side'])('rejects a %s source and always disposes its observation', async origin => {
    const f = fixture()
    f.parent.origin = origin
    await expect(f.side(request)).rejects.toThrow('parent')
    expect(f.dispose).toHaveBeenCalledOnce()
    expect(f.create).not.toHaveBeenCalled()
  })

  it('does not create or reserve a child without valid context, parent or storage', async () => {
    const f = fixture()
    f.services.sessionQuery.readSession.mockResolvedValueOnce({ events: [] })
    await expect(f.side({ ...request, direct: undefined })).rejects.toThrow('context')
    f.services.workspaceRegistry.archivedSessionIds.push(parentSessionId)
    await expect(f.side(request)).rejects.toThrow('archived')
    expect(f.create).not.toHaveBeenCalled()
    expect(f.table.put).not.toHaveBeenCalled()
    const legacy = createSideApi({ effect: vi.fn(), get: () => undefined } as unknown as Context)
    await expect(legacy(request)).rejects.toThrow('storageDomain')
  })

  it.each([
    { parentSessionId: '../x' }, { branchId: '' }, { branchId: 'a'.repeat(161) }, { locale: 'de' },
    { messageId: 10 }, { label: [] }, { quote: 'q'.repeat(4001) }, { direct: null },
    { direct: [{ role: 'system', text: 'bad' }] }, { direct: [{ role: 'user', text: 'a'.repeat(128001) }] },
    { modelSelection: { ...selected, reasoningEffort: false } },
  ])('refuses malformed request %# before storage or observation', async value => {
    const f = fixture()
    await expect(f.side({ ...request, ...value })).rejects.toMatchObject({ code: 'bad-request' })
    expect(f.services.storageDomain.open).not.toHaveBeenCalled()
    expect(f.services.sessionQuery.observeSession).not.toHaveBeenCalled()
  })
})
