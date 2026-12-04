import type { Decision } from '../../api'
import { DECISION_LABELS } from '../../labels'
import './DecisionChip.css'

/** The decision as text; the colour only repeats what the words say. */
export function DecisionChip({ decision }: { decision: Decision }) {
  return (
    <span className={`decision-chip decision-chip--${decision}`}>
      {DECISION_LABELS[decision]}
    </span>
  )
}
