import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { StepBar } from './StepBar'

describe('StepBar', () => {
  it('marks only the current step and offers no navigation', () => {
    render(<StepBar current={2} />)

    const steps = screen.getAllByRole('listitem')
    expect(steps.map((step) => step.getAttribute('aria-current'))).toEqual([
      null,
      'step',
      null,
    ])
    expect(steps[1]).toHaveTextContent('02 Assessment interview')
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })
})
