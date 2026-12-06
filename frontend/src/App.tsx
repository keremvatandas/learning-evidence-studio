import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { LoginView } from './features/auth/LoginView'
import { DashboardView } from './features/dashboard/DashboardView'
import { AISettingsView } from './features/settings/AISettingsView'
import { StudentView } from './features/student/StudentView'
import { navigate, useRoute } from './router'
import { Workspace } from './Workspace'
import './App.css'

/**
 * One view per address. Each view loads the session itself and sends a
 * visitor who is not signed in to /login.
 */
export default function App() {
  const route = useRoute()
  switch (route.name) {
    case 'login':
      return <LoginView />
    case 'assessments':
      return <DashboardView />
    case 'student':
      return <StudentView />
    case 'teacher-settings':
      return <AISettingsView />
    case 'workspace':
      return <WorkspaceRoute id={route.id} />
    case 'home':
      return <Redirect to="/login" />
  }
}

const NEW = '/assessments/new'

/**
 * One workspace per address, so Back and Forward always load afresh. The one
 * exception: the workspace at /assessments/new carries on when the address
 * names the assessment it created (adopt).
 */
function WorkspaceRoute({ id }: { id: string | null }) {
  const [view, setView] = useState<{
    id: string | null
    key: number
    adopted?: string
  }>({ id, key: 0 })
  if (view.id !== id) {
    const carriesOn = view.id === null && id !== null && id === view.adopted
    setView({ id, key: carriesOn ? view.key : view.key + 1 })
  }
  // The workspace on screen; one that was replaced may still answer late.
  const shown = useRef(view.key)
  useLayoutEffect(() => {
    shown.current = view.key
  })

  /** Names `created` in the address, if workspace `key` is still at /assessments/new. */
  function adopt(key: number, created: string) {
    if (key !== shown.current || location.pathname !== NEW) return
    setView((current) => ({ ...current, adopted: created }))
    navigate(`/assessments/${created}`, { replace: true, force: true })
  }

  const { key } = view
  return (
    <Workspace
      key={key}
      assessmentId={id}
      onCreated={(created) => adopt(key, created)}
    />
  )
}

function Redirect({ to }: { to: string }) {
  useEffect(() => {
    navigate(to, { replace: true, force: true })
  }, [to])
  return null
}
