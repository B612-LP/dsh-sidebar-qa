import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { askDirect, canRetryDirect } from '../src/client/ask-direct.ts'
import { SidebarqaApiError, sidebarqaApi } from '../src/client/api.ts'
import { currentModelOf } from '../src/client/session-wire.ts'
import { createSidebarqaStore } from '../src/client/store.ts'
import { SIDEBARQA_DEFAULTS } from '../src/config.ts'
import type { Context } from '../src/context-types.ts'

vi.mock('../src/client/api.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../src/client/api.ts')>(),
  sidebarqaApi: { context: vi.fn(), answer: vi.fn() },
}))
vi.mock('../src/client/session-wire.ts', () => ({ currentModelOf: vi.fn() }))

const ctx = {} as Context
const config = {
  ...SIDEBARQA_DEFAULTS, historyStrategy: 'trim' as const,
  answerProvider: 'configured-route', answerModel: 'configured-model',
}
/** The same config with nothing pinned: the main conversation decides. */
const unpinned = { ...config, answerProvider: '', answerModel: '' }
const input = { parentSessionId: 'main', threadId: null, quote: { text: 'quoted' }, question: 'why?' }

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(sidebarqaApi.context).mockResolvedValue({ text: 'parent context', degraded: false, sourceSeq: 1 })
  vi.mocked(sidebarqaApi.answer).mockImplementation(async (_payload, onFrame) => {
    onFrame({ type: 'delta', text: 'first answer' })
    onFrame({ type: 'end' })
  })
})
afterEach(() => vi.unstubAllGlobals())

describe('direct multi-turn orchestration', () => {
  it.each([
    ['forbidden', 'Answer request denied (403).'],
    ['http', 'Answer request rejected by the server.'],
    ['network', 'Answer request failed due to a network error.'],
    ['protocol', 'Answer response failed a protocol check.'],
  ])('does not retry %s route failures or expose their raw messages', async (code, message) => {
    vi.mocked(currentModelOf).mockReturnValue({ provider: 'parent', model: 'pm' })
    vi.mocked(sidebarqaApi.answer).mockRejectedValue(new SidebarqaApiError(code, 'sensitive token or URL'))
    const store = createSidebarqaStore()
    const result = await askDirect(ctx, store, config, input)
    expect(result.failure).toBe(message)
    expect(result.modelFallback).toBeUndefined()
    expect(sidebarqaApi.answer).toHaveBeenCalledOnce()
    expect(store.directThreadOf(result.threadId)?.messages.at(-1)?.failure).toBe(message)
  })
  it('inherits the current parent selection on each turn; a manual choice wins', async () => {
    const store = createSidebarqaStore()
    const inherit = { ...config, answerModelSource: 'parent' as const }
    vi.mocked(currentModelOf).mockReturnValueOnce({ provider: 'p', model: 'm', reasoningEffort: 'high' })
    const first = await askDirect(ctx, store, inherit, input)
    vi.mocked(currentModelOf).mockReturnValueOnce({ provider: 'q', model: 'n', reasoningEffort: 'max' })
    await askDirect(ctx, store, inherit, { ...input, threadId: first.threadId })
    await askDirect(ctx, store, inherit, { ...input, threadId: first.threadId, modelOverride: { provider: 'manual', model: 'x' } })
    const calls = vi.mocked(sidebarqaApi.answer).mock.calls
    expect(calls[0]?.[0]).toMatchObject({ provider: 'p', model: 'm', reasoningEffort: 'high' })
    expect(calls[1]?.[0]).toMatchObject({ provider: 'q', model: 'n', reasoningEffort: 'max' })
    expect(calls[2]?.[0]).toMatchObject({ provider: 'manual', model: 'x' })
  })

  it('follows the main conversation when no route is pinned', async () => {
    const store = createSidebarqaStore()
    vi.mocked(currentModelOf).mockReturnValue({ provider: 'parent', model: 'pm', reasoningEffort: 'high' })
    await askDirect(ctx, store, unpinned, input)
    expect(vi.mocked(sidebarqaApi.answer).mock.calls[0]![0]).toMatchObject({ provider: 'parent', model: 'pm', reasoningEffort: 'high' })
  })

  it('uses the host default when nothing is pinned and the main conversation has no model', async () => {
    const store = createSidebarqaStore()
    const hostDefault = { provider: 'host-default-route', model: 'host-default-model' }
    const withRemote = {
      get: (key: string) => key === 'remote.models' ? {
        catalog: async () => ({ ok: true, value: { default: hostDefault, routableProviders: [], groups: [], failures: [] } }),
      } : undefined,
      remote: { session: {} },
    } as unknown as Context
    vi.mocked(currentModelOf).mockReturnValue(undefined)
    await askDirect(withRemote, store, unpinned, input)
    expect(vi.mocked(sidebarqaApi.answer).mock.calls[0]![0]).toMatchObject(hostDefault)
  })

  it('never suggests or reads the parent model for a pinned request', async () => {
    const store = createSidebarqaStore()
    vi.mocked(currentModelOf).mockReturnValue({ provider: 'parent', model: 'pm', reasoningEffort: 'high' })
    await askDirect(ctx, store, config, input)
    const request = vi.mocked(sidebarqaApi.answer).mock.calls[0]![0]
    expect(request).toMatchObject({ provider: 'configured-route', model: 'configured-model' })
    expect(request).not.toHaveProperty('fallback')
    expect(currentModelOf).not.toHaveBeenCalled()
  })

  it('rejects missing parent inheritance before creating a thread', async () => {
    const store = createSidebarqaStore()
    await expect(askDirect(ctx, store, { ...config, answerModelSource: 'parent' }, input)).rejects.toThrow('parent session model unavailable')
    expect(sidebarqaApi.answer).not.toHaveBeenCalled()
    expect(store.childrenOf('main')).toEqual([])
  })
  it('injects context only on the first turn and replays the thread without creating sessions', async () => {
    const store = createSidebarqaStore()
    const first = await askDirect(ctx, store, config, input)
    expect(first).toMatchObject({ parentSessionId: 'main', degraded: false, strategy: 'trim' })
    const firstWire = vi.mocked(sidebarqaApi.answer).mock.calls[0]![0].messages
    expect(firstWire).toHaveLength(1)
    expect(firstWire[0]?.text).toContain('parent context')
    expect(firstWire[0]?.text).toContain('quoted')
    expect(firstWire[0]?.text).toContain('why?')
    await askDirect(ctx, store, config, { ...input, threadId: first.threadId, question: 'and then?' })
    expect(sidebarqaApi.context).toHaveBeenCalledOnce()
    const secondWire = vi.mocked(sidebarqaApi.answer).mock.calls[1]![0].messages
    expect(secondWire).toEqual([firstWire[0], { role: 'assistant', text: 'first answer' }, { role: 'user', text: 'and then?' }])
    expect(store.directThreadOf(first.threadId)?.messages).toHaveLength(4)
    expect(store.childrenOf('main')).toEqual([first.threadId])
  })

  it('preserves a configured model failure without retrying the parent', async () => {
    const store = createSidebarqaStore()
    vi.mocked(currentModelOf).mockReturnValue({ provider: 'parent', model: 'pm', reasoningEffort: 'high' })
    vi.mocked(sidebarqaApi.answer).mockImplementationOnce(async (_p, onFrame) => {
      onFrame({ type: 'end', failure: 'model failure detail' })
    })
    const events: string[] = []
    const result = await askDirect(ctx, store, config, input, e => events.push(e.type))
    expect(result.failure).toBe('model failure detail')
    expect(result.modelFallback).toBeUndefined()
    expect(sidebarqaApi.answer).toHaveBeenCalledOnce()
    expect(vi.mocked(sidebarqaApi.answer).mock.calls[0]![0]).toMatchObject({ provider: config.answerProvider, model: config.answerModel })
    expect(store.directThreadOf(result.threadId)?.messages.at(-1)).toEqual({ role: 'assistant', text: '', failure: 'model failure detail' })
    expect(events).toEqual(['thread', 'user', 'attempt'])
  })

  it('preserves partial output on failure and does not fall back from an explicit pick', async () => {
    const store = createSidebarqaStore()
    vi.mocked(currentModelOf).mockReturnValue({ provider: 'parent', model: 'pm' })
    vi.mocked(sidebarqaApi.answer).mockImplementation(async (_p, onFrame) => { onFrame({ type: 'delta', text: 'partial' }); onFrame({ type: 'end', failure: 'error' }) })
    const result = await askDirect(ctx, store, config, { ...input, modelOverride: { provider: 'chosen', model: 'cm' } })
    expect(result.failure).toBe('error')
    expect(sidebarqaApi.answer).toHaveBeenCalledOnce()
    expect(store.directThreadOf(result.threadId)?.messages.at(-1)).toEqual({ role: 'assistant', text: 'partial', failure: 'error' })
  })

  it('does not retry on another model after receiving partial answer text', async () => {
    const store = createSidebarqaStore()
    vi.mocked(currentModelOf).mockReturnValue({ provider: 'parent', model: 'pm' })
    vi.mocked(sidebarqaApi.answer).mockImplementation(async (_p, onFrame) => {
      onFrame({ type: 'delta', text: 'partial' }); onFrame({ type: 'end', failure: 'interrupted' })
    })
    const result = await askDirect(ctx, store, config, input)
    expect(result.failure).toBe('interrupted')
    expect(result.modelFallback).toBeUndefined()
    expect(sidebarqaApi.answer).toHaveBeenCalledOnce()
    expect(store.directThreadOf(result.threadId)?.messages.at(-1)).toEqual({ role: 'assistant', text: 'partial', failure: 'interrupted' })
  })

  it('retries the exact first request across reload without a fresh background, route or user turn', async () => {
    const values = new Map<string, string>()
    vi.stubGlobal('localStorage', { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value) })
    const store = createSidebarqaStore()
    vi.mocked(sidebarqaApi.context).mockResolvedValueOnce({ text: 'original background', degraded: true, sourceSeq: 2 })
    const answer = vi.mocked(sidebarqaApi.answer)
    answer.mockImplementationOnce(async (_payload, send) => {
      send({ type: 'reasoning-delta', text: 'partial reasoning' })
      send({ type: 'delta', text: 'partial answer' })
      send({ type: 'end', failure: 'interrupted' })
    })
    const modelOverride = { provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'high' }
    const { threadId } = await askDirect(ctx, store, config, { ...input, modelOverride })
    const original = answer.mock.calls[0]![0]
    expect(original).toMatchObject(modelOverride)
    expect(original.messages[0]?.text).toContain('original background')
    expect(original.messages[0]?.text).toContain('quoted')
    const restored = createSidebarqaStore()
    expect(canRetryDirect(restored.directThreadOf(threadId))).toBe(true)
    const events: string[] = []
    const result = await askDirect(ctx, restored, { ...config, historyStrategy: 'compressed', answerModelSource: 'parent' }, {
      parentSessionId: 'main', threadId, retry: true, quote: null, question: '',
      modelOverride: { provider: 'main-provider', model: 'main-model' },
    }, e => events.push(e.type))
    expect(result).toEqual({ threadId, parentSessionId: 'main', strategy: 'trim', degraded: true })
    expect(currentModelOf).not.toHaveBeenCalled()
    expect(sidebarqaApi.context).toHaveBeenCalledOnce()
    expect(answer).toHaveBeenCalledTimes(2)
    expect(answer.mock.calls[1]![0]).toStrictEqual(original)
    expect(events).toEqual(['thread', 'attempt', 'delta'])
    expect(restored.childrenOf('main')).toEqual([threadId])
    expect(restored.directThreadOf(threadId)?.messages).toEqual([...original.messages, { role: 'assistant', text: 'first answer' }])
    expect(canRetryDirect(createSidebarqaStore().directThreadOf(threadId))).toBe(false)
  })

  it('replaces only the latest failed answer on repeated failures, then clears retry on success', async () => {
    const store = createSidebarqaStore()
    const { threadId } = await askDirect(ctx, store, config, input)
    const answer = vi.mocked(sidebarqaApi.answer)
    answer.mockRejectedValueOnce(new SidebarqaApiError('network', 'secret')).mockImplementationOnce(async (_payload, send) => {
      send({ type: 'delta', text: 'partial' })
      send({ type: 'end', failure: 'still offline' })
    })
    await askDirect(ctx, store, config, { ...input, threadId, question: 'follow-up?' })
    const saved = store.directThreadOf(threadId)!.messages.slice(0, -1)
    const retry = { ...input, threadId, retry: true, question: 'ignored draft' }
    const failed = await askDirect(ctx, store, unpinned, retry)
    expect(failed.failure).toBe('still offline')
    expect(store.directThreadOf(threadId)?.messages).toEqual([...saved, { role: 'assistant', text: 'partial', failure: failed.failure }])
    expect(canRetryDirect(store.directThreadOf(threadId))).toBe(true)
    await askDirect(ctx, store, unpinned, retry)
    expect(answer.mock.calls.slice(1).map(([payload]) => payload)).toEqual(Array(3).fill(answer.mock.calls[1]![0]))
    expect(answer.mock.calls[1]![0].messages).toEqual(saved)
    expect(store.directThreadOf(threadId)?.messages).toEqual([...saved, { role: 'assistant', text: 'first answer' }])
    expect(canRetryDirect(store.directThreadOf(threadId))).toBe(false)
    expect(sidebarqaApi.context).toHaveBeenCalledOnce()
    await expect(askDirect(ctx, store, config, retry)).rejects.toThrow('no retryable')
    expect(answer).toHaveBeenCalledTimes(4)
  })

  it('does not reroute an inherited failure if its parent model changes', async () => {
    const store = createSidebarqaStore()
    const follow = { ...config, answerModelSource: 'parent' as const }
    vi.mocked(currentModelOf).mockReturnValueOnce({ provider: 'original', model: 'm1' }).mockReturnValue({ provider: 'new', model: 'm2' })
    vi.mocked(sidebarqaApi.answer).mockRejectedValueOnce(new Error('offline'))
    const { threadId } = await askDirect(ctx, store, follow, input)
    await askDirect(ctx, store, follow, { ...input, threadId, retry: true })
    expect(currentModelOf).toHaveBeenCalledOnce()
    expect(vi.mocked(sidebarqaApi.answer).mock.calls[1]?.[0]).toMatchObject({ provider: 'original', model: 'm1' })
  })

  it('refuses a missing thread, mismatched parent, or legacy failed tail without a proven route', async () => {
    const store = createSidebarqaStore()
    vi.mocked(sidebarqaApi.answer).mockRejectedValueOnce(new Error('offline'))
    const { threadId } = await askDirect(ctx, store, config, input)
    const legacy = store.createDirectThread('main', 'legacy')
    store.appendDirectMessages(legacy.id, [{ role: 'user', text: 'q' }, { role: 'assistant', text: '', failure: 'offline' }])
    const before = store.getSnapshot()
    for (const override of [{ threadId: null }, { threadId, parentSessionId: 'other' }, { threadId: legacy.id }]) {
      await expect(askDirect(ctx, store, config, { ...input, ...override, retry: true })).rejects.toThrow('no retryable')
    }
    expect(store.getSnapshot()).toBe(before)
    expect(sidebarqaApi.answer).toHaveBeenCalledOnce()
    expect(sidebarqaApi.context).toHaveBeenCalledOnce()
  })

  it('prevents duplicate retry calls and discards a late result after a new question', async () => {
    const store = createSidebarqaStore()
    const answer = vi.mocked(sidebarqaApi.answer)
    answer.mockRejectedValueOnce(new Error('offline'))
    const { threadId } = await askDirect(ctx, store, config, input)
    const retry = { ...input, threadId, retry: true }
    let finish!: () => void
    answer.mockImplementationOnce((_payload, send) => new Promise<void>(resolve => {
      finish = () => { send({ type: 'delta', text: 'late' }); send({ type: 'end' }); resolve() }
    }))
    const pending = askDirect(ctx, store, config, retry)
    await expect(askDirect(ctx, store, config, retry)).rejects.toThrow('already in progress')
    expect(answer).toHaveBeenCalledTimes(2)
    await askDirect(ctx, store, config, { ...input, threadId, question: 'new question' })
    const after = store.getSnapshot()
    finish()
    await pending
    expect(store.getSnapshot()).toBe(after)
    expect(canRetryDirect(store.directThreadOf(threadId))).toBe(false)
  })

  it('keeps reasoning separate through events, persistence and subsequent turns', async () => {
    const values = new Map<string, string>()
    vi.stubGlobal('localStorage', { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value) })
    const store = createSidebarqaStore()
    vi.mocked(sidebarqaApi.answer).mockImplementationOnce(async (_p, onFrame) => {
      onFrame({ type: 'reasoning-delta', text: '思' }); onFrame({ type: 'reasoning-delta', text: '考' })
      onFrame({ type: 'delta', text: 'answer' }); onFrame({ type: 'end' })
    })
    const events: unknown[] = []
    const first = await askDirect(ctx, store, config, input, event => events.push(event))
    expect(events).toContainEqual({ type: 'reasoning-delta', threadId: first.threadId, text: '思' })
    const restored = createSidebarqaStore()
    expect(restored.directThreadOf(first.threadId)?.messages.at(-1)).toEqual({ role: 'assistant', text: 'answer', reasoning: '思考' })
    await askDirect(ctx, restored, config, { ...input, threadId: first.threadId, question: 'next' })
    const sent = vi.mocked(sidebarqaApi.answer).mock.calls[1]![0].messages
    expect(sent[1]).toEqual({ role: 'assistant', text: 'answer' })
    expect(JSON.stringify(sent)).not.toContain('思考')
  })

  it('reports reasoning-only successful streams as failures without fallback', async () => {
    const store = createSidebarqaStore()
    vi.mocked(currentModelOf).mockReturnValue({ provider: 'parent', model: 'pm' })
    vi.mocked(sidebarqaApi.answer).mockImplementationOnce(async (_p, onFrame) => {
      onFrame({ type: 'reasoning-delta', text: 'thought' }); onFrame({ type: 'end' })
    })
    const result = await askDirect(ctx, store, config, input)
    expect(result.failure).toBe('answer stream completed without answer text')
    expect(sidebarqaApi.answer).toHaveBeenCalledOnce()
    expect(store.directThreadOf(result.threadId)?.messages.at(-1)).toEqual({ role: 'assistant', text: '', reasoning: 'thought', failure: result.failure })
  })

  it('reports a successful empty answer without retrying the parent', async () => {
    const store = createSidebarqaStore()
    vi.mocked(currentModelOf).mockReturnValue({ provider: 'parent', model: 'pm' })
    vi.mocked(sidebarqaApi.answer).mockImplementationOnce(async (_p, onFrame) => { onFrame({ type: 'end' }) })
    const result = await askDirect(ctx, store, config, input)
    expect(result.modelFallback).toBeUndefined()
    expect(result.failure).toBe('answer stream completed without answer text')
    expect(sidebarqaApi.answer).toHaveBeenCalledOnce()
    expect(store.directThreadOf(result.threadId)?.messages.at(-1)).toEqual({ role: 'assistant', text: '', failure: result.failure })
  })

  it('reports an empty answer when fallback is unavailable', async () => {
    const store = createSidebarqaStore()
    vi.mocked(sidebarqaApi.answer).mockImplementationOnce(async (_p, onFrame) => { onFrame({ type: 'delta', text: '  ' }); onFrame({ type: 'end' }) })
    const result = await askDirect(ctx, store, config, input)
    expect(result.failure).toBe('answer stream completed without answer text')
    expect(store.directThreadOf(result.threadId)?.messages.at(-1)).toMatchObject({ text: '  ', failure: result.failure })
  })

  it('retains failed reasoning without falling back or replaying it', async () => {
    const store = createSidebarqaStore()
    vi.mocked(currentModelOf).mockReturnValue({ provider: 'parent', model: 'pm' })
    vi.mocked(sidebarqaApi.answer).mockImplementationOnce(async (_p, onFrame) => {
      onFrame({ type: 'reasoning-delta', text: 'partial thought' }); onFrame({ type: 'end', failure: 'interrupted' })
    })
    const first = await askDirect(ctx, store, config, input)
    expect(first.failure).toBe('interrupted')
    expect(sidebarqaApi.answer).toHaveBeenCalledOnce()
    expect(store.directThreadOf(first.threadId)?.messages.at(-1)).toEqual({ role: 'assistant', text: '', reasoning: 'partial thought', failure: 'interrupted' })
    await askDirect(ctx, store, config, { ...input, threadId: first.threadId, question: 'next' })
    expect(JSON.stringify(vi.mocked(sidebarqaApi.answer).mock.calls[1]![0].messages)).not.toContain('partial thought')
  })

  it('does not replay a failed assistant response in the next turn', async () => {
    const store = createSidebarqaStore()
    vi.mocked(sidebarqaApi.answer).mockImplementationOnce(async (_p, onFrame) => {
      onFrame({ type: 'delta', text: 'failed partial' }); onFrame({ type: 'end', failure: 'interrupted' })
    })
    const first = await askDirect(ctx, store, config, input)
    await askDirect(ctx, store, config, { ...input, threadId: first.threadId, question: 'next question' })
    const messages = vi.mocked(sidebarqaApi.answer).mock.calls[1]![0].messages
    expect(messages.some(message => message.role === 'assistant' && message.text === 'failed partial')).toBe(false)
    expect(messages.at(-1)).toEqual({ role: 'user', text: 'next question' })
    expect(store.directThreadOf(first.threadId)?.messages).toContainEqual({ role: 'assistant', text: 'failed partial', failure: 'interrupted' })
  })

  it('bounds the wire window while preserving the first quote, newest turn, and full stored transcript', async () => {
    const store = createSidebarqaStore()
    const thread = store.createDirectThread('main', 'topic')
    const turns: { role: 'user' | 'assistant'; text: string }[] = [{ role: 'user', text: 'first quoted context' }]
    for (let i = 0; i < 40; i++) turns.push({ role: 'user', text: `old-${i}` }, { role: 'assistant', text: `answer-${i}` })
    store.appendDirectMessages(thread.id, turns)
    await askDirect(ctx, store, config, { ...input, threadId: thread.id, question: 'latest' })
    const sent = vi.mocked(sidebarqaApi.answer).mock.calls[0]![0].messages
    expect(sent.length).toBeLessThanOrEqual(60)
    expect(sent[0]).toEqual(turns[0])
    expect(sent.at(-1)).toEqual({ role: 'user', text: 'latest' })
    expect(sent.some(m => m.text === 'old-0')).toBe(false)
    expect(store.directThreadOf(thread.id)?.messages.slice(0, turns.length)).toEqual(turns)
  })

  it('budgets the actual UTF-8 JSON body, including emoji and escapes', async () => {
    const store = createSidebarqaStore()
    const thread = store.createDirectThread('main', 'topic')
    const turns: { role: 'user' | 'assistant'; text: string }[] = [{ role: 'user', text: 'anchor' }]
    for (let i = 0; i < 24; i++) turns.push({ role: 'user', text: '😀"\\'.repeat(6000) }, { role: 'assistant', text: '中'.repeat(24000) })
    store.appendDirectMessages(thread.id, turns)
    await askDirect(ctx, store, config, { ...input, threadId: thread.id, question: 'last' })
    const request = vi.mocked(sidebarqaApi.answer).mock.calls[0]![0]
    expect(new TextEncoder().encode(JSON.stringify(request)).byteLength).toBeLessThanOrEqual(900 * 1024)
    expect(request.messages[0]).toEqual(turns[0])
    expect(request.messages.at(-1)?.text).toBe('last')
    expect(request.messages.length).toBeLessThan(turns.length)
    expect(store.directThreadOf(thread.id)?.messages).toHaveLength(turns.length + 2)
  })

  it('rejects oversized individual messages before changing the store or attempting a model', async () => {
    const store = createSidebarqaStore()
    const thread = store.createDirectThread('main', 'topic')
    store.appendDirectMessages(thread.id, [{ role: 'user', text: 'first' }])
    const before = store.getSnapshot()
    await expect(askDirect(ctx, store, config, { ...input, threadId: thread.id, question: 'x'.repeat(48001) })).rejects.toThrow('48000')
    expect(store.getSnapshot()).toBe(before)
    expect(sidebarqaApi.answer).not.toHaveBeenCalled()
    expect(currentModelOf).not.toHaveBeenCalled()
  })

  it('rejects an oversized mandatory envelope before creating a thread', async () => {
    const store = createSidebarqaStore()
    const before = store.getSnapshot()
    await expect(askDirect(ctx, store, { ...config, answerModel: 'x'.repeat(900 * 1024) }, input)).rejects.toThrow('size limit')
    expect(store.getSnapshot()).toBe(before)
    expect(sidebarqaApi.answer).not.toHaveBeenCalled()
    expect(currentModelOf).not.toHaveBeenCalled()
  })

  it('loads old stored turns and ignores malformed reasoning', () => {
    const stored = { old: { id: 'old', parentSessionId: 'main', title: 'old', messages: [
      { role: 'assistant', text: 'legacy' }, { role: 'assistant', text: 'bad', reasoning: 5 },
      { role: 'user', text: 'question', reasoning: 'not assistant' },
    ], createdAt: 1, updatedAt: 1 } }
    vi.stubGlobal('localStorage', { getItem: (key: string) => key === 'dsh-sidebar-qa:direct' ? JSON.stringify(stored) : null, setItem: () => {} })
    expect(createSidebarqaStore().directThreadOf('old')?.messages).toEqual([
      { role: 'assistant', text: 'legacy' }, { role: 'assistant', text: 'bad' }, { role: 'user', text: 'question' },
    ])
  })

  it('persists direct threads and removes their subtree without disturbing other threads', () => {
    const values = new Map<string, string>()
    vi.stubGlobal('localStorage', { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value) })
    const store = createSidebarqaStore()
    const a = store.createDirectThread('main', 'A')
    const b = store.createDirectThread('other', 'B')
    store.appendDirectMessages(a.id, [{ role: 'user', text: 'q' }, { role: 'assistant', text: 'a' }])
    store.retitleDirectThread(a.id, 'renamed')
    const restored = createSidebarqaStore()
    expect(restored.directThreadOf(a.id)).toMatchObject({ title: 'renamed', messages: [{ role: 'user', text: 'q' }, { role: 'assistant', text: 'a' }] })
    expect(restored.parentOf(a.id)).toBe('main')
    restored.removeSession('main')
    expect(restored.directThreadOf(a.id)).toBeUndefined()
    expect(restored.directThreadOf(b.id)?.title).toBe('B')
    expect(createSidebarqaStore().directThreadOf(a.id)).toBeUndefined()
  })
})
