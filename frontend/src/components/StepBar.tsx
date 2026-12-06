import './StepBar.css'

export type Step = 1 | 2 | 3

// Who acts in each step: the device changes hands between them.
const STEPS = ['Teacher prepares', 'Student answers', 'Teacher decides']

/** Shows progress through the three steps; it is not navigation. */
export function StepBar({ current }: { current: Step }) {
  return (
    <ol className="step-bar" aria-label="Progress">
      {STEPS.map((label, index) => (
        <li
          key={label}
          className="step-bar__step"
          aria-current={index + 1 === current ? 'step' : undefined}
        >
          <span className="step-bar__number">0{index + 1}</span> {label}
        </li>
      ))}
    </ol>
  )
}
