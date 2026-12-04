import type { ReactNode } from 'react'
import { ViewHeading } from '../../components/ViewHeading'
import './HandoffView.css'

interface Props {
  heading: string
  action: string
  onContinue: () => void
  children: ReactNode
}

/** A full view that asks to pass the shared device to the next person. */
export function HandoffView({ heading, action, onContinue, children }: Props) {
  return (
    <section className="handoff">
      <ViewHeading>{heading}</ViewHeading>
      <p className="handoff__message">{children}</p>
      <button type="button" className="button" onClick={onContinue}>
        {action}
      </button>
    </section>
  )
}
