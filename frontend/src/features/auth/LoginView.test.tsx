import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, getSession, login, register } from '../../api'
import { at, SIGNED_IN, SIGNED_OUT } from '../../test/session'
import { LoginView } from './LoginView'

vi.mock('../../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api')>()),
  getSession: vi.fn(),
  login: vi.fn(),
  register: vi.fn(),
}))

beforeEach(() => {
  vi.resetAllMocks()
  at('/login')
  vi.mocked(getSession).mockResolvedValue(SIGNED_OUT)
})

async function fill(user: ReturnType<typeof userEvent.setup>) {
  await user.type(
    screen.getByRole('textbox', { name: 'Email' }),
    'ada@example.com',
  )
  await user.type(screen.getByLabelText('Password'), 'correct horse')
}

describe('LoginView', () => {
  it('signs in and opens Your assessments', async () => {
    vi.mocked(login).mockResolvedValue(SIGNED_IN)
    const user = userEvent.setup()
    render(<LoginView />)

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Sign in' }),
    ).toHaveFocus()
    await fill(user)
    await user.click(screen.getByRole('button', { name: 'Sign in' }))

    expect(login).toHaveBeenCalledWith('ada@example.com', 'correct horse')
    await waitFor(() => expect(location.pathname).toBe('/assessments'))
  })

  it('shows the one message for a wrong email or password', async () => {
    vi.mocked(login).mockRejectedValue(
      new ApiError(
        401,
        'invalid_credentials',
        'Email or password is incorrect.',
      ),
    )
    const user = userEvent.setup()
    render(<LoginView />)
    await screen.findByRole('heading', { level: 1, name: 'Sign in' })
    await fill(user)

    await user.click(screen.getByRole('button', { name: 'Sign in' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Email or password is incorrect.',
    )
    expect(location.pathname).toBe('/login')
  })

  it('creates an account', async () => {
    vi.mocked(register).mockResolvedValue(SIGNED_IN)
    const user = userEvent.setup()
    render(<LoginView />)
    await user.click(
      await screen.findByRole('button', { name: 'Create an account' }),
    )

    expect(
      screen.getByRole('heading', { level: 1, name: 'Create an account' }),
    ).toHaveFocus()
    await fill(user)
    await user.click(screen.getByRole('button', { name: 'Create account' }))

    expect(register).toHaveBeenCalledWith('ada@example.com', 'correct horse')
    await waitFor(() => expect(location.pathname).toBe('/assessments'))
  })

  it('shows a rejected email under its field', async () => {
    vi.mocked(register).mockRejectedValue(
      new ApiError(
        422,
        'validation_error',
        'Enter an email address such as name@school.org.',
        'email',
      ),
    )
    const user = userEvent.setup()
    render(<LoginView />)
    await user.click(
      await screen.findByRole('button', { name: 'Create an account' }),
    )
    await fill(user)

    await user.click(screen.getByRole('button', { name: 'Create account' }))

    const email = screen.getByRole('textbox', { name: 'Email' })
    await waitFor(() => expect(email).toHaveFocus())
    expect(email).toHaveAttribute('aria-invalid', 'true')
    expect(email).toHaveAccessibleDescription(
      'Enter an email address such as name@school.org.',
    )
  })

  it('sends a teacher who is already signed in to Your assessments', async () => {
    vi.mocked(getSession).mockResolvedValue(SIGNED_IN)

    render(<LoginView />)

    await waitFor(() => expect(location.pathname).toBe('/assessments'))
    expect(screen.queryByRole('heading', { level: 1 })).not.toBeInTheDocument()
  })

  it('asks to try again when the session changed in another tab', async () => {
    vi.mocked(login).mockRejectedValue(
      new ApiError(403, 'csrf_failed', 'Missing or invalid CSRF token.'),
    )
    const user = userEvent.setup()
    render(<LoginView />)
    await screen.findByRole('heading', { level: 1, name: 'Sign in' })
    await fill(user)

    await user.click(screen.getByRole('button', { name: 'Sign in' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This page was out of date. Try again.',
    )
    expect(getSession).toHaveBeenCalledTimes(2)
  })
})
