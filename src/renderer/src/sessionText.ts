/** Session snapshots mapped onto interface strings; the overlay and the wizard share this. */
import type { MessageParams } from '../../shared/i18n.js'
import type { OutcomeKind, SessionOutcome, SessionPhase } from '../../shared/session.js'
import type { UiKey } from './i18n/zh-CN.js'

const PHASE_TEXT: Readonly<Record<SessionPhase, UiKey>> = {
  idle: 'status.idle',
  starting: 'status.starting',
  recording: 'status.recording',
  // Finalizing and transcribing both read as "working on it" to the person speaking.
  finalizing: 'status.transcribing',
  transcribing: 'status.transcribing',
  injecting: 'status.injecting',
}

/**
 * Name the interface string that describes a session phase.
 * @param phase - the phase to describe.
 * @returns the key of the status line.
 */
export function phaseTextKey(phase: SessionPhase): UiKey {
  return PHASE_TEXT[phase]
}

/** How an outcome is emphasised: success, a neutral end the user asked for, or a failure. */
export type OutcomeTone = 'success' | 'neutral' | 'failure'

/**
 * Classify an outcome for colouring and the status icon.
 * @param kind - how the session ended.
 * @returns `success` when text reached its destination, `neutral` when the user cancelled,
 * and `failure` for everything else.
 */
export function outcomeTone(kind: OutcomeKind): OutcomeTone {
  if (kind === 'inserted' || kind === 'copied') return 'success'
  return kind === 'cancelled' ? 'neutral' : 'failure'
}

/**
 * Collect the placeholder values an outcome message takes.
 * @param outcome - the session outcome.
 * @returns `{ chars }` when a character count is known, otherwise undefined.
 */
export function outcomeParams(outcome: SessionOutcome): MessageParams | undefined {
  return outcome.chars === undefined ? undefined : { chars: outcome.chars }
}

/**
 * Name the shared message that explains an outcome.
 * @param outcome - the session outcome.
 * @returns the `session.<code>` key to pass through `shared/i18n.ts`.
 */
export function outcomeMessageKey(outcome: SessionOutcome): `session.${SessionOutcome['code']}` {
  return `session.${outcome.code}`
}
