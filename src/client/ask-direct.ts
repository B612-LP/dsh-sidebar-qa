/**
 * The DIRECT (直答) ask orchestration — the zero-session channel.
 *
 * No DSH session is created. The question goes straight to the model through
 * the host's `/sidebarqa/api/answer` route (`ctx.llm.stream` with no tools and
 * no preset system prompt — only the sidebar intro as `system`). The thread
 * (the multi-turn Q&A under one parent session) lives in the store's
 * `directThreads` and is replayed as a bounded messages window on every turn.
 * The first turn and latest question are retained; older turns may be omitted
 * from the wire without changing the stored transcript.
 *
 * Parent context: the FIRST turn carries it exactly like the session channel
 * would (`compressed` / `trim` through `/sidebarqa/api/context`). `inherit`
 * has no session to fork here, so it degrades to `compressed` and the result
 * says so (`strategy`) — the panel surfaces it instead of hiding the loss.
 *
 * The selected model is attempted once; failures are retained for the panel.
 * A manual retry reuses the failed turn's route and transcript. It does not
 * select a model again, rebuild parent context, or append another question.
 */
import type { Context, SidebarqaModelSelection } from '../context-types.ts'
import type { SidebarqaHistoryStrategy } from '../config.ts'
import { SidebarqaApiError, sidebarqaApi, type AnswerRequest, type ContextResult, type SidebarqaConfigView } from './api.ts'
import { currentModelOf } from './session-wire.ts'
import { answerSelection } from './answer-selection.ts'
import { hostDefaultModel } from './model-default.ts'
import { buildDirectFirstMessage, followUpTitle, topicFromQuote } from './injection.ts'
import { docQuoteLabel } from './doc-source.ts'
import { promptsOf } from '../prompt-locale.ts'
import { promptLocale } from './locales.ts'
import type { DirectRetry, PendingQuote, SidebarqaDirectThread, SidebarqaStore } from './store.ts'

/** One direct ask. */
export interface DirectAskInput {
  parentSessionId: string
  /** The thread to continue, or null to start a new one under the parent. */
  threadId: string | null
  /** The selection the question is about; null (or empty text) = a plain question. */
  quote: PendingQuote | null
  question: string
  /** Model picked in the panel for this ask. */
  modelOverride?: SidebarqaModelSelection
  /** Replay this thread's last failed turn, ignoring quote, question and modelOverride. */
  retry?: boolean
}

/**
 * Progress events for the panel, in order:
 * `thread` → `user` (except retries) → `attempt` → (`delta` | `reasoning-delta`)*.
 */
export type DirectAskEvent =
  | { type: 'thread'; threadId: string; title: string }
  | { type: 'user'; threadId: string; text: string }
  | { type: 'attempt'; threadId: string; attempt: number; model: string }
  | { type: 'delta'; threadId: string; text: string }
  | { type: 'reasoning-delta'; threadId: string; text: string }

/** Result of one direct ask. */
export interface DirectAskResult {
  threadId: string
  parentSessionId: string
  /** The effective context strategy for this ask, preserved across retries. */
  strategy: SidebarqaHistoryStrategy
  /** The parent context was incomplete (summary failed / route unavailable). */
  degraded: boolean
  /** @deprecated Direct answers no longer substitute routes. */
  modelFallback?: boolean
  /** @deprecated Direct answers no longer substitute routes. */
  acceptedSelection?: SidebarqaModelSelection
  /** Why the answer did not complete (it is still stored, partial text included). */
  failure?: string
}

/** The strategy a direct first turn can actually use. */
export function directContextStrategy(configured: SidebarqaHistoryStrategy | undefined): Exclude<SidebarqaHistoryStrategy, 'inherit'> {
  return configured === 'trim' ? 'trim' : 'compressed'
}

/** Fetch the parent context; a failing route degrades to "no context" rather than blocking the ask. */
async function parentContext(
  parentSessionId: string,
  strategy: Exclude<SidebarqaHistoryStrategy, 'inherit'>,
  signal?: AbortSignal,
): Promise<ContextResult> {
  try {
    return await sidebarqaApi.context({ mainSessionId: parentSessionId, strategy, locale: promptLocale() }, signal)
  } catch (error) {
    console.warn('[dsh-sidebar-qa] direct context unavailable, asking without it:', error)
    return { degraded: true, text: null, sourceSeq: -1, reason: error instanceof Error ? error.message : String(error) }
  }
}

// Stay comfortably below the host's 1 MiB body cap, including the complete
// JSON envelope and UTF-8 / JSON escaping, not just message character counts.
const MAX_REQUEST_BYTES = 900 * 1024
const MAX_TURN_CHARS = 48_000
const MAX_MESSAGES = 60

/** The size of one wire request, in UTF-8 bytes. */
function requestBytes(request: AnswerRequest): number {
  return new TextEncoder().encode(JSON.stringify(request)).byteLength
}

/**
 * Build a bounded wire-only window; never mutate the saved transcript.
 *
 * The first question and the newest turn are mandatory; older turns may be
 * omitted from the wire without changing the stored transcript.
 */
function answerRequest(
  route: SidebarqaModelSelection,
  locale: string,
  messages: AnswerRequest['messages'],
): AnswerRequest {
  const first = messages[0]
  const last = messages.at(-1)
  if (first === undefined || last === undefined) throw new Error('direct answer has no question')
  const middle = messages.slice(1, -1)
  const request = (window: AnswerRequest['messages']): AnswerRequest => ({
    provider: route.provider, model: route.model, reasoningEffort: route.reasoningEffort, messages: window, locale,
  })
  const mandatory = messages.length === 1 ? [first] : [first, last]
  if (requestBytes(request(mandatory)) > MAX_REQUEST_BYTES) throw new Error('direct answer request exceeds size limit')
  let window = messages.length === 1 ? mandatory : [first, ...middle, last]
  while (window.length > MAX_MESSAGES || requestBytes(request(window)) > MAX_REQUEST_BYTES) {
    // Remove the oldest intermediate user turn and its assistant response(s).
    // A leading assistant is the first question's response and may be dropped alone.
    let end = 2
    while (end < window.length - 1 && window[end]?.role === 'assistant') end++
    window = [first, ...window.slice(end)]
  }
  return request(window)
}

/** One turn is too long for the wire — rejected before anything else happens. */
function assertTurnSizes(messages: AnswerRequest['messages']): void {
  if (messages.some(message => message.text.length > MAX_TURN_CHARS)) {
    throw new Error('direct answer message exceeds 48000 characters')
  }
}

/** The store only retains retry metadata for a verified failed tail pair. */
export function canRetryDirect(thread: SidebarqaDirectThread | null | undefined): boolean {
  return thread?.retry !== undefined
}

// A double click or a second panel must not dispatch the same retry twice.
const activeRetries = new WeakSet<DirectRetry>()

/**
 * Run one direct ask and store the whole turn. Resolves once the answer has
 * ended (or failed) and been appended to the thread; rejects only before the
 * thread is touched (unknown thread / no usable model).
 */
export async function askDirect(
  ctx: Context,
  store: SidebarqaStore,
  config: SidebarqaConfigView,
  input: DirectAskInput,
  onEvent?: (event: DirectAskEvent) => void,
  signal?: AbortSignal,
): Promise<DirectAskResult> {
  const { parentSessionId, threadId, quote, question } = input
  const thread = threadId === null ? undefined : store.directThreadOf(threadId)
  if (threadId !== null && thread === undefined) throw new Error(`unknown direct thread ${threadId}`)
  const retry = input.retry ? thread?.retry : undefined
  if (input.retry && (!retry || thread?.parentSessionId !== parentSessionId)) {
    throw new Error('no retryable failed direct answer')
  }
  if (retry && activeRetries.has(retry)) throw new Error('direct answer retry already in progress')

  const locale = retry?.locale ?? promptLocale()
  const strategy = retry?.strategy ?? directContextStrategy(config.historyStrategy)
  let degraded = retry?.degraded ?? false
  let title = thread?.title ?? ''
  let userText = question
  if (!thread) {
    const prompts = promptsOf(locale)
    const label = quote === null
      ? ''
      : quote.doc !== undefined
        ? docQuoteLabel(quote.doc)
        : quote.role === 'user' ? prompts.quoteLabelUser : prompts.quoteLabelAgent
    const context = await parentContext(parentSessionId, strategy, signal)
    degraded = context.degraded
    userText = buildDirectFirstMessage(context.text, quote, question, label, locale)
    title = followUpTitle(topicFromQuote(quote?.text || question, prompts.fallbackTopic))
  }
  // On retry this already ends with the saved question, including the original
  // quote and background on the first turn. Never replay partial failures.
  const messages = (thread?.messages ?? [])
    .filter(message => message.role !== 'assistant' || message.failure === undefined)
    .map(({ role, text }) => ({ role, text }))
  if (!retry) messages.push({ role: 'user', text: userText })
  assertTurnSizes(messages)

  // Parent/default selection is only for an unpinned new ask or explicit
  // inheritance. An unavailable selected model is not an unpinned model.
  let selection: SidebarqaModelSelection | undefined = retry ?? input.modelOverride
  if (!selection) {
    const needsParent = config.answerModelSource === 'parent' || config.answerProvider === '' || config.answerModel === ''
    selection = answerSelection(config, needsParent ? currentModelOf(ctx, parentSessionId) : undefined, undefined)
      ?? await hostDefaultModel(ctx)
  }
  if (!selection) throw new Error('no answer model configured')
  const payload = answerRequest(selection, locale, messages)
  const id = thread?.id ?? store.createDirectThread(parentSessionId, title).id
  onEvent?.({ type: 'thread', threadId: id, title })
  if (!retry) {
    store.appendDirectMessages(id, [{ role: 'user', text: userText }])
    onEvent?.({ type: 'user', threadId: id, text: userText })
  }

  // ── stream (only the selected model) ────────────────────────────────────
  let text = ''
  let reasoning = ''
  let failure: string | undefined
  onEvent?.({ type: 'attempt', threadId: id, attempt: 1, model: `${selection.provider}/${selection.model}` })
  if (retry) activeRetries.add(retry)
  try {
    await sidebarqaApi.answer(
      payload,
      frame => {
        if (frame.type === 'delta') {
          text += frame.text
          onEvent?.({ type: 'delta', threadId: id, text: frame.text })
        } else if (frame.type === 'reasoning-delta') {
          reasoning += frame.text
          onEvent?.({ type: 'reasoning-delta', threadId: id, text: frame.text })
        } else if (frame.type === 'end' && frame.failure !== undefined) {
          failure = frame.failure
        }
      },
      signal,
    )
  } catch (error) {
    if (signal?.aborted) {
      failure = 'aborted'
    } else if (error instanceof SidebarqaApiError && ['forbidden', 'http', 'network', 'protocol'].includes(error.code)) {
      failure = error.code === 'forbidden' ? 'Answer request denied (403).'
        : error.code === 'http' ? 'Answer request rejected by the server.'
          : error.code === 'network' ? 'Answer request failed due to a network error.'
            : 'Answer response failed a protocol check.'
    } else {
      failure = (error instanceof Error ? error.message : String(error)) || 'error'
    }
  } finally {
    if (retry) activeRetries.delete(retry)
  }
  if (failure === undefined && text.trim() === '') failure = 'answer stream completed without answer text'
  const { provider, model, reasoningEffort } = payload
  store.appendDirectMessages(id, [{
    role: 'assistant', text,
    ...(reasoning === '' ? {} : { reasoning }),
    ...(failure === undefined ? {} : { failure }),
  }], {
    replaceFailure: retry,
    retry: failure === undefined ? undefined : { provider, model, reasoningEffort, locale, strategy, degraded },
  })
  return {
    threadId: id,
    parentSessionId,
    strategy,
    degraded,
    ...(failure === undefined ? {} : { failure }),
  }
}
