import { describe, expect, it, vi } from 'vitest'
import { isRouteRegistered, resolveAnswerRoute, resolveModelId } from '../src/route.ts'
import type { SidebarqaLlmService } from '../src/context-types.ts'

/** A host whose llm registry holds the given routes (with their models). */
function llmOf(routes: Record<string, string[]>): SidebarqaLlmService {
  return {
    listProviders: () => Object.keys(routes).map(id => ({ id, name: id })),
    listModels: async (provider: string) => (routes[provider] ?? []).map(id => ({ id, name: id })),
    stream: async function* () {},
  } as unknown as SidebarqaLlmService
}

describe('isRouteRegistered', () => {
  it('reports the routes the host can actually dispatch on', () => {
    const llm = llmOf({ 'deepseek-account': ['deepseek-flash'] })
    expect(isRouteRegistered(llm, 'deepseek-account')).toBe(true)
    expect(isRouteRegistered(llm, 'deepseek-official')).toBe(false)
    expect(isRouteRegistered(llm, '')).toBe(false)
  })

  it('reports an unreadable registry as unknown, not as a dead route', () => {
    const llm = { listProviders: () => { throw new Error('registry offline') } } as unknown as SidebarqaLlmService
    expect(isRouteRegistered(llm, 'deepseek-account')).toBeUndefined()
  })
})

describe('resolveModelId', () => {
  it('resolves the known alias against the provider catalog', async () => {
    expect(await resolveModelId(llmOf({ 'deepseek-account': ['deepseek-flash'] }), 'deepseek-account', 'deepseek-v4-flash')).toBe('deepseek-flash')
  })

  it('keeps the configured id when the catalog is unreachable', async () => {
    const llm = { listModels: async () => { throw new Error('offline') } } as unknown as SidebarqaLlmService
    expect(await resolveModelId(llm, 'deepseek-account', 'deepseek-v4-flash')).toBe('deepseek-v4-flash')
  })
})

describe('resolveAnswerRoute', () => {
  it('answers with the requested route while it is registered', async () => {
    const llm = llmOf({ 'deepseek-account': ['deepseek-flash'], 'openai-codex': ['gpt-6.1-sol'] })
    const resolved = await resolveAnswerRoute(llm, { provider: 'deepseek-account', model: 'deepseek-flash' })
    expect(resolved.route).toEqual({ provider: 'deepseek-account', model: 'deepseek-flash' })
    expect(resolved.fallback).toBeUndefined()
  })

  it('ignores a live legacy candidate when the requested provider has no adapter', async () => {
    const llm = llmOf({ 'openai-codex': ['gpt-6.1-sol'] })
    const list = vi.spyOn(llm, 'listModels')
    const requested = { provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'off' }
    const resolved = await resolveAnswerRoute(llm, requested, {
      provider: 'openai-codex', model: 'gpt-6.1-sol', reasoningEffort: 'high',
    })
    expect(resolved).toEqual({ route: requested })
    expect(list.mock.calls).toEqual([['deepseek-official']])
  })

  it('resolves aliases only within the requested provider, keeping the original effort', async () => {
    const llm = llmOf({ 'deepseek-account': ['deepseek-flash'], 'openai-codex': ['gpt-6.1-sol'] })
    expect(await resolveAnswerRoute(llm, {
      provider: 'deepseek-account', model: 'deepseek-v4-flash', reasoningEffort: 'off',
    })).toEqual({ route: { provider: 'deepseek-account', model: 'deepseek-flash', reasoningEffort: 'off' } })
  })

  it('keeps the requested route when the suggestion is dead too, so the host reports its own error', async () => {
    const llm = llmOf({ 'openai-codex': ['gpt-6.1-sol'] })
    const resolved = await resolveAnswerRoute(
      llm,
      { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
      { provider: 'deepseek-account', model: 'deepseek-flash' },
    )
    expect(resolved.route).toEqual({ provider: 'deepseek-official', model: 'deepseek-v4-flash' })
    expect(resolved.fallback).toBeUndefined()
  })

  it('never replaces a route with the suggestion that is the same route', async () => {
    const llm = llmOf({ 'deepseek-account': ['deepseek-flash'] })
    const resolved = await resolveAnswerRoute(
      llm,
      { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
      { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
    )
    expect(resolved.route.provider).toBe('deepseek-official')
    expect(resolved.fallback).toBeUndefined()
  })

  it('leaves a possibly-live request alone when the registry cannot be read', async () => {
    const llm = {
      listProviders: () => { throw new Error('registry offline') },
      listModels: async () => [],
    } as unknown as SidebarqaLlmService
    const resolved = await resolveAnswerRoute(
      llm,
      { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
      { provider: 'deepseek-account', model: 'deepseek-flash' },
    )
    expect(resolved.route.provider).toBe('deepseek-official')
    expect(resolved.fallback).toBeUndefined()
  })
})
