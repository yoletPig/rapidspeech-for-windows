/** Small hand-written controls in the Windows 11 idiom: pages, cards, rows, switches, inputs. */
import {
  useEffect, useState, type ButtonHTMLAttributes, type ReactNode,
} from 'react'
import { clamp } from '../../../src/format.js'

/** A settings page: title, one-line introduction, and its cards. */
export function Page({ title, intro, children }: {
  readonly title: string
  readonly intro: string | undefined
  readonly children: ReactNode
}): JSX.Element {
  return (
    <div className="page">
      <header className="page-head">
        <h1>{title}</h1>
        {intro !== undefined && <p className="page-intro">{intro}</p>}
      </header>
      {children}
    </div>
  )
}

/** A titled card that groups related rows. */
export function Section({ title, children }: { readonly title: string; readonly children: ReactNode }): JSX.Element {
  return (
    <section className="section">
      <h2>{title}</h2>
      <div className="card">{children}</div>
    </section>
  )
}

/**
 * One setting: label and hint on the left, the control on the right. `wide` stacks
 * the control under the label when it needs the full width, such as a radio group.
 */
export function Row({ label, hint, children, disabled = false, wide = false }: {
  readonly label: string
  readonly hint: string | undefined
  readonly children: ReactNode
  readonly disabled?: boolean
  readonly wide?: boolean
}): JSX.Element {
  const classes = ['row', disabled ? 'row-disabled' : '', wide ? 'row-wide' : ''].filter(part => part !== '').join(' ')
  return (
    <div className={classes}>
      <div className="row-text">
        <span className="row-label">{label}</span>
        {hint !== undefined && <span className="row-hint">{hint}</span>}
      </div>
      <div className="row-control">{children}</div>
    </div>
  )
}

/** A switch. */
export function Toggle({ checked, onChange, label, disabled = false }: {
  readonly checked: boolean
  readonly onChange: (checked: boolean) => void
  readonly label: string
  readonly disabled?: boolean
}): JSX.Element {
  return (
    <button
      type="button"
      className="toggle"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => { onChange(!checked) }}
    />
  )
}

/** One entry of a select or a radio group. */
export interface Choice<T extends string> {
  readonly value: T
  readonly label: string
}

/** A styled native select. */
export function Select<T extends string>({ value, onChange, choices, label, disabled = false }: {
  readonly value: T
  readonly onChange: (value: T) => void
  readonly choices: readonly Choice<T>[]
  readonly label: string
  readonly disabled?: boolean
}): JSX.Element {
  return (
    <select
      className="select"
      value={value}
      aria-label={label}
      disabled={disabled}
      onChange={event => { onChange(event.target.value as T) }}
    >
      {choices.map(choice => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
    </select>
  )
}

/** A numeric field that commits on blur or Enter, so typing does not send a request per keystroke. */
export function NumberField({ value, onCommit, min, max, step = 1, unit, label, disabled = false }: {
  readonly value: number
  readonly onCommit: (value: number) => void
  readonly min: number
  readonly max: number
  readonly step?: number
  readonly unit: string | undefined
  readonly label: string
  readonly disabled?: boolean
}): JSX.Element {
  const [text, setText] = useState(String(value))
  const [focused, setFocused] = useState(false)
  // While the user is typing the text is theirs; otherwise it mirrors the setting.
  useEffect(() => {
    if (!focused) setText(String(value))
  }, [value, focused])
  const commit = (): void => {
    const parsed = Number(text.trim())
    if (text.trim() === '' || !Number.isFinite(parsed)) { setText(String(value)); return }
    onCommit(clamp(Math.round(parsed / step) * step, min, max))
  }
  return (
    <span className="number-field">
      <input
        className="input input-number"
        type="number"
        inputMode="numeric"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        value={text}
        onFocus={() => { setFocused(true) }}
        onBlur={() => { setFocused(false); commit() }}
        onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); commit() } }}
        onChange={event => { setText(event.target.value) }}
      />
      {unit !== undefined && <span className="unit">{unit}</span>}
    </span>
  )
}

type ButtonVariant = 'default' | 'primary' | 'danger' | 'subtle'

/** A button. `keepFocus` stops a click from taking focus, for triggers next to a text field a dictation types into. */
export function Button({ variant = 'default', keepFocus = false, className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & {
  readonly variant?: ButtonVariant
  readonly keepFocus?: boolean
}): JSX.Element {
  const classes = ['btn', variant === 'default' ? '' : `btn-${variant}`, keepFocus ? 'btn-keep-focus' : '', className ?? '']
    .filter(part => part !== '')
    .join(' ')
  return (
    <button
      type="button"
      {...rest}
      className={classes}
      onMouseDown={event => {
        if (keepFocus) event.preventDefault()
        rest.onMouseDown?.(event)
      }}
    />
  )
}

type BannerTone = 'info' | 'warning' | 'danger' | 'success'

/** A coloured notice strip. */
export function Banner({ tone, children, onDismiss }: {
  readonly tone: BannerTone
  readonly children: ReactNode
  readonly onDismiss: (() => void) | undefined
}): JSX.Element {
  return (
    <div className={`banner banner-${tone}`} role={tone === 'danger' ? 'alert' : 'status'}>
      <div className="banner-text">{children}</div>
      {onDismiss !== undefined && (
        <button type="button" className="btn btn-subtle banner-dismiss" onClick={onDismiss}>×</button>
      )}
    </div>
  )
}

/** Progress bar; indeterminate while the total size is unknown. */
export function ProgressBar({ ratio, label }: { readonly ratio: number | undefined; readonly label: string }): JSX.Element {
  if (ratio === undefined) {
    return <div className="progress progress-indeterminate" role="progressbar" aria-label={label}><div className="progress-bar" /></div>
  }
  const percent = Math.round(clamp(ratio, 0, 1) * 100)
  return (
    <div className="progress" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
      <div className="progress-bar" style={{ width: `${percent}%` }} />
    </div>
  )
}

/** Radio cards: a labelled choice with a one-line explanation each. */
export function RadioGroup<T extends string>({ value, onChange, options, label }: {
  readonly value: T
  readonly onChange: (value: T) => void
  readonly options: readonly (Choice<T> & { readonly hint?: string | undefined })[]
  readonly label: string
}): JSX.Element {
  return (
    <div className="radio-group" role="radiogroup" aria-label={label}>
      {options.map(option => (
        <label key={option.value} className={option.value === value ? 'radio radio-checked' : 'radio'}>
          <input
            type="radio"
            name={label}
            value={option.value}
            checked={option.value === value}
            onChange={() => { onChange(option.value) }}
          />
          <span className="radio-text">
            <span className="radio-label">{option.label}</span>
            {option.hint !== undefined && <span className="row-hint">{option.hint}</span>}
          </span>
        </label>
      ))}
    </div>
  )
}
