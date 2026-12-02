/**
 * Wire helpers for the /sidebarqa JSON API: bounded body reading, response
 * writing, and the shared error envelope. Every API method returns
 * `{ok: true, value}` on success and `{ok: false, error: {code, message}}`
 * (HTTP 4xx/5xx matching the code) on failure.
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { SIDEBARQA_ANSWER_CONTENT_TYPE } from './answer-frames.ts'

/** Machine-readable error codes of the sidebarqa API. */
export type SidebarqaErrorCode =
  | 'bad-request'
  | 'not-found'
  | 'forbidden'
  | 'method-error'
  | 'settings-rejected'
  | 'settings-conflict'
  | 'internal'

/** One API failure with its wire code and HTTP status. */
export class SidebarqaError extends Error {
  constructor(
    readonly code: SidebarqaErrorCode,
    message: string,
    readonly status = 400,
  ) {
    super(message)
  }
}

/** Body size bound of one JSON request (defense against unbounded reads). */
const MAX_BODY_BYTES = 1 << 20

/** Read and parse the JSON request body (bounded; malformed → bad-request). */
export async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
    total += buffer.length
    if (total > MAX_BODY_BYTES) {
      throw new SidebarqaError('bad-request', 'request body too large')
    }
    chunks.push(buffer)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  if (text.trim() === '') return {}
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new SidebarqaError('bad-request', 'request body is not valid JSON')
  }
}

/** Write a JSON response with the given status. */
export function writeJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(payload)
}

/** Write the success envelope. */
export function writeOk(res: ServerResponse, value: unknown): void {
  writeJson(res, 200, { ok: true, value })
}

/** Write the failure envelope for any thrown value (unknown → internal 500). */
export function writeError(res: ServerResponse, error: unknown): void {
  if (error instanceof SidebarqaError) {
    writeJson(res, error.status, { ok: false, error: { code: error.code, message: error.message } })
    return
  }
  const message = error instanceof Error ? error.message : String(error)
  writeJson(res, 500, { ok: false, error: { code: 'internal', message } })
}

/**
 * Switch a response to the NDJSON streaming contract (the answer route): the
 * status and content-type are committed here and cannot change afterwards, so
 * callers validate everything they can BEFORE calling this.
 */
export function beginNdjson(res: ServerResponse): void {
  res.writeHead(200, {
    'content-type': SIDEBARQA_ANSWER_CONTENT_TYPE,
    'cache-control': 'no-store',
    // Reverse proxies (nginx) must not buffer a streaming answer.
    'x-accel-buffering': 'no',
  })
}

/**
 * Write one NDJSON line with backpressure: resolves when the socket accepted
 * the line (immediately, or on the next `drain`). Returns false when the
 * response is already ended/closed so the caller can stop producing.
 */
export function writeNdjsonLine(res: ServerResponse, line: string): Promise<boolean> {
  if (res.writableEnded || res.destroyed) return Promise.resolve(false)
  if (res.write(line)) return Promise.resolve(true)
  return new Promise<boolean>((resolve) => {
    const settle = (ok: boolean) => {
      res.off('drain', onDrain)
      res.off('close', onClose)
      res.off('error', onClose)
      resolve(ok)
    }
    const onDrain = () => settle(!res.writableEnded && !res.destroyed)
    const onClose = () => settle(false)
    res.once('drain', onDrain)
    res.once('close', onClose)
    res.once('error', onClose)
  })
}

/** Narrow an unknown payload value to a string, else throw bad-request. */
export function requireString(payload: unknown, key: string): string {
  const record = payload as Record<string, unknown> | null
  const value = record?.[key]
  if (typeof value !== 'string' || value === '') {
    throw new SidebarqaError('bad-request', `missing or invalid "${key}"`)
  }
  return value
}
