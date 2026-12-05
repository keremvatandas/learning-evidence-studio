import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { SourcePanel } from './SourcePanel'

const TEXT = 'first()\r\nsecond()\n\nfourth()\n'

describe('SourcePanel', () => {
  it('shows the filename and every line with its number', () => {
    render(<SourcePanel filename="demo.py" text={TEXT} />)

    const code = screen.getByRole('region', { name: 'demo.py' })
    const lines = within(code).getAllByRole('listitem')
    expect(lines.map((line) => line.textContent)).toEqual([
      '1first()',
      '2second()',
      '3',
      '4fourth()',
    ])
    expect(code).toHaveAttribute('tabindex', '0')
  })

  it('highlights and names the referenced lines', () => {
    render(
      <SourcePanel
        filename="demo.py"
        text={TEXT}
        highlight={{ start: 2, end: 3 }}
      />,
    )

    const lines = screen.getAllByRole('listitem')
    expect(
      lines.map((line) => line.classList.contains('is-referenced')),
    ).toEqual([false, true, true, false])
    expect(screen.getByText('Referenced lines 2–3')).toBeInTheDocument()
  })
})
