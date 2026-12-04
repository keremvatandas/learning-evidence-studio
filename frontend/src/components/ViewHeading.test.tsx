import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { ViewHeading } from './ViewHeading'

describe('ViewHeading', () => {
  it('names the document and takes focus when the view changes', () => {
    const { rerender } = render(<ViewHeading>First view</ViewHeading>)
    rerender(<ViewHeading>Second view</ViewHeading>)

    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus()
    expect(document.title).toBe('Second view · Learning Evidence Studio')
  })
})
