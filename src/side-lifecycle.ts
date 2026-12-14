/** Plugin-owned bindings only. Neither a workspace nor a parent/side relation
 * alone is proof that we own a session (the official sidechat shares both). */
import type { Context } from './context-types.ts'
import { SidebarqaError } from './wire.ts'

export interface SideHeader {
  id: string
  origin?: string
  parentSession?: string
  cwd?: string
  isSeeded?: boolean
  agentPreset?: string
}
export interface Workspace {
  sessionIds: readonly string[]
  attachSession(id: string): Promise<unknown>
}
interface Registry {
  list(): readonly Workspace[]
  readonly archivedSessionIds: readonly string[]
  archiveSession(id: string): Promise<void>
  unarchiveSession(id: string): Promise<void>
}
export interface Branch {
  branchId: string
  messageId?: string
  sessionId: string
  label: string
  createdAt: number
}
export interface Binding extends Branch {
  parentSessionId: string
  // A reservation precedes native publication. Only our own successful
  // cascade marks a child for restoration; a manual archive stays manual.
  phase: 'creating' | 'attaching' | 'ready' | 'archived-by-parent'
}
interface Bindings {
  entries(): IterableIterator<[string, Binding]>
  get(key: string): Binding | undefined
  put(key: string, value: Binding): Promise<void>
  delete(key: string): Promise<boolean>
}
interface Domain { table(name: 'bindings'): Bindings; close(): Promise<void> }
interface Storage { open(declaration: typeof spec): Promise<Domain> }

export const validId = /^[\w.:-]{1,160}$/
export function keyOf(parent: string, branch: string): string {
  return JSON.stringify([parent, branch])
}
function parseBinding(raw: unknown): Binding {
  const row = raw as Binding
  if (row && typeof row.parentSessionId === 'string' && validId.test(row.parentSessionId)
    && typeof row.branchId === 'string' && validId.test(row.branchId)
    && typeof row.sessionId === 'string' && /^session-[a-f\d-]{36}$/.test(row.sessionId)
    && row.sessionId !== row.parentSessionId
    && typeof row.label === 'string' && row.label.length <= 80 && Number.isSafeInteger(row.createdAt)
    && (row.messageId === undefined || typeof row.messageId === 'string')
    && ['creating', 'attaching', 'ready', 'archived-by-parent'].includes(row.phase)) return row
  throw new Error('Invalid sidebarqa side binding')
}
const spec = {
  name: 'sidebarqa_side', version: 1,
  tables: { bindings: { valueSchema: { parse: parseBinding } } },
}

// Keep these services optional at plugin load time, including on older hosts
// that only support direct answers. Fail closed when actually using side mode.
function optionalService(ctx: Context, name: string): unknown {
  return (ctx as { get?(name: string): unknown }).get?.(name)
}
export function service<T>(ctx: Context, name: string): T {
  const value = optionalService(ctx, name)
  if (!value) throw new SidebarqaError('internal', `Side conversations require ${name}`, 503)
  return value as T
}

interface Hooks {
  on?(name: 'domain/changed', fn: (event: { domain: string; table: string }) => void): void
  on?(name: 'api-session/removed', fn: (id: string) => void): void
  on?(name: 'agent/status', fn: (event: { status: string; agent: { session: { id: string } } }) => void): void
}

/** Serialize the plugin's small index and creation critical section, not the
 * agent turns. A second request reads the first's durable result, even after
 * a reconnect, rather than racing a second create or replaying an injection. */
export class SideLifecycle {
  private domain?: Domain
  private tail = Promise.resolve()
  private disposed = false
  private timer?: ReturnType<typeof setTimeout>
  private readonly retryWhenIdle = new Set<string>()

  constructor(private readonly ctx: Context) {
    const hooks = ctx as unknown as Hooks
    hooks.on?.('domain/changed', event => {
      // Archive and unarchive hooks run INSIDE the workspace write queue.
      // Observe its committed global instead, on the next task, after the
      // registry has published the new state and without blocking its queue.
      if (event.domain === 'workspace' && event.table === '') this.schedule()
    })
    hooks.on?.('api-session/removed', () => this.schedule(true))
    hooks.on?.('agent/status', ({ agent, status }) => {
      if (status === 'idle' && this.retryWhenIdle.has(agent.session.id)) this.schedule()
    })
    ctx.effect?.(() => {
      this.schedule(true)
      return async () => {
        this.disposed = true
        clearTimeout(this.timer)
        await this.tail
        await this.domain?.close()
      }
    })
  }

  get registry(): Registry { return service(this.ctx, 'workspaceRegistry') }

  run<T>(operation: (table: Bindings) => Promise<T>): Promise<T> {
    const result = this.tail.then(async () => {
      if (this.disposed) throw new SidebarqaError('internal', 'Side service disposed', 503)
      this.domain ??= await service<Storage>(this.ctx, 'storageDomain').open(spec)
      return operation(this.domain.table('bindings'))
    })
    this.tail = result.then(() => {}, () => {})
    return result
  }

  private fullCheck = false
  private schedule(checkRemoved = false): void {
    if (this.disposed || !optionalService(this.ctx, 'storageDomain') || !optionalService(this.ctx, 'workspaceRegistry')) return
    this.fullCheck ||= checkRemoved
    if (this.timer !== undefined) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      const check = this.fullCheck
      this.fullCheck = false
      void this.run(async table => {
        const archived = new Set(this.registry.archivedSessionIds)
        for (const [key, row] of [...table.entries()]) {
          if (this.disposed) break
          if (!check && row.phase === 'ready' && !archived.has(row.parentSessionId)
            && !this.retryWhenIdle.has(row.sessionId)) continue
          try {
            await this.reconcile(table, key, row)
          } catch (error) {
            console.warn('[dsh-sidebar-qa] side lifecycle failed:', error)
          }
        }
      }).catch(error => console.warn('[dsh-sidebar-qa] side index unavailable:', error))
    }, 0)
  }

  // Leaving the live registry is not deletion. Check both stores; a failed
  // stat throws, never masquerading as an affirmative missing-session result.
  private async header(id: string): Promise<SideHeader | undefined> {
    const sessions = service<{ get(id: string): { header: SideHeader } | undefined }>(this.ctx, 'sessions')
    const live = sessions.get(id)
    if (live) return live.header
    const stored = service<{ stat(id: string): Promise<{ header: SideHeader } | undefined> }>(this.ctx, 'sessionPersistence')
    return (await stored.stat(id))?.header ?? sessions.get(id)?.header
  }

  async reconcile(table: Bindings, key: string, row: Binding): Promise<Binding | undefined> {
    const { parentSessionId, sessionId } = row
    const child = await this.header(sessionId)
    this.retryWhenIdle.delete(sessionId)
    if (!child || child.id !== sessionId || child.origin !== 'side' || child.isSeeded
      || child.parentSession !== parentSessionId || key !== keyOf(parentSessionId, row.branchId)) {
      await table.delete(key)
      return undefined
    }
    const registry = this.registry
    const orphan = row.phase === 'creating' || !await this.header(parentSessionId)
    const archived = registry.archivedSessionIds.includes(sessionId)
    if (orphan || registry.archivedSessionIds.includes(parentSessionId)) {
      if (!archived) {
        const agents = service<{ get(id: string): { status: string } | undefined }>(this.ctx, 'agents')
        this.retryWhenIdle.add(sessionId)
        if (agents.get(sessionId)?.status === 'running') return row
        // Never pass stopActivity: the registry also checks jobs, terminals
        // and other activity providers before accepting an archive.
        await registry.archiveSession(sessionId)
        this.retryWhenIdle.delete(sessionId)
        if (!orphan) {
          row = { ...row, phase: 'archived-by-parent' }
          await table.put(key, row)
        }
      }
      if (orphan) {
        await table.delete(key)
        return undefined
      }
    } else if (row.phase === 'archived-by-parent') {
      if (archived) await registry.unarchiveSession(sessionId)
      row = { ...row, phase: 'ready' }
      await table.put(key, row)
    }
    return row
  }

  list = (parentSessionId: string) => this.run(async table => {
    const branches: Branch[] = []
    const archivedDirectIds: string[] = []
    for (const [key, row] of [...table.entries()]) {
      if (row.parentSessionId !== parentSessionId) continue
      const current = await this.reconcile(table, key, row)
      if (!current || current.phase === 'creating' || current.phase === 'attaching') continue
      const { branchId, messageId, sessionId, label, createdAt } = current
      if (this.registry.archivedSessionIds.includes(sessionId)) {
        if (branchId.startsWith('direct:')) archivedDirectIds.push(branchId)
      } else {
        branches.push({ branchId, messageId, sessionId, label, createdAt })
      }
    }
    return { branches: branches.sort((a, b) => a.createdAt - b.createdAt), archivedDirectIds }
  })
}
