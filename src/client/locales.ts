/**
 * The plugin's zh/en copy dictionary and the module-level `t()` it resolves
 * through. ZERO imports by design: every pure module and every component may
 * read copy from here without dragging a dependency (and without tripping the
 * client-bundle purity gate).
 *
 * The active language follows the DSH locale service (`ctx.locale`, attached by
 * the client `apply()`): the Host-backed preference (`locale.preference` in
 * settings.yaml) wins over the browser language, exactly like every first-party
 * DSH surface. Without the service — a build without the locale plugin, or a
 * unit test — `activeLocaleId()` degrades to `navigator.language`, then `'en'`.
 *
 * `zh` is the key-set source of truth; `en` is typed as `Record<CopyKey, string>`,
 * so a missing translation is a COMPILE error, and `tests/locales.spec.ts`
 * additionally pins key parity and rejects empty values at runtime.
 *
 * This dictionary holds UI copy only. Model-facing prompt text lives in
 * `src/prompt-locale.ts` — it is protocol (markers the prompts name and the
 * transcript parser reads back), not translatable chrome, and must never be
 * mixed in here.
 */

/** Namespace this plugin's dictionaries register under in the DSH locale
 *  registry. Not `sidebar`: DSH's own ui-sidebar already owns that one. */
export const LOCALE_NS = 'sidebarQa'

/** Chinese copy — the key-set source of truth. */
export const zh = {
  // ── Shared vocabulary ─────────────────────────────────────────────────────
  commonCancel: '取消',
  commonRetry: '重试',
  commonRemove: '移除',
  commonLoading: '加载中…',
  commonCopy: '复制',
  commonCopied: '已复制',
  commonDefault: '默认',
  /** Markdown chrome: the footnote-section heading (MarkdownText `labels.footnotes`). */
  mdFootnotes: '脚注',

  // ── 追问 tab (AskPanel) + the selection popover ───────────────────────────
  askTabTitle: '追问',
  askPopoverButton: '提问',
  gptTitle: '在 ChatGPT 独立窗口填入选文和最近 10 条消息，不自动发送',
  gptBusy: '正在填入 ChatGPT…',
  gptOccupied: 'ChatGPT 已有草稿，未覆盖',
  gptPermission: '未获 Mac 辅助功能权限，请手动粘贴',
  gptUnavailable: '未确认填入，请检查新窗口或手动粘贴',
  gptFailed: '未带入背景，可复制仅含选文的提问',
  gptCopy: '复制提问',
  gptClose: '关闭',
  askAddToConversation: '添加到对话',
  askNewAsk: '新追问',
  askQuoteHead: '引文',
  askNoQuoteHint: '未选择文本，可直接提问（仅不带引文）。',
  askEmptyHint: '划选对话文本后点击「提问」，或直接输入问题。',
  askPreparing: '准备追问会话…',
  askPreparingDirect: '准备直答…',
  askComposerPlaceholder: '继续追问…',
  askUpgrade: '转为侧边 Agent',
  askUpgradeHint: '带入近期问答和草稿，使用主对话模型。此分支不能切回直答。',
  askOpenAgent: '打开侧边 Agent',
  askSideHere: '从这条回复追问 Agent',
  askSideMore: '从这条回复另开分支',
  askSideTitle: '侧边追问',
  askUpgrading: '正在打开侧边 Agent…',
  askSideError: '无法打开侧边 Agent：{detail}',
  askSend: '发送',
  askGenerating: '生成中…',
  askReasoning: '思考过程',
  askReasoningActive: '思考中…',
  /** Native sidebar guide entry: what the 追问 capsule opens. */
  askGuideDesc: '划词直答，需要工具时一键转为侧边 Agent。',
  askSeedDivider: '↑ 上方为主对话历史',
  askSeedDividerMore: '↑ 上方为主对话历史，继续向上滚动加载',
  /** Direct channel: `inherit` needs a session to fork, so the first turn carried compressed background instead. */
  askDirectInheritUnavailable: '直答没有会话可继承，首条已按「压缩」带一段主对话背景。',
  askContextIncomplete: '部分上下文不可用，本次追问的上下文可能不完整。',
  /** Switcher row whose DSH session was archived: shown, labelled, not clickable. */
  askStaleArchived: '这条追问已在 DSH 中归档，无法再读取或继续。可在 DSH 的「已归档会话」里恢复，或从这里移除。',
  askStaleDeleted: '这条追问的会话已不存在（已删除）。可从这里移除。',
  askStaleRemoveTitle: '从追问面板移除（不影响 DSH 侧会话）',
  askStaleComposer: '该追问已无法继续',

  // ── 追问记录 tab (HistoryPanel) ───────────────────────────────────────────
  histTabTitle: '追问记录',
  histEmptyAll: '还没有追问记录。在对话中划选文本并点击「提问」即可生成。',
  histEmptyWorkspace: '当前工作区暂无追问记录。在对话中划选文本并点击「提问」即可生成。',
  histWorkspace: '当前工作区：{name}',
  histArchived: '已归档',
  histDeleted: '已删除',
  histRemoveTitle: '从追问记录移除（不影响 DSH 侧会话）',
  histExpand: '展开追问',
  histCollapse: '折叠追问',
  /** Native sidebar guide entry: what the 追问记录 capsule opens. */
  histGuideDesc: '按会话分层查看全部（含嵌套）追问。',

  // ── Model seat (ModelSelect + model-seat) ─────────────────────────────────
  modelFallbackLabel: '模型',
  modelTrigger: '模型：{label}',
  modelMenuLabel: '模型选择',
  modelCellModel: '模型',
  modelCellEffort: '推理强度',
  modelProviderDefault: '跟随提供方默认',
  modelLoadFailed: '加载失败',
  modelFailureDetail: '{name}：{message}',
  modelEmpty: '未加载到可用模型',
  modelNoEfforts: '当前模型没有可选的推理强度',
  modelInheritSeatHint: '全量继承沿用主对话模型（保前缀缓存），如需换模型请改用压缩/裁切',

  // ── History strategy (StrategySelect + the config row's options) ──────────
  strategyInherit: '全量继承',
  strategyCompressed: '压缩对话',
  strategyTrim: '机械裁切',
  strategyAria: '上下文策略：{label}',

  // ── Answer channel (ChannelSelect + the config row's options) ─────────────
  channelDirect: '直答',
  channelSession: '侧边 Agent',

  // ── Config panel (ConfigPanel + config-fields) ────────────────────────────
  // The DSH settings page the panel is mounted on (`settings-section.tsx`).
  cfgNavLabel: '追问',
  cfgSectionTitle: '追问面板',
  cfgSectionDesc: '追问使用的回答方式、模型、上下文压缩策略与预算，写入 sidebarqa 命名空间。',
  cfgLoading: '加载配置…',
  cfgCatalogInherit: '继承被追问会话',
  cfgAnswerChannelLabel: '默认回答方式',
  cfgAnswerChannelDesc: '直答不建会话；侧边 Agent 在右栏打开，保留草稿，确认后再发送。',
  cfgHistoryStrategyLabel: '直答上下文策略',
  cfgHistoryStrategyDesc: '直答使用压缩或机械裁切，旧的「全量继承」按压缩处理。侧边 Agent 只带裁切后的背景。',
  cfgTrimWindowLabel: '裁切保留条数',
  cfgTrimWindowDesc: '机械裁切模式保留的最近消息条数（1–256）',
  cfgAnswerSourceLabel: '直答模型来源',
  cfgAnswerSourceConfigured: '使用配置模型',
  cfgAnswerSourceParent: '继承主对话模型',
  cfgAnswerSourceDesc: '只影响直答。侧边 Agent 在创建时继承主对话模型和思考档位，之后可独立调整。',
  cfgAnswerProviderLabel: '回答模型渠道',
  cfgAnswerProviderDesc: '直答使用的渠道，不可用时不会切换到其他模型。',
  cfgAnswerModelLabel: '回答模型',
  cfgAnswerModelDesc: '直答使用的模型，随渠道切换。',
  cfgAnswerEffortLabel: '回答思考模式',
  cfgSummarizeProviderLabel: '摘要模型渠道',
  cfgSummarizeProviderDesc: '摘要渠道；空时继承主对话的完整模型和思考档位，忽略下方摘要模型/档位。标题尽力生成。',
  cfgSummarizeModelLabel: '摘要模型',
  cfgSummarizeModelDesc: '快速无思考模型的 id（随所选渠道切换）',
  cfgSummarizeEffortLabel: '摘要思考模式',
  cfgEffortDesc: 'Off 关闭思考；High / Max 逐级增强推理',

  // ── Context meter ─────────────────────────────────────────────────────────
  meterSystem: '系统提示词',
  meterTools: '工具',
  meterMessages: '对话消息',
  meterUsed: '上下文已用 {reading}',
  meterHeadline: '上下文已用',
  meterPanelLabel: '上下文占用',

  // ── Compact relative time (history rows) ──────────────────────────────────
  // en uses unit abbreviations, which sidesteps plural forms entirely and fits
  // the row chip better than "5 minutes" would.
  timeNow: '刚刚',
  timeMinutes: '{n}分钟',
  timeHours: '{n}小时',
  timeDays: '{n}天',
  timeMonths: '{n}个月',
  timeYears: '{n}年',

  // ── Error framing (localized prefix + the raw English detail) ─────────────
  errSaveFailed: '保存失败：{detail}',
  errSaveConflict: '保存失败：配置已在其他窗口被修改，请重试',
  errAskFailed: '追问失败：{detail}',
  /** One turn failed inside the transcript (the reason, not the whole panel). */
  askTurnFailed: '本轮回答失败：{detail}',
  errModelFailed: '模型加载失败：{detail}',
  /** Panel crash strip (`panel-boundary.tsx`) — contained, not fatal. */
  errPanelCrashed: '面板渲染出错：{detail}',
  panelCrashHint: '错误已就地隔离，标签页本身还在。可以重试，或切换一次会话再回来。',
}

/** Every copy key (the `zh` key set is authoritative). */
export type CopyKey = keyof typeof zh

/** English copy. The annotation makes a missing key a compile error. */
export const en: Record<CopyKey, string> = {
  commonCancel: 'Cancel',
  commonRetry: 'Retry',
  commonRemove: 'Remove',
  commonLoading: 'Loading…',
  commonCopy: 'Copy',
  commonCopied: 'Copied',
  commonDefault: 'Default',
  mdFootnotes: 'Footnotes',

  askTabTitle: 'Follow-up',
  askPopoverButton: 'Ask',
  gptTitle: 'Fill a new ChatGPT window with the selection and last 10 messages without sending',
  gptBusy: 'Filling ChatGPT…',
  gptOccupied: 'Existing ChatGPT draft left intact',
  gptPermission: 'Mac Accessibility unavailable. Paste manually.',
  gptUnavailable: 'Check the new window or paste manually',
  gptFailed: 'No context available. Copy the selection-only question.',
  gptCopy: 'Copy question',
  gptClose: 'Close',
  askAddToConversation: 'Add to chat',
  askNewAsk: 'New follow-up',
  askQuoteHead: 'Quote',
  askNoQuoteHint: 'No text selected — you can still ask without a quote.',
  askEmptyHint: 'Select text in the conversation and click "Ask", or just type a question.',
  askPreparing: 'Preparing the follow-up session…',
  askPreparingDirect: 'Preparing the answer…',
  askComposerPlaceholder: 'Ask a follow-up…',
  askUpgrade: 'Continue in side Agent',
  askUpgradeHint: 'Bring recent messages and the draft to the main model. This branch cannot switch back to Direct.',
  askOpenAgent: 'Open side Agent',
  askSideHere: 'Ask a side Agent about this reply',
  askSideMore: 'Start another branch from this reply',
  askSideTitle: 'Side follow-up',
  askUpgrading: 'Opening side Agent…',
  askSideError: 'Could not open side Agent: {detail}',
  askSend: 'Send',
  askGenerating: 'Generating…',
  askReasoning: 'Reasoning',
  askReasoningActive: 'Thinking…',
  askGuideDesc: 'Ask directly about a selection, then open a side Agent when you need tools.',
  askSeedDivider: '↑ Inherited main-conversation history',
  askSeedDividerMore: '↑ Inherited main-conversation history — scroll up to load more',
  askDirectInheritUnavailable: 'A direct answer has no conversation to inherit, so the first turn carried compressed background instead.',
  askContextIncomplete: 'Some context is unavailable. This follow-up may have incomplete context.',
  askStaleArchived: 'This follow-up is archived in DSH, so it can no longer be read or continued. Restore it from DSH\'s archived sessions, or remove it here.',
  askStaleDeleted: 'This follow-up session no longer exists (deleted). You can remove it here.',
  askStaleRemoveTitle: 'Remove from the follow-up panel (the DSH session itself is untouched)',
  askStaleComposer: 'This follow-up can no longer be continued',

  histTabTitle: 'Follow-ups',
  histEmptyAll: 'No follow-ups yet. Select text in a conversation and click "Ask" to create one.',
  histEmptyWorkspace: 'No follow-ups in this workspace yet. Select text in a conversation and click "Ask" to create one.',
  histWorkspace: 'Workspace: {name}',
  histArchived: 'Archived',
  histDeleted: 'Deleted',
  histRemoveTitle: 'Remove from the follow-up records (the DSH session itself is untouched)',
  histExpand: 'Expand follow-ups',
  histCollapse: 'Collapse follow-ups',
  histGuideDesc: 'Every follow-up (nested included), grouped by conversation.',

  modelFallbackLabel: 'Model',
  modelTrigger: 'Model: {label}',
  modelMenuLabel: 'Model selection',
  modelCellModel: 'Model',
  modelCellEffort: 'Reasoning effort',
  modelProviderDefault: 'Provider default',
  modelLoadFailed: 'failed to load',
  modelFailureDetail: '{name}: {message}',
  modelEmpty: 'No models available',
  modelNoEfforts: 'This model has no selectable reasoning effort',
  modelInheritSeatHint: 'Inherit keeps the main conversation’s model (that is what preserves the prefix cache); switch to Compressed or Trim to pick another model',

  strategyInherit: 'Inherit full history',
  strategyCompressed: 'Compressed',
  strategyTrim: 'Trim',
  strategyAria: 'Context strategy: {label}',

  channelDirect: 'Direct',
  channelSession: 'Side Agent',

  // The DSH settings page the panel is mounted on (`settings-section.tsx`).
  cfgNavLabel: 'Follow-up',
  cfgSectionTitle: 'Follow-up panel',
  cfgSectionDesc: 'The answer mode, model, context strategy and budgets follow-ups use, stored in the sidebarqa namespace.',
  cfgLoading: 'Loading settings…',
  cfgCatalogInherit: 'Inherit from the asked session',
  cfgAnswerChannelLabel: 'Default answer mode',
  cfgAnswerChannelDesc: 'Direct does not create a session. Side Agent opens a native tab with your unsent draft.',
  cfgHistoryStrategyLabel: 'Direct context strategy',
  cfgHistoryStrategyDesc: 'Direct compresses or trims context. Legacy Inherit uses compression. Side Agents only receive trimmed background.',
  cfgTrimWindowLabel: 'Trim window',
  cfgTrimWindowDesc: 'How many recent messages the trim strategy keeps verbatim (1–256)',
  cfgAnswerSourceLabel: 'Direct model source',
  cfgAnswerSourceConfigured: 'Use configured model',
  cfgAnswerSourceParent: 'Inherit parent model',
  cfgAnswerSourceDesc: 'Applies to Direct only. A side Agent copies the main model and reasoning effort once at creation.',
  cfgAnswerProviderLabel: 'Answer model provider',
  cfgAnswerProviderDesc: 'Provider for direct answers. Failures never trigger a switch to another model.',
  cfgAnswerModelLabel: 'Answer model',
  cfgAnswerModelDesc: 'Direct answer model for the selected provider.',
  cfgAnswerEffortLabel: 'Answer thinking mode',
  cfgSummarizeProviderLabel: 'Summary channel',
  cfgSummarizeProviderDesc: 'Summary channel; empty inherits the parent model and effort, ignoring the summary model/effort below. Titles are best-effort.',
  cfgSummarizeModelLabel: 'Summary model',
  cfgSummarizeModelDesc: 'Model id of the fast no-thinking model (follows the chosen channel)',
  cfgSummarizeEffortLabel: 'Summary thinking mode',
  cfgEffortDesc: 'Off disables thinking; High / Max deepen reasoning step by step',

  meterSystem: 'System prompt',
  meterTools: 'Tools',
  meterMessages: 'Messages',
  meterUsed: 'Context used {reading}',
  meterHeadline: 'Context used',
  meterPanelLabel: 'Context usage',

  timeNow: 'now',
  timeMinutes: '{n}m',
  timeHours: '{n}h',
  timeDays: '{n}d',
  timeMonths: '{n}mo',
  timeYears: '{n}y',

  errSaveFailed: 'Save failed: {detail}',
  errSaveConflict: 'Save failed: the settings were changed in another window — please retry',
  errAskFailed: 'Ask failed: {detail}',
  askTurnFailed: 'This turn failed: {detail}',
  errModelFailed: 'Model load failed: {detail}',
  errPanelCrashed: 'The panel failed to render: {detail}',
  panelCrashHint: 'The failure was contained in place — the tab itself is intact. Retry, or switch sessions and come back.',
}

/** The slice of the DSH locale service this module reads (structural). */
interface AttachedLocale {
  getSnapshot(): { active: string }
  subscribe(fn: () => void): () => void
}

/**
 * The attached DSH locale service, or undefined before `apply()` runs and after
 * disposal. This is the one deliberate module-level mutable in a package whose
 * rule is "no module-level singletons, use createXxx factories": `t()` is
 * called from 20+ modules and from pure functions that receive no context, so
 * the active language has to be ambient.
 */
let localeService: AttachedLocale | undefined

/**
 * Attach (or, with `undefined`, detach) the DSH locale service.
 * @param service - `ctx.locale`, or undefined to fall back to the browser language.
 */
export function attachLocale(service: AttachedLocale | undefined): void {
  localeService = service
}

/**
 * The active locale id.
 *
 * MUST return a stable primitive: it backs `useSyncExternalStore` through
 * `useLocaleRevision`, and returning a fresh object per call (e.g. the whole
 * `getSnapshot()`) would make React re-render forever.
 */
export function activeLocaleId(): string {
  const active = localeService?.getSnapshot().active
  if (active !== undefined && active !== '') return active
  const browser = typeof navigator !== 'undefined' ? navigator.language : undefined
  return browser === undefined || browser === '' ? 'en' : browser
}

/**
 * Subscribe to locale switches. Without an attached service the copy can never
 * change, so this is an inert disposer rather than an error.
 * @param fn - called after every locale change.
 * @returns the unsubscribe disposer.
 */
export function subscribeLocale(fn: () => void): () => void {
  return localeService?.subscribe(fn) ?? (() => {})
}

/** Whether the active locale is Chinese (the dictionary choice is binary). */
export function isZh(): boolean {
  return activeLocaleId().toLowerCase().startsWith('zh')
}

/**
 * The model-facing prompt locale for the active language — the wire value sent
 * to the host's context/title routes (see `src/prompt-locale.ts`).
 */
export function promptLocale(): 'zh' | 'en' {
  return isZh() ? 'zh' : 'en'
}

/**
 * Translate one copy key, interpolating `{name}` placeholders.
 * @param key - a key of the `zh` dictionary.
 * @param params - placeholder values, substituted by name.
 */
export function t(key: CopyKey, params?: Record<string, string | number>): string {
  const dict = isZh() ? zh : en
  let text: string = dict[key]
  if (params !== undefined) {
    for (const [name, value] of Object.entries(params)) {
      text = text.replaceAll(`{${name}}`, String(value))
    }
  }
  return text
}
