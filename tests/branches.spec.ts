import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '../src/context-types.ts'
import { createBranches, directHistory } from '../src/client/branches.ts'
import { sidebarqaApi, type SideBranch } from '../src/client/api.ts'
import { openNative } from '../src/client/open-native.ts'
import type { SidebarqaDirectThread } from '../src/client/store.ts'

vi.mock('../src/client/open-native.ts', () => ({ openNative: vi.fn() }))
const model = { provider: 'main', model: 'model', reasoningEffort: 'xhigh' }
const ctx = { sessions: { list: { getSnapshot: () => ({ projectionsBySession: {
  root: { values: { modelSelection: { next: model } } },
} }) } } } as unknown as Context
const anchor = { parentSessionId: 'root', messageId: 'earlier' }
const thread: SidebarqaDirectThread = {
  id: 'direct:1', parentSessionId: 'root', title: '❓Title', createdAt: 0, updatedAt: 1,
  messages: [{ role: 'user', text: 'context + first' }, { role: 'assistant', text: 'answer', reasoning: 'private' },
    { role: 'user', text: 'last' }, { role: 'assistant', text: 'partial', failure: 'failed' }],
}
let db: SideBranch[]
beforeEach(() => {
  vi.restoreAllMocks()
  vi.mocked(openNative).mockReset().mockResolvedValue(undefined)
  db = []
  vi.spyOn(sidebarqaApi, 'sideList').mockImplementation(async () => ({ branches: [...db], archivedDirectIds: [] }))
  vi.spyOn(sidebarqaApi, 'side').mockImplementation(async ({ branchId, messageId }) => {
    const sessionId = 'side' + db.length
    db.push({ sessionId, branchId, messageId, createdAt: db.length })
    return { sessionId, created: true }
  })
})

describe('reply and direct handoff', () => {
  it('deduplicates double clicks and reuses the latest matching anchor after reload', async () => {
    const b = createBranches(ctx)
    await Promise.all([b.open(anchor), b.open(anchor)])
    expect(sidebarqaApi.side).toHaveBeenCalledTimes(1)
    expect(sidebarqaApi.side).toHaveBeenCalledWith(expect.objectContaining({ ...anchor, modelSelection: model }))
    await b.open({ ...anchor, another: true })
    await b.open({ ...anchor, messageId: 'later' })
    await createBranches(ctx).open(anchor)
    expect(sidebarqaApi.side).toHaveBeenCalledTimes(3)
    expect(openNative).toHaveBeenLastCalledWith(ctx, expect.objectContaining({ sessionId: 'side1', fresh: false }))
  })
  it('keeps retry identity and moves the draft only to the composer', async () => {
    const b = createBranches(ctx)
    const upgrade = { parentSessionId: 'root', thread, draft: 'unsent\n  draft' }
    vi.mocked(openNative).mockRejectedValueOnce(new Error('busy'))
    await expect(b.open(upgrade)).rejects.toThrow('busy')
    await b.open(upgrade)
    const request = vi.mocked(sidebarqaApi.side).mock.calls[0]![0]
    expect(request.branchId).toBe(thread.id)
    expect(request.direct).toEqual([{ role: 'user', text: 'context + first' }, { role: 'assistant', text: 'answer' }, { role: 'user', text: 'last' }])
    expect(JSON.stringify(request)).not.toMatch(/unsent|partial|private/)
    expect(sidebarqaApi.side).toHaveBeenCalledTimes(1)
    expect(openNative).toHaveBeenLastCalledWith(ctx, expect.objectContaining({ draft: upgrade.draft, sessionId: 'side0' }))
  })
  it('never creates a replacement on stale, mismatched or unavailable history', async () => {
    const b = createBranches(ctx)
    vi.mocked(sidebarqaApi.sideList).mockResolvedValueOnce({ branches: [], archivedDirectIds: [thread.id] })
    await expect(b.open({ parentSessionId: 'root', thread })).rejects.toThrow()
    await expect(b.open({ parentSessionId: 'other', thread })).rejects.toThrow()
    vi.mocked(sidebarqaApi.sideList).mockRejectedValueOnce(new Error('offline'))
    await expect(b.open(anchor)).rejects.toThrow('offline')
    expect(sidebarqaApi.side).not.toHaveBeenCalled()
  })
  it('bounds large payloads, preserving the opening and latest turns', () => {
    const direct = directHistory({ ...thread, messages: [thread.messages[0]!, ...Array.from({ length: 20 }, (_, i) => ({
      role: 'user' as const, text: `${i} ${'x'.repeat(48000)} tail`,
    }))] })!
    expect(direct).toHaveLength(11)
    expect(direct[0]?.text).toBe('context + first')
    expect(direct.at(-1)?.text).toMatch(/^19 [\s\S]+tail$/)
    expect(direct.reduce((n, m) => n + m.text.length, 0)).toBeLessThan(128000)
  })
})
