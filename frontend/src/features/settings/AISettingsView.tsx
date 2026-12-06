import { useEffect, useState, type FormEvent } from 'react'
import {
  ApiError,
  getAISettings,
  getSession,
  resetAISettings,
  saveAISettings,
  testAIConnection,
  type AIProvider,
  type AISettings,
} from '../../api'
import { AppHeader } from '../../components/AppHeader'
import { ErrorAlert } from '../../components/ErrorAlert'
import { ViewHeading } from '../../components/ViewHeading'
import { Link, navigate } from '../../router'
import { useAction } from '../../useAction'
import { useFieldErrors } from '../../useFieldErrors'
import { useLeaveWarning } from '../../useLeaveWarning'
import './AISettingsView.css'

const FIELDS = new Set(['provider', 'model', 'apiKey'])
const PROVIDERS: Record<AIProvider, string> = {
  openai: 'OpenAI (GPT)',
  anthropic: 'Anthropic (Claude)',
  minimax: 'MiniMax',
}

export function AISettingsView() {
  const [settings, setSettings] = useState<AISettings | null>(null)
  const [provider, setProvider] = useState<AIProvider>('openai')
  const [model, setModel] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [loadError, setLoadError] = useState<unknown>(null)
  const [attempt, setAttempt] = useState(0)
  const [notice, setNotice] = useState('')
  const { run, pending, error, clearError } = useAction()
  const fields = useFieldErrors(error, (field) => FIELDS.has(field))
  const savedModel = settings?.source === 'teacher' ? settings.model : ''
  const keepKey =
    settings?.source === 'teacher' && settings.provider === provider

  function apply(next: AISettings) {
    setSettings(next)
    setProvider(next.provider)
    setModel(next.source === 'teacher' ? next.model : '')
    setApiKey('')
  }

  useLeaveWarning(
    Boolean(
      settings &&
      (provider !== settings.provider || model !== savedModel || apiKey),
    ),
  )

  useEffect(() => {
    let active = true
    async function load() {
      const session = await getSession()
      if (!active) return
      if (!session.teacher) {
        navigate(session.student ? '/student' : '/login', {
          replace: true,
          force: true,
        })
        return
      }
      const next = await getAISettings()
      if (active) apply(next)
    }
    void load().catch((caught: unknown) => {
      if (active) setLoadError(caught)
    })
    return () => {
      active = false
    }
  }, [attempt])

  function change(action: () => Promise<AISettings | void>, message: string) {
    setNotice('')
    void run(async () => {
      try {
        const next = await action()
        if (next) apply(next)
        setNotice(message)
      } catch (caught) {
        if (
          caught instanceof ApiError &&
          ['not_signed_in', 'csrf_failed'].includes(caught.code)
        ) {
          setApiKey('')
          navigate('/login', { replace: true, force: true })
          return
        }
        throw caught
      }
    })
  }

  function save(event: FormEvent) {
    event.preventDefault()
    change(
      () =>
        saveAISettings({
          provider,
          model: model.trim() || null,
          ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        }),
      'AI settings saved.',
    )
  }

  return (
    <>
      <AppHeader>
        <Link to="/assessments" className="button button--secondary">
          Your assessments
        </Link>
        <Link to="/assessments/new" className="button">
          New assessment
        </Link>
      </AppHeader>
      <div className="app-page">
        <main className="app-main">
          <ViewHeading>Settings</ViewHeading>
          <p role="status" className="live-status">
            {settings === null && loadError === null ? 'Loading…' : notice}
          </p>
          {loadError !== null && (
            <ErrorAlert
              error={loadError}
              onRetry={() => {
                setLoadError(null)
                setAttempt((value) => value + 1)
              }}
            />
          )}
          {settings && (
            <div className="two-column">
              <section
                className="card"
                aria-labelledby="ai-connections-heading"
              >
                <h2 className="card-title" id="ai-connections-heading">
                  AI connections
                </h2>
                {settings.source === 'disabled' ? (
                  <p className="meta">
                    Add an API key to generate question drafts.
                  </p>
                ) : (
                  <>
                    <ul
                      className="ai-connections"
                      aria-label="Configured AI connections"
                    >
                      <li>
                        <strong>{PROVIDERS[settings.provider]}</strong>
                        <code>{settings.model}</code>
                        <p className="meta">
                          {settings.source === 'teacher'
                            ? 'Saved · Personal key'
                            : 'Configured · Server default'}
                        </p>
                      </li>
                    </ul>
                    <div className="actions">
                      <button
                        type="button"
                        className="button button--secondary"
                        disabled={pending}
                        onClick={() =>
                          change(testAIConnection, 'AI connection verified.')
                        }
                      >
                        Test connection
                      </button>
                    </div>
                  </>
                )}
              </section>
              <form
                className="card ai-settings-form"
                onSubmit={save}
                noValidate
                aria-labelledby="ai-settings-heading"
              >
                <h2 className="card-title" id="ai-settings-heading">
                  AI provider
                </h2>
                <div className="ai-settings-field">
                  <label
                    className="field-label"
                    htmlFor={fields.id('provider')}
                  >
                    Provider
                  </label>
                  <select
                    className="field-input"
                    {...fields.control('provider')}
                    value={provider}
                    disabled={pending}
                    onChange={(event) => {
                      setProvider(event.target.value as AIProvider)
                      setModel('')
                      setApiKey('')
                      clearError()
                    }}
                  >
                    {Object.entries(PROVIDERS).map(([id, label]) => (
                      <option key={id} value={id}>
                        {label}
                      </option>
                    ))}
                  </select>
                  {fields.errorBelow('provider')}
                </div>
                <div className="ai-settings-field">
                  <label className="field-label" htmlFor={fields.id('model')}>
                    Model (optional)
                  </label>
                  <input
                    className="field-input"
                    {...fields.control('model')}
                    value={model}
                    maxLength={128}
                    placeholder="Provider default"
                    readOnly={pending}
                    onChange={(event) => setModel(event.target.value)}
                  />
                  {fields.errorBelow('model')}
                </div>
                <div className="ai-settings-field">
                  <label className="field-label" htmlFor={fields.id('apiKey')}>
                    API key
                  </label>
                  <input
                    className="field-input"
                    type="password"
                    autoComplete="off"
                    {...fields.control('apiKey')}
                    value={apiKey}
                    maxLength={512}
                    readOnly={pending}
                    placeholder={
                      keepKey ? 'Leave blank to keep saved key' : undefined
                    }
                    onChange={(event) => setApiKey(event.target.value)}
                  />
                  {fields.errorBelow('apiKey')}
                </div>
                {error !== null && !fields.shown && (
                  <ErrorAlert error={error} />
                )}
                <div className="actions">
                  <button className="button" disabled={pending}>
                    Save AI settings
                  </button>
                  {settings.source === 'teacher' && (
                    <button
                      type="button"
                      className="button button--secondary"
                      disabled={pending}
                      onClick={() =>
                        change(resetAISettings, 'Personal AI settings removed.')
                      }
                    >
                      Remove personal key
                    </button>
                  )}
                </div>
              </form>
            </div>
          )}
        </main>
      </div>
    </>
  )
}
