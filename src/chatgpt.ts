import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { requireString, SidebarqaError } from './wire.ts'

export type DraftStatus = 'filled' | 'occupied' | 'permission' | 'unavailable' | 'unsupported'
const helper = fileURLToPath(new URL('../src/chatgpt-draft.swift', import.meta.url))
let busy = false

/** Never accept a URL, selector, command or submit flag from a client. */
export async function fillChatGPT(payload: unknown): Promise<DraftStatus> {
  const id = requireString(payload, 'id')
  const draft = requireString(payload, 'draft')
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)
    || draft.length > 16_000 || draft.includes('\0')) {
    throw new SidebarqaError('bad-request', 'Invalid draft or window id')
  }
  if (process.platform !== 'darwin' || busy) return 'unavailable'
  busy = true
  try {
    return await new Promise<DraftStatus>(resolve => {
      const args = [helper, id]
      if ((payload as { desktop?: unknown }).desktop === true) args.push('--desktop')
      const proc = execFile('/usr/bin/swift', args, { timeout: 14_000, maxBuffer: 4096 }, (err, out) => {
        const status = out.trim()
        resolve(!err && (status === 'filled' || status === 'occupied' || status === 'permission' || status === 'unsupported') ? status : 'unavailable')
      })
      // A denied or missing helper can exit before consuming stdin.
      proc.stdin?.on('error', () => {}).end(draft)
    })
  } finally {
    busy = false
  }
}
