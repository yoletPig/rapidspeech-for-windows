/** The outcome of a session or of a text-injection test: an icon and the shared status message. */
import type { SessionOutcome } from '../../../../shared/session.js'
import { outcomeMessageKey, outcomeParams, outcomeTone } from '../../../src/sessionText.js'
import { useI18n } from '../../../src/i18n/useI18n.js'

type Tone = 'success' | 'neutral' | 'failure'

function Mark({ tone }: { readonly tone: Tone }): JSX.Element {
  if (tone === 'success') {
    return (
      <svg className="outcome-icon" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M3 8.5l3.2 3.2L13 4.8" />
      </svg>
    )
  }
  if (tone === 'failure') {
    return (
      <svg className="outcome-icon" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
        <path d="M4 4l8 8M12 4l-8 8" />
      </svg>
    )
  }
  return (
    <svg className="outcome-icon" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
      <path d="M4 12L12 4" />
    </svg>
  )
}

/** Shows `session.<code>` through `shared/i18n.ts`, coloured by how the session ended. */
export function OutcomeLine({ outcome }: { readonly outcome: SessionOutcome }): JSX.Element {
  const { msg } = useI18n()
  const tone = outcomeTone(outcome.kind)
  return (
    <div className={`outcome outcome-${tone}`} role="status">
      <Mark tone={tone} />
      <span>{msg(outcomeMessageKey(outcome), outcomeParams(outcome))}</span>
    </div>
  )
}
