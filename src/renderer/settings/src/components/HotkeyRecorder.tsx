/** The hotkey control: shows the current accelerator and captures a new combination on request. */
import { useCallback, useEffect, useState } from 'react'
import type { HotkeyIssue, HotkeyValidation } from '../../../../shared/ipc.js'
import { api } from '../../../src/api.js'
import { errorMessage } from '../../../src/format.js'
import { classifyCapture, DEFAULT_ACCELERATOR, describeAccelerator, hasModifier } from '../../../src/hotkey.js'
import { useI18n } from '../../../src/i18n/useI18n.js'
import { Button } from './ui.js'

/** A complaint about a captured hotkey, already localized. */
export interface HotkeyProblem {
  readonly text: string
  /** Raw detail from the main process, shown in small print. */
  readonly detail: string
}

export interface HotkeyRecorderProps {
  readonly accelerator: string
  /** Persists a validated accelerator; resolves to false when the main process rejected it. */
  readonly onCommit: (accelerator: string) => Promise<boolean>
  readonly disabled?: boolean
}

/**
 * Name the shared message that explains why the main process refused an accelerator.
 * @param validation - the reply of `hotkey:validate`.
 * @returns the `hotkey.*` message key; a missing issue reads as a malformed accelerator.
 */
export function hotkeyIssueKey(validation: HotkeyValidation): `hotkey.${HotkeyIssue}` {
  switch (validation.issue) {
    case 'conflict': return 'hotkey.conflict'
    case 'unsupportedKey': return 'hotkey.unsupportedKey'
    default: return 'hotkey.malformed'
  }
}

/** A keyboard accelerator shown as it reads on Windows, e.g. `Ctrl+Alt+R`. */
export function HotkeyRecorder({ accelerator, onCommit, disabled = false }: HotkeyRecorderProps): JSX.Element {
  const { t, msg } = useI18n()
  const [listening, setListening] = useState(false)
  const [saving, setSaving] = useState(false)
  const [problem, setProblem] = useState<HotkeyProblem | undefined>(undefined)

  const submit = useCallback(async (candidate: string): Promise<void> => {
    setProblem(undefined)
    setSaving(true)
    try {
      const validation = await api.validateHotkey(candidate)
      if (!validation.valid) {
        setProblem({ text: msg(hotkeyIssueKey(validation)), detail: validation.message ?? '' })
        return
      }
      if (!(await onCommit(candidate))) setProblem({ text: t('app.saveError'), detail: '' })
    } catch (error) {
      setProblem({ text: t('app.saveError'), detail: errorMessage(error) })
    } finally {
      setSaving(false)
    }
  }, [msg, onCommit, t])

  useEffect(() => {
    if (!listening) return
    const onKeyDown = (event: KeyboardEvent): void => {
      // The recorder owns the keyboard while it listens.
      event.preventDefault()
      event.stopPropagation()
      if (event.repeat) return
      if (event.key === 'Escape' && !hasModifier(event)) { setListening(false); return }
      const result = classifyCapture(event)
      if (result.kind === 'partial') return
      if (result.kind === 'unsupported') { setProblem({ text: t('general.hotkey.unknownKey'), detail: event.code }); return }
      if (result.kind === 'needsModifier') { setProblem({ text: t('general.hotkey.needModifier'), detail: describeAccelerator(result.accelerator) }); return }
      setListening(false)
      void submit(result.accelerator)
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => { window.removeEventListener('keydown', onKeyDown, true) }
  }, [listening, submit, t])

  return (
    <div className="hotkey-recorder">
      <div className="hotkey-row">
        <kbd className={listening ? 'kbd kbd-listening' : 'kbd'}>{listening ? t('general.hotkey.listening') : describeAccelerator(accelerator)}</kbd>
        <Button
          className={listening ? 'btn-accent' : undefined}
          disabled={disabled || listening || saving}
          onClick={() => { setProblem(undefined); setListening(true) }}
        >
          {t('general.hotkey.change')}
        </Button>
        {accelerator !== DEFAULT_ACCELERATOR && (
          <Button variant="subtle" disabled={disabled || listening || saving} onClick={() => { void submit(DEFAULT_ACCELERATOR) }}>
            {t('common.reset')}
          </Button>
        )}
      </div>
      {problem !== undefined && (
        <p className="field-problem" role="alert">
          {problem.text}
          {problem.detail !== '' && <span className="detail">{problem.detail}</span>}
        </p>
      )}
    </div>
  )
}
