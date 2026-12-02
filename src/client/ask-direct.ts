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
 * Model fallback mirrors the session channel: when the configured answer model
 * fails outright on the first attempt and the user did not pick a model, the
 * parent session's model gets one retry.
 */
import type { Context, SidebarqaModelSelection } from '../context-types.ts'
import type { SidebarqaHistoryStrategy } from '../config.ts'
import { SidebarqaApiError, sidebarqaApi, type AnswerRequest, type ContextResult, type SidebarqaConfigView } from './api.ts'
import { currentModelOf } from './session-wire.ts'
import { answerSelection } from './answer-selection.ts'
import { buildDirectFirstMessage, followUpTitle, topicFromQuote } from './injection.ts'
import { docQuoteLabel } from './doc-source.ts'
import { promptsOf } from '../prompt-locale.ts'
import { promptLocale } from './locales.ts'
import type { PendingQuote, SidebarqaStore } from './store.ts'

/** One direct ask. */
export interface DirectAskInput {
  parentSessionId: string
  /** The thread to continue, or null to start a new one under the parent. */
  threadId: string | null
  /** The selection the question is about; null (or empty text) = a plain question. */
  quote: PendingQuote | null
  question: string
  /** Model picked in the panel for this ask (disables the parent-model fallback). */
  modelOverride?: SidebarqaModelSelection
}

/**
 * Progress events for the panel, in order:
 * `thread` → `user` → `attempt` → (`delta` | `reasoning-delta`)*.
 * A second `attempt` signals fallback and resets both live text and reasoning;
 * fallback is permitted only before either channel has produced output.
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
  /** The strategy the first turn's context was built with (a continuing thread reports 'compressed'). */
  strategy: SidebarqaHistoryStrategy
  /** The parent context was incomplete (summary failed / route unavailable). */
  degraded: boolean
  /** The configured answer model was replaced by the parent's. */
  modelFallback?: boolean
  /** The selection the answer actually ran on (for the fallback note). */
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

/** Build a bounded wire-only window; never mutate the saved transcript. */
function answerRequest(selection: SidebarqaModelSelection, locale: string, messages: AnswerRequest['messages']): AnswerRequest {
  if (messages.some(message => message.text.length > MAX_TURN_CHARS)) {
    throw new Error('direct answer message exceeds 48000 characters')
  }
  const first = messages[0]
  const last = messages.at(-1)
  if (first === undefined || last === undefined) throw new Error('direct answer has no question')
  const middle = messages.slice(1, -1)
  const request = (window: AnswerRequest['messages']): AnswerRequest => ({
    provider: selection.provider, model: selection.model, reasoningEffort: selection.reasoningEffort, messages: window, locale,
  })
  const size = (value: AnswerRequest) => new TextEncoder().encode(JSON.stringify(value)).byteLength
  const mandatory = messages.length === 1 ? [first] : [first, last]
  if (size(request(mandatory)) > MAX_REQUEST_BYTES) throw new Error('direct answer request exceeds size limit')
  let window = messages.length === 1 ? mandatory : [first, ...middle, last]
  while (window.length > MAX_MESSAGES || size(request(window)) > MAX_REQUEST_BYTES) {
    // Remove the oldest intermediate user turn and its assistant response(s).
    // A leading assistant is the first question's response and may be dropped alone.
    let end = 2
    while (end < window.length - 1 && window[end]?.role === 'assistant') end++
    window = [first, ...window.slice(end)]
  }
  return request(window)
}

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
  const locale = promptLocale()
  const prompts = promptsOf(locale)
  const label = quote === null
    ? ''
    : quote.doc !== undefined
      ? docQuoteLabel(quote.doc)
      : quote.role === 'user' ? prompts.quoteLabelUser : prompts.quoteLabelAgent

  let selection = answerSelection(config,
    config.answerModelSource === 'parent' && input.modelOverride === undefined ? currentModelOf(ctx, parentSessionId) : undefined,
    input.modelOverride)
  if (selection.provider === '' || selection.model === '') {
    throw new Error('no answer model configured')
  }

  // ── thread + user turn ───────────────────────────────────────────────────
  let id: string
  let userText: string
  let strategy: SidebarqaHistoryStrategy
  let degraded = false
  let title = ''
  let previous: AnswerRequest['messages'] = []
  if (threadId === null) {
    strategy = directContextStrategy(config.historyStrategy)
    const context = await parentContext(parentSessionId, strategy, signal)
    degraded = context.degraded
    userText = buildDirectFirstMessage(context.text, quote, question, label, locale)
    title = followUpTitle(topicFromQuote(quote?.text || question, prompts.fallbackTopic))
    id = ''
  } else {
    const thread = store.directThreadOf(threadId)
    if (thread === undefined) throw new Error(`unknown direct thread ${threadId}`)
    strategy = directContextStrategy(config.historyStrategy)
    userText = question
    id = thread.id
    previous = thread.messages.filter(message => message.role !== 'assistant' || message.failure === undefined)
      .map(({ role, text }) => ({ role, text }))
  }
  const messages: AnswerRequest['messages'] = [...previous, { role: 'user', text: userText }]
  let payload = answerRequest(selection, locale, messages)
  if (threadId === null) id = store.createDirectThread(parentSessionId, title).id
  onEvent?.({ type: 'thread', threadId: id, title: store.directThreadOf(id)?.title ?? '' })
  store.appendDirectMessages(id, [{ role: 'user', text: userText }])
  onEvent?.({ type: 'user', threadId: id, text: userText })

  // ── stream (one parent-model retry on outright failure) ──────────────────
  let text = ''
  let reasoning = ''
  let failure: string | undefined
  let modelFallback = false
  for (let attempt = 1; ; attempt += 1) {
    text = ''
    reasoning = ''
    failure = undefined
    let routeFailure = false
    onEvent?.({ type: 'attempt', threadId: id, attempt, model: `${selection.provider}/${selection.model}` })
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
        routeFailure = true
        failure = error.code === 'forbidden' ? 'Answer request denied (403).'
          : error.code === 'http' ? 'Answer request rejected by the server.'
            : error.code === 'network' ? 'Answer request failed due to a network error.'
              : 'Answer response failed a protocol check.'
      } else {
        failure = error instanceof Error ? error.message : String(error)
      }
    }
    if (failure === undefined && text.trim() === '') failure = 'answer stream completed without answer text'
    if (failure === undefined) break
    const parent = currentModelOf(ctx, parentSessionId)
    if (attempt === 1 && !routeFailure && text.trim() === '' && reasoning === '' && input.modelOverride === undefined && config.answerModelSource !== 'parent' && !signal?.aborted
      && parent !== undefined && (parent.provider !== selection.provider || parent.model !== selection.model)) {
      console.warn('[dsh-sidebar-qa] direct answer model failed, retrying with the parent model')
      try {
        payload = answerRequest(parent, locale, messages)
      } catch (error) {
        failure = error instanceof Error ? error.message : String(error)
        break
      }
      selection = { ...parent }
      modelFallback = true
      continue
    }
    break
  }
  store.appendDirectMessages(id, [{ role: 'assistant', text, ...(reasoning === '' ? {} : { reasoning }), ...(failure === undefined ? {} : { failure }) }])
  return {
    threadId: id,
    parentSessionId,
    strategy,
    degraded,
    ...(modelFallback ? { modelFallback, acceptedSelection: selection } : {}),
    ...(failure === undefined ? {} : { failure }),
  }
}
