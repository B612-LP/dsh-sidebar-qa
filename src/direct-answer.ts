/**
 * The 直答 channel: one bare `llm.stream` call per sidebar question, streamed
 * to the panel as NDJSON {@link SidebarqaAnswerFrame}s.
 *
 * This is the whole point of the channel. A session-mode 提问 creates a real
 * DSH session and therefore pays, on every turn, the agent loop's fixed cost —
 * the preset's persona/system prompt, every tool schema, the runtime-context
 * injection, compaction policy — none of which a "what does this paragraph
 * mean" question needs. Here the request is exactly what the user sees: the
 * follow-up intro as `system`, the thread's turns as `messages`, no `tools`.
 *
 * The route handler (`src/index.ts`) validates the payload BEFORE the response
 * is committed, so a malformed request still gets the JSON error envelope;
 * after {@link streamDirectAnswer} starts, failures travel as the terminal
 * `end` frame's `failure`.
 */
import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { encodeAnswerFrame, type SidebarqaAnswerFallback, type SidebarqaAnswerFrame, type SidebarqaAnswerUsage, normalizeAnswerUsage } from './answer-frames.ts'
import type { SidebarqaLlmMessage, SidebarqaLlmService } from './context-types.ts'
import { type PromptLocale, promptLocaleOf, promptsOf } from './prompt-locale.ts'
import type { SidebarqaRoute } from './route.ts'
import { SidebarqaError, beginNdjson, requireString, writeNdjsonLine } from './wire.ts'

/** One stored turn of a direct thread as the client sends it. */
export interface DirectAnswerTurn {
  role: 'user' | 'assistant'
  text: string
}

/** A validated answer request. */
export interface DirectAnswerRequest {
  provider: string
  model: string
  reasoningEffort?: string
  /**
   * The alternative route the client suggests (its main conversation's model).
   *
   * It is only ever USED when the requested route is not registered on this
   * host — see `resolveAnswerRoute` in `src/route.ts`. The client sends it so
   * the host can answer with a live route instead of failing; the host decides.
   */
  fallback?: SidebarqaRoute
  /** The whole thread so far; the LAST turn is the question being asked. */
  messages: readonly DirectAnswerTurn[]
  locale: PromptLocale
}

/** Bounds of one request (preserving the first turn and the newest turns). */
const MAX_DIRECT_TURNS = 60
/** Bound of one turn's text (the first user turn carries the context summary + quote). */
const MAX_TURN_CHARS = 48_000

/**
 * Validate the `answer` payload. Throws {@link SidebarqaError} (bad-request) on
 * the first invalid field, in payload order.
 */
export function parseDirectAnswerRequest(payload: unknown): DirectAnswerRequest {
  const record = payload as Record<string, unknown> | null
  if (record === null || typeof record !== 'object') {
    throw new SidebarqaError('bad-request', 'payload must be an object')
  }
  const provider = requireString(record, 'provider')
  const model = requireString(record, 'model')
  const effort = record.reasoningEffort
  if (effort !== undefined && (typeof effort !== 'string' || effort === '')) {
    throw new SidebarqaError('bad-request', 'invalid "reasoningEffort"')
  }
  const fallback = routeOf(record.fallback)
  const rawMessages = record.messages
  if (!Array.isArray(rawMessages) || rawMessages.length === 0) {
    throw new SidebarqaError('bad-request', '"messages" must be a non-empty array')
  }
  const messages: DirectAnswerTurn[] = []
  for (const [index, raw] of rawMessages.entries()) {
    const turn = raw as { role?: unknown; text?: unknown } | null
    if (turn === null || typeof turn !== 'object' || (turn.role !== 'user' && turn.role !== 'assistant')) {
      throw new SidebarqaError('bad-request', `"messages[${index}].role" must be user or assistant`)
    }
    if (typeof turn.text !== 'string') {
      throw new SidebarqaError('bad-request', `"messages[${index}].text" must be a string`)
    }
    if (turn.text.length > MAX_TURN_CHARS) {
      throw new SidebarqaError('bad-request', `"messages[${index}].text" exceeds ${MAX_TURN_CHARS} characters`)
    }
    messages.push({ role: turn.role, text: turn.text })
  }
  const last = messages[messages.length - 1]
  if (last === undefined || last.role !== 'user' || last.text.trim() === '') {
    throw new SidebarqaError('bad-request', 'the last message must be a non-empty user question')
  }
  return {
    provider,
    model,
    ...(effort === undefined ? {} : { reasoningEffort: effort }),
    ...(fallback === undefined ? {} : { fallback }),
    // Keep the first turn's context and quote as well as the newest question.
    messages: messages.length > MAX_DIRECT_TURNS
      ? [messages[0]!, ...messages.slice(-(MAX_DIRECT_TURNS - 1))]
      : messages,
    locale: promptLocaleOf(record.locale),
  }
}

/**
 * Read the client's suggested alternative route. Absent = no suggestion; a
 * malformed suggestion is a bad request (it must never be mistaken for a
 * route). An empty provider/model is treated as "no suggestion" — the client
 * simply had no live model to offer.
 */
function routeOf(raw: unknown): SidebarqaRoute | undefined {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new SidebarqaError('bad-request', 'invalid "fallback"')
  }
  const record = raw as { provider?: unknown; model?: unknown; reasoningEffort?: unknown }
  if (typeof record.provider !== 'string' || typeof record.model !== 'string') {
    throw new SidebarqaError('bad-request', 'invalid "fallback"')
  }
  if (record.reasoningEffort !== undefined && (typeof record.reasoningEffort !== 'string' || record.reasoningEffort === '')) {
    throw new SidebarqaError('bad-request', 'invalid "fallback.reasoningEffort"')
  }
  if (record.provider === '' || record.model === '') return undefined
  return {
    provider: record.provider,
    model: record.model,
    ...(record.reasoningEffort === undefined ? {} : { reasoningEffort: record.reasoningEffort }),
  }
}

/**
 * The thread as adapter messages. Empty-text turns (a failed answer the client
 * kept for its failure note) are dropped so the model never sees a hollow
 * assistant turn; every assistant turn carries the `ModelMessageSource` shape
 * the adapter's `forAdapter` reads unconditionally.
 */
export function directAnswerWireMessages(request: Pick<DirectAnswerRequest, 'messages' | 'provider' | 'model'>): SidebarqaLlmMessage[] {
  const out: SidebarqaLlmMessage[] = []
  for (const turn of request.messages) {
    if (turn.text.trim() === '') continue
    out.push({
      id: randomUUID(),
      role: turn.role,
      content: [{ type: 'text', text: turn.text }],
      source: turn.role === 'assistant'
        ? { kind: 'model', provider: request.provider, model: request.model }
        : { kind: 'user' },
    })
  }
  return out
}

/** The system prompt of every direct answer: the follow-up intro, nothing else. */
export function directAnswerSystem(locale: PromptLocale): string {
  return promptsOf(locale).followUpIntro
}

/** The adapter's failure text of a terminal chunk, or undefined when it finished normally. */
function failureOfFinish(chunk: { type: 'finish'; reason: { kind?: string } }): string | undefined {
  const kind = chunk.reason.kind
  if (kind !== 'error' && kind !== 'aborted') return undefined
  const failure = (chunk.reason as { failure?: unknown }).failure
  if (failure !== null && failure !== undefined && typeof failure === 'object') {
    const facts = failure as { message?: unknown; code?: unknown }
    if (typeof facts.message === 'string' && facts.message !== '') return facts.message
    if (typeof facts.code === 'string' && facts.code !== '') return facts.code
  }
  return kind === 'aborted' ? 'aborted' : 'error'
}

/**
 * Run one direct answer and yield its frames. Always terminates with exactly
 * one `end` frame — whether the adapter finished, failed, was aborted through
 * `signal`, or threw. The adapter's own errors surface as a `finish` chunk
 * with an error reason; exceptions thrown by the stream loop are caught here.
 *
 * `fallback` rides on the `start` frame when the host answered with a route
 * other than the requested one — the panel shows which model really answered.
 */
export async function* directAnswerFrames(
  llm: SidebarqaLlmService,
  request: DirectAnswerRequest,
  signal: AbortSignal,
  fallback?: SidebarqaAnswerFallback,
): AsyncGenerator<SidebarqaAnswerFrame> {
  yield {
    type: 'start',
    model: `${request.provider}/${request.model}`,
    ...(fallback === undefined ? {} : { fallback }),
  }
  let failure: string | undefined
  let finished = false
  try {
    const stream = llm.stream({
      provider: request.provider,
      model: request.model,
      ...(request.reasoningEffort === undefined ? {} : { reasoningEffort: request.reasoningEffort }),
      messages: directAnswerWireMessages(request),
      system: directAnswerSystem(request.locale),
      signal,
    })
    for await (const chunk of stream) {
      if (chunk.type === 'text-delta') {
        if (chunk.text !== '') yield { type: 'delta', text: chunk.text }
      } else if (chunk.type === 'reasoning-delta') {
        if (chunk.text !== '') yield { type: 'reasoning-delta', text: chunk.text }
      } else if (chunk.type === 'usage') {
        yield { type: 'usage', usage: normalizeAnswerUsage(chunk.usage) as SidebarqaAnswerUsage }
      } else if (chunk.type === 'finish') {
        finished = true
        failure = failureOfFinish(chunk) ?? failure
      }
    }
    if (!finished && failure === undefined) {
      failure = signal.aborted ? 'aborted' : 'answer stream ended without a finish event'
    }
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error)
  }
  yield { type: 'end', ...(failure === undefined ? {} : { failure }) }
}

/**
 * An abort signal that fires when the client goes away (socket closed before
 * the response ended). `IncomingMessage`'s own `close` fires as soon as the
 * body is consumed on modern Node, so the RESPONSE is what we watch.
 */
export function disconnectSignal(req: IncomingMessage, res: ServerResponse): AbortController {
  const controller = new AbortController()
  const abort = () => {
    if (!controller.signal.aborted) controller.abort(new Error('client disconnected'))
  }
  res.once('close', () => {
    if (!res.writableEnded) abort()
  })
  req.once('aborted', abort)
  // The response may already have closed before listeners were attached.
  if (req.aborted || res.destroyed) abort()
  return controller
}

/**
 * Serve one answer request as an NDJSON stream: commit the response, write
 * every frame as it is produced (honouring backpressure), and end the response
 * when the generator does — or when the client is gone.
 */
export async function streamDirectAnswer(
  llm: SidebarqaLlmService,
  request: DirectAnswerRequest,
  res: ServerResponse,
  signal: AbortSignal,
  fallback?: SidebarqaAnswerFallback,
): Promise<void> {
  beginNdjson(res)
  for await (const frame of directAnswerFrames(llm, request, signal, fallback)) {
    if (!(await writeNdjsonLine(res, encodeAnswerFrame(frame)))) break
  }
  if (!res.writableEnded) res.end()
}
