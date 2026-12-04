import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { RoleBand } from './RoleBand'

describe('RoleBand', () => {
  it('names the current role in text', () => {
    render(<RoleBand current="Student" />)

    expect(screen.getByText('Student')).toHaveTextContent(
      'Current role: Student',
    )
  })
})
