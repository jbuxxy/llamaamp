// Last line of defense: a bug while drawing a screen would otherwise leave the whole app blank (in the car, with no way
// back but the browser's own reload button). Music keeps playing behind this, since the audio engine doesn't live in React.
import { Component, type ErrorInfo, type ReactNode } from 'react'
import { diag } from '../lib/driving'

export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(error, info.componentStack)
    diag('crash', { message: error.message.slice(0, 200), where: info.componentStack?.split('\n')[1]?.trim().slice(0, 120) })
  }

  render() {
    if (!this.state.failed) return this.props.children
    return (
      <div role="alert" className="grid min-h-dvh place-items-center bg-canvas p-6 text-center text-fg">
        <div className="max-w-md">
          <h1 className="font-display text-5xl">Something Went Wrong</h1>
          <p className="mt-3 text-lg text-fg-2">This screen hit a bug. Reloading should bring it back.</p>
          <button type="button" onClick={() => location.reload()} className="touch-lg font-display mt-6 rounded-full bg-brand px-10 py-4 text-2xl text-black active:scale-95">
            Reload
          </button>
        </div>
      </div>
    )
  }
}
