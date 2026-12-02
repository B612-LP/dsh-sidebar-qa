/**
 * The AskPanel's answer-channel selector: 直答 (direct) / 会话 (session), in
 * the same chip chrome as {@link StrategySelect} (the host composer's
 * access-mode control) so the composer row reads as one DSH-style control set.
 *
 * Shown only while starting a new ask; a thread already under way IS one
 * channel or the other, so the chip hides in conversation mode like the
 * strategy chip does.
 */
import { useState, type ReactNode } from 'react'
import { Menu, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives'
import type { SidebarqaAnswerChannel } from '../config.ts'
import { answerChannelOptions } from './config-fields.ts'
import { iconOf } from './host-primitives.ts'
import { Glyph } from './primitives.ts'
import { t } from './locales.ts'
import css from './ask-panel.module.css'

/** The chip's chevron (see StrategySelect for the rename-tolerant lookup). */
const ChevronDown = iconOf('IconChevronDownOutline', 14)

/** Join truthy class names (no clsx dependency in this package). */
function cx(...names: Array<string | false | null | undefined>): string {
  return names.filter(Boolean).join(' ')
}

/* Channel glyphs (16 viewBox, currentColor; same stroke weight as the
   strategy set so the chips read as one family). */

/** direct: a bolt — one bare model call, no agent loop. */
function DirectGlyph(): ReactNode {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path d="M9.2 2.2L4.6 9H7.4L6.8 13.8L11.4 7H8.6L9.2 2.2Z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
    </svg>
  )
}

/** session: a speech bubble — a real conversation with its own agent. */
function SessionGlyph(): ReactNode {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path d="M3 4.5A1.5 1.5 0 0 1 4.5 3H11.5A1.5 1.5 0 0 1 13 4.5V9.5A1.5 1.5 0 0 1 11.5 11H7L4 13.5V11A1.5 1.5 0 0 1 3 9.5V4.5Z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
    </svg>
  )
}

/** Glyph for one channel value (the chip's leading icon). */
function channelGlyph(value: SidebarqaAnswerChannel): ReactNode {
  return value === 'direct' ? <DirectGlyph /> : <SessionGlyph />
}

export interface ChannelSelectProps {
  value: SidebarqaAnswerChannel
  onChange: (value: SidebarqaAnswerChannel) => void
  disabled?: boolean
}

/**
 * The channel chip: current channel glyph + label + chevron, opening an
 * anchored dropdown (side top — the composer row sits at the panel bottom).
 */
export function ChannelSelect({ value, onChange, disabled = false }: ChannelSelectProps) {
  const [open, setOpen] = useState(false)
  // Resolved per render: the labels follow the active DSH language.
  const options = answerChannelOptions()
  const current = options.find(option => option.value === value) ?? options[0]!

  const items: MenuEntry[] = options.map(option => ({
    id: option.value,
    label: option.label,
    icon: channelGlyph(option.value as SidebarqaAnswerChannel),
  }))

  return (
    <Menu
      open={open}
      items={items}
      selectedId={value}
      onSelect={(id) => {
        setOpen(false)
        onChange(id as SidebarqaAnswerChannel)
      }}
      onClose={() => { setOpen(false) }}
      side="top"
      align="start"
      anchor={
        <button
          type="button"
          className={css.chip}
          aria-label={t('channelAria', { label: current.label })}
          title={t('channelTitle', { label: current.label })}
          disabled={disabled}
          onClick={() => { setOpen(!open) }}
        >
          <span className={css.chipIcon} aria-hidden>{channelGlyph(value)}</span>
          <span className={css.chipLabel}>{current.label}</span>
          <span className={cx(css.chipChevron, open && css.chipChevronOpen)} aria-hidden>
            <Glyph icon={ChevronDown} />
          </span>
        </button>
      }
    />
  )
}
