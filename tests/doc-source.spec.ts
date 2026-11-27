import { describe, expect, it } from 'vitest'
import {
  docHeaderPath,
  docInsertHeader,
  docInsertText,
  docQuoteLabel,
  linesOfSelection,
  matchDocTab,
} from '../src/client/doc-source.ts'
import type { SidebarqaBetterSidebarPathTab } from '../src/context-types.ts'

describe('matchDocTab', () => {
  const tabs: readonly SidebarqaBetterSidebarPathTab[] = [
    { sessionId: 's1', scopeSessionId: 's1', cwd: '/w/a', id: 'tab-1', path: '/w/a/one.ts', title: 'one.ts' },
    { sessionId: 's2', scopeSessionId: 's2', cwd: undefined, id: 'tab-1', path: '/w/b/two.ts', title: 'two.ts' },
    { sessionId: 's1', scopeSessionId: 's1', cwd: '/w/a', id: 'tab-2', path: '/w/a/keep.md', title: 'keep.md' },
  ]

  it('prefers the row whose seat session equals the current session', () => {
    expect(matchDocTab('tab-1', tabs, 's1')?.path).toBe('/w/a/one.ts')
    expect(matchDocTab('tab-1', tabs, 's2')?.path).toBe('/w/b/two.ts')
  })

  it('falls back to the first match when no seat matches', () => {
    expect(matchDocTab('tab-1', tabs, 's9')?.path).toBe('/w/a/one.ts')
  })

  it('returns null for an unknown tab id', () => {
    expect(matchDocTab('tab-9', tabs, 's1')).toBeNull()
  })
})

describe('docHeaderPath', () => {
  it('strips the cwd prefix into a workspace-relative path', () => {
    expect(docHeaderPath({ path: '/w/a/src/x.ts', cwd: '/w/a' })).toBe('src/x.ts')
    expect(docHeaderPath({ path: '/w/a/src/x.ts', cwd: '/w/a/' })).toBe('src/x.ts')
  })

  it('keeps paths outside the cwd absolute', () => {
    expect(docHeaderPath({ path: '/elsewhere/x.ts', cwd: '/w/a' })).toBe('/elsewhere/x.ts')
  })

  it('passes through when cwd is unknown', () => {
    expect(docHeaderPath({ path: '/w/a/src/x.ts' })).toBe('/w/a/src/x.ts')
  })

  it('strips a file:// prefix', () => {
    expect(docHeaderPath({ path: 'file:///w/a/x.ts' })).toBe('/w/a/x.ts')
  })
})

describe('docQuoteLabel', () => {
  it('renders the bare name without lines', () => {
    expect(docQuoteLabel({ path: '/w/a/src/one.ts', cwd: '/w/a' })).toBe('one.ts')
  })

  it('renders a single-line label', () => {
    expect(docQuoteLabel({ path: '/w/a/one.ts', startLine: 12, endLine: 12 })).toBe('one.ts L12')
  })

  it('renders a range label', () => {
    expect(docQuoteLabel({ path: '/w/a/one.ts', startLine: 12, endLine: 15 })).toBe('one.ts L12-15')
  })
})

describe('docInsertHeader / docInsertText', () => {
  it('renders the better-sidebar insert header shapes', () => {
    expect(docInsertHeader({ path: '/w/a/src/one.ts', cwd: '/w/a' })).toBe('src/one.ts')
    expect(docInsertHeader({ path: '/w/a/one.ts', cwd: '/w/a', startLine: 12, endLine: 12 })).toBe('one.ts:12')
    expect(docInsertHeader({ path: '/w/a/one.ts', cwd: '/w/a', startLine: 12, endLine: 15 })).toBe('one.ts:12-15')
  })

  it('heads the insert text with the header line', () => {
    expect(docInsertText({ path: '/w/a/one.ts', cwd: '/w/a', startLine: 3, endLine: 4 }, 'body')).toBe('one.ts:3-4\nbody')
    expect(docInsertText({ path: '/w/a/one.ts', cwd: '/w/a' }, 'body')).toBe('one.ts\nbody')
  })
})

describe('linesOfSelection', () => {
  const source = ['alpha', 'beta', 'gamma', 'delta'].join('\n')

  it('maps a single-line selection', () => {
    expect(linesOfSelection(source, 'gamma')).toEqual({ start: 3, end: 3 })
  })

  it('maps a multi-line selection across the newline boundary', () => {
    expect(linesOfSelection(source, 'beta\ngamma')).toEqual({ start: 2, end: 3 })
  })

  it('strips one trailing newline from a block selection', () => {
    expect(linesOfSelection(source, 'beta\ngamma\n')).toEqual({ start: 2, end: 3 })
  })

  it('returns null when the text does not occur', () => {
    expect(linesOfSelection(source, 'omega')).toBeNull()
  })

  it('returns null when the text occurs more than once', () => {
    expect(linesOfSelection(`${source}\n${source}`, 'gamma')).toBeNull()
  })

  it('returns null for an empty selection', () => {
    expect(linesOfSelection(source, '')).toBeNull()
    expect(linesOfSelection(source, '\n')).toBeNull()
  })
})
