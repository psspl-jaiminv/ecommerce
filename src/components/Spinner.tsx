/** Full-page status shown while the session is being restored. */
export function SessionLoading() {
  return (
    <div className="session-loading" role="status">
      <span className="spinner" aria-hidden="true" />
      <span>Loading…</span>
    </div>
  )
}
