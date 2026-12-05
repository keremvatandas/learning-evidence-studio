import './RoleBand.css'

export type Role = 'Teacher' | 'Student'

/** A full-width band that says whose turn it is on the shared device. */
export function RoleBand({ current }: { current: Role }) {
  return (
    <div className={`role-band role-band--${current.toLowerCase()}`}>
      <p className="role-band__text">
        <span className="visually-hidden">Current role: </span>
        {current}
      </p>
    </div>
  )
}
