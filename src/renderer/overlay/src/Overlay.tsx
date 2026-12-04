/** The dictation pill: level meter, status line, timer, hint, and the outcome of the last session. */
import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { t as messageText, type Locale, type MessageKey, type MessageParams } from '../../../shared/i18n.js'
import type { SessionOutcome, SessionPhase, SessionSnapshot } from '../../../shared/session.js'
import { LevelMeter, type LevelMeterHandle } from '../../src/components/LevelMeter.js'
import { formatClock } from '../../src/format.js'
import { describeAccelerator } from '../../src/hotkey.js'
import { translate, type UiKey, type UiParams } from '../../src/i18n/index.js'
import { outcomeMessageKey, outcomeParams, outcomeTone, phaseTextKey } from '../../src/sessionText.js'
import { playTone } from './tones.js'

/** Seconds before the maximum duration at which the clock turns into a warning. */
const WARNING_SECONDS = 10

/** The two lookups the pill needs; supplied by the entry so the component stays presentational. */
export interface OverlayText {
  readonly locale: Locale
  readonly t: (key: UiKey, params?: UiParams) => string
  readonly msg: (key: MessageKey, params?: MessageParams) => string
}

export interface OverlayProps {
  /** Latest session snapshot from the main process. */
  readonly snapshot: SessionSnapshot | undefined
  /** Accelerator of the global hotkey, shown in the hint. */
  readonly hotkey: string
  readonly triggerMode: 'hold' | 'toggle'
  readonly maxDurationSeconds: number
  /** True when the "subtle" sound setting is on. */
  readonly sounds: boolean
  readonly text: OverlayText
  /** Receives the meter so the recorder can feed it without re-rendering. */
  readonly meterRef: RefObject<LevelMeterHandle>
  /** Shown instead of the status when the main process could not be reached. */
  readonly error: string | undefined
}

type PillTone = 'idle' | 'recording' | 'busy' | 'success' | 'neutral' | 'failure'

/**
 * Elapsed time of the current recording as `mm:ss`, updated four times a second.
 * @param running - true while recording.
 * @param startedAt - epoch milliseconds the capture began.
 * @returns the clock text; `00:00` when there is no start time.
 */
function useClock(running: boolean, startedAt: number | undefined): string {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!running) return
    setNow(Date.now())
    const timer = setInterval(() => { setNow(Date.now()) }, 250)
    return () => { clearInterval(timer) }
  }, [running, startedAt])
  return formatClock(startedAt === undefined ? 0 : (now - startedAt) / 1000)
}

/** One start cue and one end cue per session, only while sounds are enabled. */
function useTones(sessionId: number, recording: boolean, outcome: SessionOutcome | undefined, enabled: boolean): void {
  const startPlayed = useRef(-1)
  const endPlayed = useRef(-1)
  useEffect(() => {
    if (!enabled) return
    if (recording) {
      if (startPlayed.current === sessionId) return
      startPlayed.current = sessionId
      playTone('start')
      return
    }
    if (outcome === undefined || endPlayed.current === sessionId) return
    endPlayed.current = sessionId
    const tone = outcomeTone(outcome.kind)
    if (tone === 'success') playTone('success')
    else if (tone === 'failure') playTone('failure')
  }, [sessionId, recording, outcome, enabled])
}

/** The meter animates while a session is live and clears to silence when it ends. */
function useMeter(meterRef: RefObject<LevelMeterHandle>, phase: SessionPhase): void {
  useEffect(() => {
    const meter = meterRef.current
    if (meter === null) return
    if (phase === 'starting' || phase === 'recording') {
      if (phase === 'starting') meter.reset()
      meter.setRunning(true)
    } else {
      meter.setRms(0)
      meter.reset()
      meter.setRunning(false)
    }
  }, [meterRef, phase])
}

function StatusIcon({ tone }: { readonly tone: PillTone }): JSX.Element {
  if (tone === 'recording') return <span className="recording-dot" />
  if (tone === 'busy') return <span className="spinner" />
  if (tone === 'success') return <Icon className="icon-success"><path d="M3.5 8.5l3 3 6-6.5" /></Icon>
  if (tone === 'failure') return <Icon className="icon-failure"><path d="M4 4l8 8M12 4l-8 8" /></Icon>
  if (tone === 'neutral') return <Icon className="icon-neutral"><path d="M4 12L12 4" /></Icon>
  return <Icon className="icon-idle"><rect x="6" y="2.5" width="4" height="7" rx="2" /><path d="M4 8a4 4 0 0 0 8 0M8 12v2.5" /></Icon>
}

function Icon({ className, children }: { readonly className: string; readonly children: ReactNode }): JSX.Element {
  return (
    <svg className={`icon ${className}`} viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  )
}

/** The pill shown by the frameless overlay window. */
export function Overlay(props: OverlayProps): JSX.Element {
  const { snapshot, text, error } = props
  const phase: SessionPhase = snapshot?.phase ?? 'idle'
  // The outcome is shown for the moment the session has just ended.
  const outcome = phase === 'idle' ? snapshot?.outcome : undefined
  const recording = phase === 'recording'
  const clock = useClock(recording, snapshot?.recordingStartedAt)
  useTones(snapshot?.sessionId ?? 0, recording, outcome, props.sounds)
  useMeter(props.meterRef, phase)

  const tone: PillTone = outcome === undefined
    ? (recording ? 'recording' : phase === 'idle' ? 'idle' : 'busy')
    : outcomeTone(outcome.kind)
  const statusText = error ?? (outcome === undefined
    ? text.t(phaseTextKey(phase))
    : text.msg(outcomeMessageKey(outcome), outcomeParams(outcome)))
  const hint = recording && error === undefined
    ? text.t(props.triggerMode === 'hold' ? 'status.hint.hold' : 'status.hint.toggle',
      { hotkey: describeAccelerator(props.hotkey) })
    : ''
  const elapsed = snapshot?.recordingStartedAt === undefined ? 0 : (Date.now() - snapshot.recordingStartedAt) / 1000
  const nearLimit = recording && props.maxDurationSeconds - elapsed <= WARNING_SECONDS

  return (
    <div className="stage">
      <div className="pill" data-tone={tone} data-phase={phase} role="status" aria-live="polite">
        <LevelMeter ref={props.meterRef} bars={40} className="meter meter-overlay" />
        <div className="text">
          <div className="row">
            <span className={`status ${error === undefined ? '' : 'status-error'}`}>{statusText}</span>
            <span className={`clock ${nearLimit ? 'clock-warn' : ''}`}>{recording ? clock : ''}</span>
          </div>
          <div className="secondary">
            {hint}
            {recording && error === undefined && <span className="esc">{text.t('status.hint.cancel')}</span>}
          </div>
        </div>
        <StatusIcon tone={tone} />
      </div>
    </div>
  )
}

/** Text lookups for one interface language. */
export function useOverlayText(locale: Locale): OverlayText {
  return useMemo(() => ({
    locale,
    t: (key: UiKey, params?: UiParams) => translate(locale, key, params),
    msg: (key: MessageKey, params?: MessageParams) => messageText(locale, key, params),
  }), [locale])
}
