import { afterEach, describe, expect, it, vi } from 'vitest'
import { directAnswerFrames, directAnswerWireMessages, parseDirectAnswerRequest } from '../src/direct-answer.ts'
import { encodeAnswerFrame, parseAnswerFrame, splitAnswerLines } from '../src/answer-frames.ts'
import { sidebarqaApi } from '../src/client/api.ts'
import type { SidebarqaLlmService } from '../src/context-types.ts'

const payload = { provider: 'p', model: 'm', messages: [{ role: 'user', text: 'hello' }] }

describe('direct answer host and frames', () => {
  it('validates inputs and bounds history and turn length', () => {
    for (const bad of [null, {}, { ...payload, messages: [] }, { ...payload, messages: [{ role: 'assistant', text: 'x' }] }, { ...payload, messages: [{ role: 'user', text: '  ' }] }, { ...payload, reasoningEffort: 42 }]) {
      expect(() => parseDirectAnswerRequest(bad)).toThrow()
    }
    expect(() => parseDirectAnswerRequest({ ...payload, messages: [{ role: 'user', text: 'x'.repeat(48001) }] })).toThrow('exceeds 48000')
    expect(parseDirectAnswerRequest({ ...payload, messages: [{ role: 'user', text: 'x'.repeat(48000) }] }).messages[0]?.text).toHaveLength(48000)
    const messages = Array.from({ length: 61 }, (_, i) => ({ role: 'user', text: String(i) }))
    const parsed = parseDirectAnswerRequest({ ...payload, messages })
    expect(parsed.messages).toHaveLength(60)
    expect(parsed.messages[0]?.text).toBe('0')
    expect(parsed.messages[1]?.text).toBe('2')
    expect(parsed.messages.at(-1)?.text).toBe('60')
  })

  it('creates adapter messages with source metadata and drops empty failed turns', () => {
    const messages = directAnswerWireMessages({ provider: 'p', model: 'm', messages: [
      { role: 'user', text: 'q' }, { role: 'assistant', text: ' ' }, { role: 'assistant', text: 'a' },
    ] })
    expect(messages).toHaveLength(2)
    expect(messages[0]).toMatchObject({ role: 'user', source: { kind: 'user' } })
    expect(messages[1]).toMatchObject({ role: 'assistant', source: { kind: 'model', provider: 'p', model: 'm' } })
  })

  it('streams only bare model input and emits ordered frames and terminal failure', async () => {
    const stream = vi.fn(async function* (_options: unknown) {
      yield { type: 'reasoning-delta', index: 0, text: '思考' }
      yield { type: 'reasoning-delta', index: 0, text: '' }
      yield { type: 'text-delta', index: 0, text: '答' }
      yield { type: 'usage', usage: { inputTokens: 5, outputTokens: 2 } }
      yield { type: 'finish', reason: { kind: 'error', failure: { message: 'provider failed' } } }
    })
    const signal = new AbortController().signal
    const request = parseDirectAnswerRequest(payload)
    const frames = []
    for await (const frame of directAnswerFrames({ stream } as unknown as SidebarqaLlmService, request, signal)) frames.push(frame)
    expect(frames).toEqual([{ type: 'start', model: 'p/m' }, { type: 'reasoning-delta', text: '思考' }, { type: 'delta', text: '答' }, { type: 'usage', usage: { inputTokens: 5, outputTokens: 2 } }, { type: 'end', failure: 'provider failed' }])
    expect(stream).toHaveBeenCalledOnce()
    const options = stream.mock.calls[0]?.[0] as unknown as Record<string, unknown>
    expect(options).toMatchObject({ provider: 'p', model: 'm', signal })
    expect(options.system).toEqual(expect.any(String))
    expect(options).not.toHaveProperty('tools')
  })

  it('reports adapter EOF without finish as a terminal failure even after partial text', async () => {
    const llm = { stream: async function* () { yield { type: 'text-delta', index: 0, text: 'partial' } } } as unknown as SidebarqaLlmService
    const frames = []
    for await (const frame of directAnswerFrames(llm, parseDirectAnswerRequest(payload), new AbortController().signal)) frames.push(frame)
    expect(frames).toEqual([{ type: 'start', model: 'p/m' }, { type: 'delta', text: 'partial' }, { type: 'end', failure: 'answer stream ended without a finish event' }])
  })

  it('converts thrown errors to one terminal frame', async () => {
    const llm = { stream: async function* () { throw new Error('offline') } } as unknown as SidebarqaLlmService
    const frames = []
    for await (const frame of directAnswerFrames(llm, parseDirectAnswerRequest(payload), new AbortController().signal)) frames.push(frame)
    expect(frames).toEqual([{ type: 'start', model: 'p/m' }, { type: 'end', failure: 'offline' }])
  })

  it('keeps a throw without a message after partial output retryable across the wire', async () => {
    const llm = { stream: async function* () {
      yield { type: 'text-delta', index: 0, text: 'partial' }
      throw new Error()
    } } as unknown as SidebarqaLlmService
    const frames = []
    for await (const frame of directAnswerFrames(llm, parseDirectAnswerRequest(payload), new AbortController().signal)) {
      frames.push(parseAnswerFrame(encodeAnswerFrame(frame)))
    }
    expect(frames.at(-1)).toEqual({ type: 'end', failure: 'error' })
  })

  it('round-trips lines and sanitizes untrusted usage', () => {
    expect(parseAnswerFrame(encodeAnswerFrame({ type: 'delta', text: '多\n行' }))).toEqual({ type: 'delta', text: '多\n行' })
    expect(parseAnswerFrame(encodeAnswerFrame({ type: 'reasoning-delta', text: '思\n考' }))).toEqual({ type: 'reasoning-delta', text: '思\n考' })
    expect(splitAnswerLines('one\ntwo\npartial')).toEqual({ lines: ['one', 'two'], rest: 'partial' })
    expect(parseAnswerFrame('{"type":"usage","usage":{"inputTokens":3,"outputTokens":"9","extra":7}}')).toEqual({ type: 'usage', usage: { inputTokens: 3 } })
    expect(() => parseAnswerFrame('{"type":"unknown"}')).toThrow()
  })

  it('strips legacy fallback suggestions before resolving the request', () => {
    for (const fallback of [{ provider: 'other', model: 'other-model' }, { provider: 'other' }, 'other']) {
      expect(parseDirectAnswerRequest({ ...payload, fallback })).toStrictEqual(parseDirectAnswerRequest(payload))
    }
  })

  it('never reports a substituted model even if a legacy caller supplies a fallback', async () => {
    const llm = { stream: async function* () { yield { type: 'finish', reason: { kind: 'error' } } } } as unknown as SidebarqaLlmService
    const fallback = { provider: 'parent', model: 'pm', reasoningEffort: 'high', reason: 'missing provider' }
    const frames = []
    for await (const frame of directAnswerFrames(llm, parseDirectAnswerRequest(payload), new AbortController().signal, fallback)) frames.push(frame)
    expect(frames).toEqual([{ type: 'start', model: 'p/m' }, { type: 'end', failure: 'error' }])
  })
})

afterEach(() => vi.unstubAllGlobals())

describe('answer stream client', () => {
  it('decodes UTF-8 and NDJSON split across arbitrary chunks', async () => {
    const bytes = new TextEncoder().encode('{"type":"start","model":"p/m"}\n{"type":"reasoning-delta","text":"思考"}\n{"type":"delta","text":"你好"}\n{"type":"end"}\n')
    const body = new ReadableStream({ start(controller) { for (const byte of bytes) controller.enqueue(Uint8Array.of(byte)); controller.close() } })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(body, { status: 200 })))
    const frames: unknown[] = []
    await sidebarqaApi.answer(payload as Parameters<typeof sidebarqaApi.answer>[0], frame => frames.push(frame))
    expect(frames).toEqual([{ type: 'start', model: 'p/m' }, { type: 'reasoning-delta', text: '思考' }, { type: 'delta', text: '你好' }, { type: 'end' }])
  })

  it('rejects a truncated stream that reaches EOF without an end frame', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{"type":"start","model":"p/m"}\n{"type":"delta","text":"partial"}\n')))
    const frames: unknown[] = []
    await expect(sidebarqaApi.answer(payload as Parameters<typeof sidebarqaApi.answer>[0], frame => frames.push(frame))).rejects.toMatchObject({ code: 'protocol' })
    expect(frames).toEqual([{ type: 'start', model: 'p/m' }, { type: 'delta', text: 'partial' }])
  })

  it('reports rejected HTTP and malformed streams', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ ok: false, error: { code: 'bad-request', message: 'bad' } }), { status: 400 })).mockResolvedValueOnce(new Response('{"type":"wat"}\n')))
    const request = payload as Parameters<typeof sidebarqaApi.answer>[0]
    await expect(sidebarqaApi.answer(request, () => {})).rejects.toMatchObject({ code: 'bad-request', message: 'bad' })
    await expect(sidebarqaApi.answer(request, () => {})).rejects.toMatchObject({ code: 'protocol' })
  })
})
