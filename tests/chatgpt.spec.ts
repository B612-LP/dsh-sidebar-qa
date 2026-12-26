import { afterEach, describe, expect, it, vi } from 'vitest'
import { askChatGPT, explanationDraft, windowFeatures } from '../src/client/chatgpt.ts'
import { sidebarqaApi } from '../src/client/api.ts'

const screen = { availWidth: 1470, availHeight: 820 } as Screen

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('ChatGPT window', () => {
  it('opens synchronously without exposing text, then fills a draft only', async () => {
    const open = vi.fn().mockReturnValue(null) // noopener returns null even on success
    vi.stubGlobal('window', { open, screen, screenX: 0, screenY: 0, outerWidth: 1470 })
    const context = vi.spyOn(sidebarqaApi, 'context').mockResolvedValue({ text: 'private context', sourceSeq: 1, degraded: false })
    const fill = vi.spyOn(sidebarqaApi, 'chatgptDraft').mockResolvedValue('filled')
    const result = askChatGPT('private-session', 'private quote')
    expect(open).toHaveBeenCalledTimes(1)
    expect(open.mock.invocationCallOrder[0]).toBeLessThan(context.mock.invocationCallOrder[0]!)
    const [url, target, features] = open.mock.calls[0]!
    expect(url).toMatch(/^https:\/\/chatgpt\.com\/\?dsh_qa=[a-f0-9-]{36}$/)
    expect(target).toBe('_blank')
    expect(features).toContain('popup,noopener,noreferrer')
    expect((await result).status).toBe('filled')
    expect(context).toHaveBeenCalledWith(expect.objectContaining({ strategy: 'trim', purpose: 'chatgpt', mainSessionId: 'private-session' }), expect.anything())
    expect(fill).toHaveBeenCalledWith(new URL(url).searchParams.get('dsh_qa'), expect.stringMatching(/private context[\s\S]+private quote/), false, expect.anything())
  })
  it('delegates opening to the Mac host on Electron, avoiding a second tab', async () => {
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Macintosh) Electron/44.11.5' })
    const open = vi.fn()
    vi.stubGlobal('window', { open, screen, screenX: 0, screenY: 0, outerWidth: 1470 })
    vi.spyOn(sidebarqaApi, 'context').mockResolvedValue({ text: 'context', degraded: false, sourceSeq: 2 })
    const fill = vi.spyOn(sidebarqaApi, 'chatgptDraft').mockResolvedValue('occupied')
    expect((await askChatGPT('s', '词')).status).toBe('occupied')
    expect(fill).toHaveBeenCalledWith(expect.any(String), expect.any(String), true, expect.anything())
    expect(open).not.toHaveBeenCalled()
  })
  it('keeps the full draft for manual recovery instead of retrying a write', async () => {
    vi.stubGlobal('window', { open: vi.fn(), screen, screenX: 0, screenY: 0, outerWidth: 1470 })
    vi.spyOn(sidebarqaApi, 'context').mockResolvedValue({ text: 'context', degraded: false, sourceSeq: 2 })
    const fill = vi.spyOn(sidebarqaApi, 'chatgptDraft').mockRejectedValue(new Error('timeout'))
    expect(await askChatGPT('s', '词')).toEqual({ status: 'unavailable', draft: expect.stringMatching(/context[\s\S]+词/) })
    expect(fill).toHaveBeenCalledTimes(1)
  })
  it('allows a quote alone and leaves off the short-answer system prompt', () => {
    expect(explanationDraft('术语', null, 'zh')).toBe('请结合语境，帮我理解这段话：\n术语')
    expect(explanationDraft('x', 'y', 'en')).toContain('y\n\nHelp me understand')
  })
  it('aligns to the right of the source window, clamped to its screen', () => {
    expect(windowFeatures(screen, 0, 0, 750)).toContain('left=750')
    expect(windowFeatures(screen, 0, 0, 1470)).toContain('left=911')
  })
})
