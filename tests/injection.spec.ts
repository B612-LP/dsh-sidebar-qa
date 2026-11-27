import { QUESTION_LABELS } from '../src/prompt-locale.ts'
import { describe, expect, it } from 'vitest'
import {
  boundText,
  buildFirstMessage,
  buildQuotedContext,
  escapeXml,
  FOLLOWUP_INTRO,
  followUpIntro,
  followUpTitle,
  parseUserMessage,
  sanitizeText,
  topicFromQuote,
  unescapeXml,
} from '../src/client/injection.ts'

describe('escapeXml', () => {
  it('escapes the five special characters', () => {
    expect(escapeXml('a<b>&c"d\'e')).toBe('a&lt;b&gt;&amp;c&quot;d&apos;e')
  })
})

describe('sanitizeText', () => {
  it('strips control characters and NUL', () => {
    expect(sanitizeText('a\u0000b\u001fc\u007fd')).toBe('abcd')
  })
})

describe('boundText', () => {
  it('bounds and ellipsizes', () => {
    expect(boundText('1234567890', 5)).toBe('12345…')
  })
  it('passes through short text', () => {
    expect(boundText('abc', 5)).toBe('abc')
  })
})

describe('buildQuotedContext', () => {
  it('emits escaped attributes and body', () => {
    const out = buildQuotedContext({ text: 'x<y', role: 'assistant', messageId: 'm1' }, 'Agent 回复')
    expect(out).toContain('source="agent-history"')
    expect(out).toContain('message_id="m1"')
    expect(out).toContain('role="assistant"')
    expect(out).toContain('x&lt;y')
  })
  it('omits selection offsets without messageId', () => {
    const out = buildQuotedContext({ text: 'hello' }, 'Agent 回复')
    expect(out).not.toContain('selection_start')
    expect(out).not.toContain('selection_end')
  })
})

describe('buildQuotedContext (doc)', () => {
  it('emits source="doc" with the relative path and line range', () => {
    const out = buildQuotedContext(
      { text: 'const x = 1', doc: { path: '/w/a/src/one.ts', cwd: '/w/a', startLine: 12, endLine: 15 } },
      'one.ts L12-15',
    )
    expect(out).toContain('source="doc"')
    expect(out).toContain('path="src/one.ts"')
    expect(out).toContain('line_start="12"')
    expect(out).toContain('line_end="15"')
    expect(out).not.toContain('message_id')
    expect(out).not.toContain('role=')
    expect(out).toContain('const x = 1')
  })

  it('omits line_end when it equals line_start, and both when unknown', () => {
    const single = buildQuotedContext({ text: 'a', doc: { path: '/p.ts', startLine: 3, endLine: 3 } }, 'p.ts L3')
    expect(single).toContain('line_start="3"')
    expect(single).not.toContain('line_end')
    const none = buildQuotedContext({ text: 'a', doc: { path: '/p.ts' } }, 'p.ts')
    expect(none).not.toContain('line_start')
    expect(none).not.toContain('line_end')
  })

  it('escapes the path and the body', () => {
    const out = buildQuotedContext({ text: 'a<b', doc: { path: '/w/a"q"/x.ts', cwd: '/w/a"q"' } }, 'x.ts')
    expect(out).toContain('path="x.ts"') // cwd prefix stripped despite the quote
    expect(out).not.toContain('/w/a"q"')
    expect(out).toContain('a&lt;b')
  })

  it('round-trips through parseUserMessage', () => {
    const first = buildFirstMessage(
      null,
      { text: 'gamma', doc: { path: '/w/a/src/one.ts', cwd: '/w/a', startLine: 3 } },
      '这是什么',
      'one.ts L3',
    )
    const parsed = parseUserMessage(first)
    expect(parsed.quote).toBe('gamma')
    expect(parsed.question).toBe('这是什么')
  })
})

describe('buildFirstMessage', () => {
  it('prepends the governing intro at the very start', () => {
    const out = buildFirstMessage('摘要', { text: '引文' }, '问题', 'Agent 回复')
    expect(out.startsWith(FOLLOWUP_INTRO)).toBe(true)
  })
  it('includes summary + quote + question after the intro', () => {
    const out = buildFirstMessage('摘要', { text: '引文' }, '问题', 'Agent 回复')
    expect(out).toContain('【主对话上下文】')
    expect(out).toContain('摘要')
    expect(out).toContain('<quoted_context')
    expect(out).toContain('问题：问题')
  })
  it('skips summary when null (intro still leads)', () => {
    const out = buildFirstMessage(null, { text: '引文' }, '问题', 'Agent 回复')
    expect(out.startsWith(FOLLOWUP_INTRO)).toBe(true)
    expect(out).not.toContain('【主对话上下文】')
  })
})

describe('topicFromQuote', () => {
  it('uses the first non-blank line', () => {
    expect(topicFromQuote('  你好世界\n更多')).toBe('你好世界')
  })
  it('bounds long CJK topics at the CJK budget', () => {
    expect(topicFromQuote('一二三四五六七八九十十一十二十三')).toBe('一二三四五六七八九十十一…')
  })
  it('gives non-CJK text a wider budget (a Latin script says less per char)', () => {
    // 16 chars used to be cut at 12; the budget follows the TEXT's script.
    expect(topicFromQuote('abcdefghijklmnop')).toBe('abcdefghijklmnop')
    expect(topicFromQuote('a'.repeat(30))).toBe(`${'a'.repeat(24)}…`)
  })
  it('falls back to 追问 on blank (the default keeps pre-i18n callers stable)', () => {
    expect(topicFromQuote('   \n  ')).toBe('追问')
  })
  it('takes the fallback subject from the caller (the locale supplies it)', () => {
    expect(topicFromQuote('   \n  ', 'Follow-up')).toBe('Follow-up')
  })
})

describe('followUpTitle', () => {
  it('prefixes the subject with the emoji alone', () => {
    // The emoji marks a follow-up session on its own, so the title carries no
    // translatable word — a language switch can never leave the session list
    // with mixed-language prefixes.
    expect(followUpTitle('主题')).toBe('❓主题')
    expect(followUpTitle('Prefix cache')).toBe('❓Prefix cache')
  })
})

describe('unescapeXml', () => {
  it('reverses escapeXml', () => {
    expect(unescapeXml('a&lt;b&gt;&amp;c&quot;d&apos;e')).toBe('a<b>&c"d\'e')
  })
})

describe('parseUserMessage', () => {
  it('round-trips a first message: quote is ONLY the selected text', () => {
    const selected = 'effects/coeffects 恰好对应…coeffect 像信念：…'
    const message = buildFirstMessage('【背景】…\n【近期对话】用户：…\n助手：…', { text: selected }, '我的问题', 'Agent 回复')
    const { quote, question } = parseUserMessage(message)
    expect(quote).toBe(selected)
    expect(question).toBe('我的问题')
    expect(quote).not.toContain('【主对话上下文】')
    expect(quote).not.toContain('用户：')
    expect(quote).not.toContain('这是一次「侧边栏追问」')
  })

  it('does not let the bare <quoted_context> mention in the intro match', () => {
    // FOLLOWUP_INTRO contains the literal "见 <quoted_context> 块"; the real
    // block always carries attributes. The parse must anchor on the real block.
    expect(FOLLOWUP_INTRO).toContain('<quoted_context>')
    const message = buildFirstMessage(null, { text: '选中文本' }, '问', 'Agent 回复')
    const { quote } = parseUserMessage(message)
    expect(quote).toBe('选中文本')
  })

  it('returns the whole text as the question when there is no quote', () => {
    expect(parseUserMessage('直接问一句')).toEqual({ quote: null, question: '直接问一句' })
  })
})

describe('the en bundle', () => {
  it('builds the whole first message from the en prompts', () => {
    const out = buildFirstMessage('summary', { text: 'quoted' }, 'my question', 'agent reply', 'en')
    expect(out.startsWith(followUpIntro('en'))).toBe(true)
    expect(out).toContain('[Main conversation context]')
    expect(out).toContain('Question: my question')
    expect(out).not.toContain('【主对话上下文】')
    expect(out).not.toContain('问题：')
  })

  it('round-trips through the parser', () => {
    const out = buildFirstMessage('summary', { text: 'quoted text' }, 'my question', 'agent reply', 'en')
    expect(parseUserMessage(out)).toEqual({ quote: 'quoted text', question: 'my question' })
  })

  it('keeps zh output byte-identical when no locale is passed', () => {
    const withDefault = buildFirstMessage('摘要', { text: '引文' }, '问题', 'Agent 回复')
    const explicit = buildFirstMessage('摘要', { text: '引文' }, '问题', 'Agent 回复', 'zh')
    expect(withDefault).toBe(explicit)
  })
})

describe('the persisted question marker', () => {
  it('still parses a message written before the en marker existed', () => {
    // These messages live in the DSH session log forever: a follow-up asked
    // under zh must keep rendering correctly after the user switches to en.
    const legacy = buildFirstMessage(null, { text: '引文' }, '旧问题', 'Agent 回复', 'zh')
    expect(parseUserMessage(legacy).question).toBe('旧问题')
  })

  it('parses every marker the plugin has ever emitted', () => {
    for (const label of QUESTION_LABELS) {
      expect(parseUserMessage(`${label}the question`).question).toBe('the question')
    }
  })

  it('leaves an unlabeled message untouched', () => {
    expect(parseUserMessage('just a question').question).toBe('just a question')
  })
})
