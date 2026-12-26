/**
 * Typed fetch wrapper over the /sidebarqa JSON API (the host half's context
 * method — the three history strategies — plus title and config). Mirrors the
 * wire envelope `{ok: true, value} | {ok: false, error}`.
 */
import type { SidebarqaAnswerChannel, SidebarqaHistoryStrategy } from '../config.ts'
import type { SidebarqaCatalog } from '../context-types.ts'
import { parseAnswerFrame, splitAnswerLines, type SidebarqaAnswerFrame } from '../answer-frames.ts'

/** One frame of a streaming direct answer (re-exported for panel consumers). */
export type AnswerFrame = SidebarqaAnswerFrame

/** One wire failure. */
export class SidebarqaApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

/** Result of one context call (mirror of the host SidebarqaContextResult). */
export interface ContextResult {
  degraded: boolean
  /** The injected context text (`null` for `inherit` or on failure). */
  text: string | null
  sourceSeq: number
  reason?: string
}

/** Result of one title call (mirror of the host TitleResult). */
export interface TitleResult {
  degraded: boolean
  title: string | null
  reason?: string
}

async function call<T>(method: string, payload: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  let response: Response
  try {
    response = await fetch(`/sidebarqa/api/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    })
  } catch (error) {
    throw new SidebarqaApiError('network', error instanceof Error ? error.message : String(error))
  }
  const parsed: { ok?: boolean; value?: unknown; error?: { code?: string; message?: string } } | null
    = await response.json().catch(() => null)
  if (!response.ok || parsed === null || parsed.ok !== true || parsed.value === undefined) {
    throw new SidebarqaApiError(
      parsed?.error?.code ?? 'http',
      parsed?.error?.message ?? `HTTP ${response.status}`,
    )
  }
  return parsed.value as T
}

/** Resolved sidebarqa configuration (mirror of the host SidebarqaConfig). */
export interface SidebarqaConfigView {
  /** 'direct' (no session, bare model call) | 'session' (the agent loop); absent on an older host → treat as 'session'. */
  answerChannel?: SidebarqaAnswerChannel
  historyStrategy: SidebarqaHistoryStrategy
  trimWindowMessages: number
  summarizeProvider: string
  summarizeModel: string
  summarizeReasoningEffort: string
  summarizeBudgetTokens: number
  recentWindowMessages: number
  backgroundWindowMessages: number
  /** Absent on older hosts means configured. */
  answerModelSource?: 'configured' | 'parent'
  answerProvider: string
  answerModel: string
  answerReasoningEffort: string
  titleBudgetTokens: number
}

/** The config namespace envelope (value + revision for revision-guarded writes). */
export interface SidebarqaConfigEnvelope {
  value?: SidebarqaConfigView
  revision?: number
}

/**
 * Read a streaming answer response as NDJSON frames, invoking `onFrame` per
 * frame in arrival order. Resolves after the terminal `end` frame (or EOF).
 * A non-2xx response — the host rejected the payload before committing to the
 * stream — is parsed as the usual JSON envelope and thrown as
 * {@link SidebarqaApiError}; a malformed line mid-stream throws as code
 * `protocol`.
 */
async function readAnswerStream(response: Response, onFrame: (frame: SidebarqaAnswerFrame) => void): Promise<void> {
  if (response.body === null) throw new SidebarqaApiError('protocol', 'empty answer stream')
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let state: 'initial' | 'streaming' | 'ended' = 'initial'
  const accept = (line: string): void => {
    const frame = parseAnswerFrame(line)
    if (frame === undefined) return
    if (state === 'ended' || (state === 'initial' && frame.type !== 'start') || (state === 'streaming' && frame.type === 'start')) {
      throw new SidebarqaApiError('protocol', 'invalid answer frame order')
    }
    state = frame.type === 'end' ? 'ended' : 'streaming'
    onFrame(frame)
  }
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const { lines, rest } = splitAnswerLines(buffer)
      buffer = rest
      for (const line of lines) accept(line)
    }
    buffer += decoder.decode()
    accept(buffer)
    if ((state as string) !== 'ended') throw new SidebarqaApiError('protocol', 'answer stream ended without terminal frame')
  } catch (error) {
    await reader.cancel().catch(() => {})
    if (error instanceof SidebarqaApiError) throw error
    throw new SidebarqaApiError('protocol', error instanceof Error ? error.message : String(error))
  } finally {
    reader.releaseLock()
  }
}

/** The request body of the answer route (mirror of the host DirectAnswerRequest). */
export interface AnswerRequest {
  provider: string
  model: string
  reasoningEffort?: string
  /** The whole thread so far; the last turn is the question. */
  messages: readonly { role: 'user' | 'assistant'; text: string }[]
  locale?: string
}

export interface SideBranch {
  branchId: string
  sessionId: string
  messageId?: string
  label?: string
  createdAt: number
}

export interface SideRequest {
  parentSessionId: string
  branchId: string
  modelSelection?: { provider: string; model: string; reasoningEffort?: string }
  messageId?: string
  label?: string
  direct?: { role: 'user' | 'assistant'; text: string }[]
  quote?: string
  locale: 'zh' | 'en'
}

/** The sidebarqa API surface (session scope-free; the route fences itself). */
export const sidebarqaApi = {
  chatgptDraft: (id: string, draft: string, desktop: boolean, signal?: AbortSignal) =>
    call<import('../chatgpt.ts').DraftStatus>('chatgptDraft', { id, draft, desktop }, signal),
  side: (input: SideRequest) => call<{ sessionId: string; created: boolean }>('side', { ...input }),
  sideList: (parentSessionId: string) => call<{ branches: SideBranch[]; archivedDirectIds: string[] }>('sideList', { parentSessionId }),
  context: (payload: Record<string, unknown>, signal?: AbortSignal) =>
    call<ContextResult>('context', payload, signal),
  title: (payload: Record<string, unknown>, signal?: AbortSignal) =>
    call<TitleResult>('title', payload, signal),
  /** Stream one direct answer; `onFrame` receives every frame, `end` last. */
  answer: async (payload: AnswerRequest, onFrame: (frame: SidebarqaAnswerFrame) => void, signal?: AbortSignal): Promise<void> => {
    let response: Response
    try {
      response = await fetch('/sidebarqa/api/answer', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal,
      })
    } catch (error) {
      throw new SidebarqaApiError('network', error instanceof Error ? error.message : String(error))
    }
    if (!response.ok) {
      const parsed: { ok?: boolean; error?: { code?: string; message?: string } } | null = await response.json().catch(() => null)
      throw new SidebarqaApiError(parsed?.error?.code ?? 'http', parsed?.error?.message ?? `HTTP ${response.status}`)
    }
    await readAnswerStream(response, onFrame)
  },
  config: (signal?: AbortSignal) =>
    call<SidebarqaConfigView>('config', {}, signal),
  catalog: (signal?: AbortSignal) =>
    call<SidebarqaCatalog>('catalog', {}, signal),
  configGet: (signal?: AbortSignal) =>
    call<SidebarqaConfigEnvelope>('config.get', {}, signal),
  configUpdate: (patch: Record<string, unknown>, expectedRevision?: number) =>
    call<SidebarqaConfigEnvelope>('config.update', {
      patch,
      ...(expectedRevision !== undefined ? { expectedRevision } : {}),
    }),
}
