import type { ReactNode } from 'react'
import './DraftProgress.css'

const STAGES = {
  saving: {
    title: 'Saving the assessment…',
    detail: 'The AI request starts after the assignment and goals are saved.',
  },
  generating: {
    title: 'Generating questions with AI…',
    detail:
      'Waiting for the AI provider. You can edit the drafts when they arrive.',
  },
}

interface Props {
  id?: string
  phase?: keyof typeof STAGES
  children?: ReactNode
}

export function DraftProgress({ id, phase, children }: Props) {
  const stage = phase ? STAGES[phase] : undefined
  return (
    <div
      id={id}
      role="status"
      className={stage ? 'live-status draft-progress' : 'live-status'}
    >
      {stage ? (
        <>
          <p className="draft-progress__title">{stage.title}</p>
          <p className="meta">{stage.detail}</p>
          <div className="draft-progress__track" aria-hidden="true" />
        </>
      ) : (
        children
      )}
    </div>
  )
}
