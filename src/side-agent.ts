/** Native side Session, deliberately not a history fork. The only carried
 * text is the bounded recall injected for the next real user turn. */
import { randomUUID } from 'node:crypto'
import type { Context } from './context-types.ts'
import { buildSideContext } from './side-context.ts'
import { keyOf, service, SideLifecycle, validId, type Binding, type SideHeader, type Workspace } from './side-lifecycle.ts'
import { SidebarqaError, requireString } from './wire.ts'

interface Selection { provider: string; model: string; reasoningEffort?: string }
interface Observation {
  header: SideHeader
  projections?: { values: {
    agentPreset?: string
    modelSelection?: { pending?: Selection | null; next?: Selection | null; lastUsed?: Selection | null }
  } }
  [Symbol.dispose](): void
}
interface Query {
  observeSession(id: string): Promise<Observation>
  traceSession(id: string): Promise<{ ancestors: { header: SideHeader }[] }>
}
interface Agent {
  session: unknown
  model: { current(): Selection | undefined; select(selection: Selection): void }
  inject(message: {
    id: string; role: 'user'; content: { type: 'text'; text: string }[]
    source: { kind: 'dsh-sidebar-qa'; form: 'recall' }
  }): void
}
interface Agents {
  get(id: string): Agent | undefined
  create(options: {
    sessionId: string; meta: Omit<SideHeader, 'id'>; agentOptions: Selection
    setup(ctx: Context, agent: Agent): Promise<void>
  }): Promise<unknown>
}
interface Presets {
  resolve(id?: string): Promise<{ id: string }>
  mount(ctx: Context, id: string): Promise<unknown>
}
interface Catalog {
  isModelInCatalog(provider: string, model: string): Promise<boolean>
  resolveCallConfig(input: Selection): Promise<unknown>
}

function invalid(field: string): never {
  throw new SidebarqaError('bad-request', `Invalid side conversation ${field}`)
}
function id(payload: unknown, key: string): string {
  const value = requireString(payload, key)
  return validId.test(value) && value !== '.' && value !== '..' ? value : invalid(key)
}
function selection(input: unknown): Selection {
  const provider = requireString(input, 'provider')
  const model = requireString(input, 'model')
  const effort = (input as { reasoningEffort?: unknown }).reasoningEffort
  if (!provider.trim() || !model.trim() || provider.length > 256 || model.length > 512) invalid('modelSelection')
  if (effort === undefined) return { provider, model }
  if (typeof effort !== 'string' || !effort.trim() || effort.length > 128) invalid('reasoningEffort')
  return { provider, model, reasoningEffort: effort }
}
function request(payload: unknown) {
  const parentSessionId = id(payload, 'parentSessionId')
  const branchId = id(payload, 'branchId')
  const { locale, messageId, quote, direct, label, modelSelection } = payload as Record<string, unknown>
  if (locale !== 'en' && locale !== 'zh') invalid('locale')
  if (messageId !== undefined && (typeof messageId !== 'string' || !messageId.trim() || messageId.length > 1024)) invalid('messageId')
  if (quote !== undefined && (typeof quote !== 'string' || quote.length > 4000)) invalid('quote')
  if (label !== undefined && typeof label !== 'string') invalid('label')
  const title = label?.replace(/\s+/g, ' ').trim().slice(0, 80) || (locale === 'zh' ? '侧边问答' : 'Side Q&A')
  const turns: { role: 'user' | 'assistant'; text: string }[] = []
  if (direct !== undefined) {
    if (!Array.isArray(direct) || !direct.length || direct.length > 128) invalid('direct')
    let remaining = 128_000
    for (const item of direct) {
      if (item?.role !== 'user' && item?.role !== 'assistant') invalid('direct.role')
      const text = requireString(item, 'text')
      remaining -= text.length
      if (remaining < 0 || !text.trim()) invalid('direct.text')
      turns.push({ role: item.role, text })
    }
  }
  return {
    parentSessionId, branchId, messageId, quote, locale, label: title,
    modelSelection: modelSelection === undefined ? undefined : selection(modelSelection),
    direct: direct === undefined ? undefined : turns,
  } as const
}

async function workspaceOf(query: Query, header: SideHeader, workspaces: readonly Workspace[]) {
  const lookup = (id: string) => workspaces.find(workspace => workspace.sessionIds.includes(id))
  const direct = lookup(header.id)
  if (direct || !header.parentSession) return direct
  for (const ancestor of (await query.traceSession(header.id)).ancestors) {
    const workspace = lookup(ancestor.header.id)
    if (workspace) return workspace
  }
  return undefined
}

async function prepare(ctx: Context, input: ReturnType<typeof request>, agents: Agents, source: Observation) {
  const recall = await buildSideContext(ctx, input)
  if (!recall.trim()) throw new SidebarqaError('bad-request', 'No side conversation context is available')
  const values = source.projections?.values
  const model = values?.modelSelection
  const selected = input.modelSelection ?? selection(model?.pending ?? model?.next ?? model?.lastUsed
    ?? agents.get(input.parentSessionId)?.model.current()
    ?? service<{ currentSelection(): Selection }>(ctx, 'agentDefaultModel').currentSelection())
  const llm = service<Catalog>(ctx, 'llm')
  if (!await llm.isModelInCatalog(selected.provider, selected.model)) {
    throw new SidebarqaError('bad-request', 'The selected model is not available')
  }
  await llm.resolveCallConfig(selected)
  const presets = service<Presets>(ctx, 'agentPresets')
  const preset = (await presets.resolve(values?.agentPreset ?? source.header.agentPreset)).id
  return { recall, selected, presets, preset }
}

export function createSideApi(ctx: Context) {
  const lifecycle = new SideLifecycle(ctx)
  const side = async (payload: unknown) => {
    const input = request(payload)
    const { parentSessionId, branchId, messageId, label } = input
    return lifecycle.run(async table => {
      const registry = lifecycle.registry
      const rejectArchived = (sessionId: string) => {
        if (registry.archivedSessionIds.includes(sessionId)) {
          throw new SidebarqaError('bad-request', 'The session is archived', 409)
        }
      }
      rejectArchived(parentSessionId)
      const query = service<Query>(ctx, 'sessionQuery')
      const source = await query.observeSession(parentSessionId).catch((error: unknown) => {
        if ((error as { code?: string })?.code === 'SESSION_QUERY_SESSION_NOT_FOUND') {
          throw new SidebarqaError('not-found', 'Parent session not found', 404)
        }
        throw error
      })
      try {
        const { header } = source
        if (header.id !== parentSessionId || header.origin === 'side' || header.origin === 'subagent') invalid('parent')
        const key = keyOf(parentSessionId, branchId)
        const previous = table.get(key)
        const row = previous && await lifecycle.reconcile(table, key, previous)
        if (row) {
          rejectArchived(row.sessionId)
          if (row.phase === 'creating') throw new SidebarqaError('internal', 'Previous side creation is unresolved', 409)
          if (row.phase !== 'attaching') return { sessionId: row.sessionId, created: false }
        }
        const workspace = await workspaceOf(query, header, registry.list())
        const attach = async (binding: Binding) => {
          if (workspace && !workspace.sessionIds.includes(binding.sessionId)) await workspace.attachSession(binding.sessionId)
          await table.put(key, { ...binding, phase: 'ready' })
          rejectArchived(parentSessionId)
        }
        if (row) {
          await attach(row)
          return { sessionId: row.sessionId, created: false }
        }
        const agents = service<Agents>(ctx, 'agents')
        const { recall, selected, presets, preset } = await prepare(ctx, input, agents, source)
        const sessionId = `session-${randomUUID()}`
        const binding: Binding = {
          branchId, parentSessionId, sessionId, label, createdAt: Date.now(), phase: 'creating',
          ...(messageId === undefined ? {} : { messageId }),
        }
        rejectArchived(parentSessionId)
        await table.put(key, binding)
        try {
          await agents.create({
            sessionId,
            meta: {
              ...(header.cwd === undefined ? {} : { cwd: header.cwd }),
              origin: 'side', parentSession: parentSessionId, agentPreset: preset,
            },
            agentOptions: selected,
            setup: async (agentCtx, agent) => {
              const titles = service<{ rename(session: unknown, title: string): void }>(agentCtx, 'sessionTitle')
              titles.rename(agent.session, label)
              await presets.mount(agentCtx, preset)
              // Local selection only. The client selectModel command also saves
              // a global default, so cannot be used for initializing a branch.
              agent.model.select(selected)
              agent.inject({
                id: randomUUID(), role: 'user', content: [{ type: 'text', text: recall }],
                source: { kind: 'dsh-sidebar-qa', form: 'recall' },
              })
            },
          })
        } catch (error) {
          // The native scope rolls back failed setup. If a header was already
          // committed, only archive a verified, idle child, never stop/delete it.
          await lifecycle.reconcile(table, key, binding)
          throw error
        }
        // A workspace write can fail after publication. Idempotent retries
        // finish the attachment without creating or injecting a second time.
        if (workspace) await table.put(key, { ...binding, phase: 'attaching' })
        await attach(binding)
        return { sessionId, created: true }
      } finally {
        source[Symbol.dispose]()
      }
    })
  }
  return Object.assign(side, { list: async (payload: unknown) => lifecycle.list(id(payload, 'parentSessionId')) })
}
