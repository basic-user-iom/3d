import { useAppStore } from '../store/useAppStore'
import './Toast.css'

export default function Toast() {
  const { error, setError, loading, progress, loadingMessage } = useAppStore()

  if (!error && !loading) return null

  return (
    <div className="toast-container">
      {error && (
        <div className="toast error" role="alert" aria-live="assertive" aria-atomic="true">
          <span className="toast-icon">❌</span>
          <span className="toast-message">{error}</span>
          <button
            className="toast-close"
            onClick={() => setError(null)}
            aria-label="Dismiss error"
          >
            ×
          </button>
        </div>
      )}
      {loading && (
        <div className="toast loading" role="status" aria-live="polite" aria-atomic="true">
          <span className="toast-icon">⏳</span>
          <span className="toast-message">
            {loadingMessage || 'Loading model...'}
            {progress > 0 && ` ${progress.toFixed(1)}%`}
          </span>
          {progress > 0 && (
            <div
              className="progress-bar"
              role="progressbar"
              aria-label={loadingMessage || 'Loading model'}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.max(0, Math.min(100, progress))}
            >
              <div className="progress-fill" style={{ width: `${progress}%` }} />
            </div>
          )}
        </div>
      )}
    </div>
  )
}

