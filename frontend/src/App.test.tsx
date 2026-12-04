import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { getHealth } from './api'

vi.mock('./api')

const getHealthMock = vi.mocked(getHealth)

afterEach(() => {
  getHealthMock.mockReset()
})

describe('App', () => {
  it('announces that it is loading while the health check is pending', () => {
    getHealthMock.mockReturnValue(new Promise(() => {}))

    render(<App />)

    expect(screen.getByRole('status')).toHaveTextContent('Loading…')
  })

  it('shows an alert on failure and recovers when retried', async () => {
    getHealthMock
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ status: 'ok' })
    const user = userEvent.setup()

    render(<App />)

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Cannot reach the server.',
    )

    await user.click(screen.getByRole('button', { name: 'Try again' }))

    expect(getHealthMock).toHaveBeenCalledTimes(2)
    await vi.waitFor(() => {
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    })
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
    expect(screen.getByRole('main')).toBeInTheDocument()
  })
})
