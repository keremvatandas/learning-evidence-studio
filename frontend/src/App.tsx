import { useEffect, useState } from 'react'
import { getHealth } from './api'
import './App.css'

type Status = 'loading' | 'ready' | 'error'

export default function App() {
  const [status, setStatus] = useState<Status>('loading')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let active = true
    getHealth().then(
      () => {
        if (active) setStatus('ready')
      },
      () => {
        if (active) setStatus('error')
      },
    )
    return () => {
      active = false
    }
  }, [attempt])

  function retry() {
    setStatus('loading')
    setAttempt((current) => current + 1)
  }

  return (
    <>
      <header className="app-header">
        <p className="app-name">Learning Evidence Studio</p>
      </header>
      <main className="app-main">
        <p role="status">{status === 'loading' ? 'Loading…' : ''}</p>
        {status === 'error' && (
          <div role="alert" className="app-alert">
            <p>Cannot reach the server.</p>
            <button type="button" className="button" onClick={retry}>
              Try again
            </button>
          </div>
        )}
      </main>
    </>
  )
}
