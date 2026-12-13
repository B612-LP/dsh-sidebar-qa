import { describe, expect, it, vi } from 'vitest'
import type { Context } from '../src/context-types.ts'
import { hostDefaultModel, loadModelCatalog } from '../src/client/model-default.ts'

const selection = { provider: 'p', model: 'm' }
const response = { ok: true, value: { default: selection, routableProviders: ['p'], groups: [], failures: [] } }

describe('sidebar model catalog compatibility', () => {
  it('keeps a missing catalog inside the retry boundary and discovers a late mount', async () => {
    const get = vi.fn().mockReturnValue(undefined)
    const ctx = { get, remote: { session: {} } } as unknown as Context
    await expect(loadModelCatalog(ctx)).rejects.toThrow('Model catalog unavailable')
    await expect(hostDefaultModel(ctx)).resolves.toBeUndefined()
    get.mockReturnValue({ catalog: async () => response })
    await expect(loadModelCatalog(ctx)).resolves.toEqual(response)
    expect(get).toHaveBeenCalledWith('remote.models')
  })

  it('reports synchronous errors and RPC failures without retrying a stale endpoint', async () => {
    const modelCatalog = vi.fn()
    const failure = { ok: false, error: { code: 'offline', message: 'Unavailable' } }
    const catalog = vi.fn().mockImplementationOnce(() => { throw new Error('disconnected') }).mockResolvedValue(failure)
    const ctx = { get: () => ({ catalog }), remote: { session: { modelCatalog } } } as unknown as Context
    await expect(loadModelCatalog(ctx)).rejects.toThrow('disconnected')
    await expect(loadModelCatalog(ctx)).resolves.toEqual(failure)
    await expect(hostDefaultModel(ctx)).resolves.toBeUndefined()
    expect(modelCatalog).not.toHaveBeenCalled()
  })
})
