import { t } from './locales.ts'
import css from './ask-panel.module.css'

export interface ChannelSelectProps {
  onUpgrade: () => void
  disabled?: boolean
}

/** A direct answer can move into a side Agent, not switch back and forth. */
export function ChannelSelect({ onUpgrade, disabled = false }: ChannelSelectProps) {
  const label = t('askUpgrade')
  return (
    <button
      type="button"
      className={`${css.chip} ${css.upgrade}`}
      aria-label={label}
      title={`${label} · ${t('askUpgradeHint')}`}
      disabled={disabled}
      onClick={onUpgrade}
    >
      <svg className={css.chipIcon} width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
        <path d="M2 4a1.5 1.5 0 0 1 1.5-1.5h9A1.5 1.5 0 0 1 14 4v6a1.5 1.5 0 0 1-1.5 1.5H7L4 14v-2.5h-.5A1.5 1.5 0 0 1 2 10Z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
        <path d="M5.5 7h5m-2-2 2 2-2 2" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <span className={css.chipLabel}>{label}</span>
    </button>
  )
}
