/**
 * Wire format of the streaming `/sidebarqa/api/answer` route — the 直答 channel.
 *
 * NDJSON over a chunked HTTP response: one {@link SidebarqaAnswerFrame} per
 * line, UTF-8, `\n`-terminated, flushed as produced. Shared by the host writer
 * (`src/direct-answer.ts`) and the client reader (`src/client/api.ts`) so the
 * two halves can never disagree on the shape. Zero imports: both bundles
 * (host ESM and browser CJS) carry this file.
 *
 * Unlike the JSON envelope of every other method (`{ok, value|error}`), a
 * streaming response commits to 200 + `application/x-ndjson` the moment the
 * request validated; everything that goes wrong AFTER that point — adapter
 * error, abort, exception inside the stream — is reported as the terminal
 * `end` frame's `failure`, never as a mid-stream HTTP error.
 */

/** Token accounting of one direct answer (structural mirror of the adapter's TokenUsage). */
export interface SidebarqaAnswerUsage {
  inputTokens?: number
  outputTokens?: number
  totalTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  reasoningTokens?: number
}

/**
 * The route that answered INSTEAD of the requested one.
 *
 * Set on the `start` frame when the requested route was not registered on this
 * host and an alternative (the main conversation's model) took over. The panel
 * shows it, so a silent substitution is visible instead of mysterious.
 */
export interface SidebarqaAnswerFallback {
  provider: string
  model: string
  reasoningEffort?: string
  /** Why the requested route was not used. */
  reason: string
}

/** One line of the answer stream. */
export type SidebarqaAnswerFrame =
  /** The stream opened; `model` is the `provider/model` that is answering. */
  | { type: 'start'; model: string; fallback?: SidebarqaAnswerFallback }
  /** One assistant text delta (concatenate in order). */
  | { type: 'delta'; text: string }
  /** One assistant reasoning delta, separate from answer text. */
  | { type: 'reasoning-delta'; text: string }
  /** Usage as reported by the adapter; may arrive more than once, the last one wins. */
  | { type: 'usage'; usage: SidebarqaAnswerUsage }
  /** Terminal frame, always the last line. `failure` is set when the answer did not complete. */
  | { type: 'end'; failure?: string }

/** The content-type the answer route serves. */
export const SIDEBARQA_ANSWER_CONTENT_TYPE = 'application/x-ndjson; charset=utf-8'

/** Serialize one frame as an NDJSON line (newline included). */
export function encodeAnswerFrame(frame: SidebarqaAnswerFrame): string {
  return `${JSON.stringify(frame)}\n`
}

/**
 * Parse one NDJSON line into a frame. Blank lines are undefined; anything that
 * is not a well-formed frame throws (the reader treats that as a protocol break).
 */
export function parseAnswerFrame(line: string): SidebarqaAnswerFrame | undefined {
  const trimmed = line.trim()
  if (trimmed === '') return undefined
  const raw = JSON.parse(trimmed) as unknown
  if (raw === null || typeof raw !== 'object') throw new Error('malformed answer frame')
  const record = raw as { type?: unknown; model?: unknown; text?: unknown; usage?: unknown; failure?: unknown; fallback?: unknown }
  switch (record.type) {
    case 'start': {
      const fallback = answerFallbackOf(record.fallback)
      return {
        type: 'start',
        model: typeof record.model === 'string' ? record.model : '',
        ...(fallback === undefined ? {} : { fallback }),
      }
    }
    case 'delta':
      return { type: 'delta', text: typeof record.text === 'string' ? record.text : '' }
    case 'reasoning-delta':
      return { type: 'reasoning-delta', text: typeof record.text === 'string' ? record.text : '' }
    case 'usage':
      return { type: 'usage', usage: normalizeAnswerUsage(record.usage) }
    case 'end':
      return { type: 'end', ...(typeof record.failure === 'string' && record.failure !== '' ? { failure: record.failure } : {}) }
    default:
      throw new Error(`unknown answer frame type ${JSON.stringify(record.type)}`)
  }
}

/**
 * Read the fallback note of a `start` frame. A malformed or partial note is
 * DROPPED (the frame stays valid): the note is an explanation, never a
 * reason to break the answer stream.
 */
function answerFallbackOf(raw: unknown): SidebarqaAnswerFallback | undefined {
  if (raw === null || typeof raw !== 'object') return undefined
  const record = raw as { provider?: unknown; model?: unknown; reasoningEffort?: unknown; reason?: unknown }
  if (typeof record.provider !== 'string' || record.provider === '') return undefined
  if (typeof record.model !== 'string' || record.model === '') return undefined
  return {
    provider: record.provider,
    model: record.model,
    ...(typeof record.reasoningEffort === 'string' && record.reasoningEffort !== '' ? { reasoningEffort: record.reasoningEffort } : {}),
    reason: typeof record.reason === 'string' ? record.reason : '',
  }
}

/** Keep only the numeric token counters of an untrusted usage object. */
export function normalizeAnswerUsage(raw: unknown): SidebarqaAnswerUsage {
  if (raw === null || typeof raw !== 'object') return {}
  const record = raw as Record<string, unknown>
  const out: SidebarqaAnswerUsage = {}
  for (const key of ['inputTokens', 'outputTokens', 'totalTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens'] as const) {
    const value = record[key]
    if (typeof value === 'number' && Number.isFinite(value)) out[key] = value
  }
  return out
}

/**
 * Split a decode buffer into the complete lines it holds plus the unterminated
 * remainder. The reader feeds the remainder back with the next chunk.
 */
export function splitAnswerLines(buffer: string): { lines: string[]; rest: string } {
  const lines: string[] = []
  let start = 0
  for (;;) {
    const index = buffer.indexOf('\n', start)
    if (index === -1) break
    lines.push(buffer.slice(start, index))
    start = index + 1
  }
  return { lines, rest: buffer.slice(start) }
}
