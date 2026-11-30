import { Component, Fragment, type ErrorInfo, type ReactNode } from 'react'

interface Props {
  children: ReactNode
  label: string
  resetKey?: string | number
  compact?: boolean
}

interface State {
  error: Error | null
  nonce: number
}

export default class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, nonce: 0 }

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`[visualization:${this.props.label}]`, error, info.componentStack)
  }

  componentDidUpdate(previous: Props) {
    if (this.state.error && previous.resetKey !== this.props.resetKey) this.reset()
  }

  reset = () => this.setState((state) => ({ error: null, nonce: state.nonce + 1 }))

  render() {
    if (this.state.error) {
      return (
        <div
          className={`flex flex-col items-center justify-center gap-2 bg-white p-4 text-center text-ink ${
            this.props.compact ? 'h-full min-h-[120px]' : 'min-h-[240px] flex-1'
          }`}
          role="alert"
        >
          <div className="font-mono text-[10.5px] uppercase tracking-[0.14em] text-amber-700">Visualization unavailable</div>
          <div className="max-w-sm text-[11px] leading-relaxed text-muted">
            {this.props.label} stopped rendering. The rest of the workspace is still usable.
          </div>
          <button
            type="button"
            onClick={this.reset}
            className="mt-1 rounded-md border border-slate-300 px-2.5 py-1 text-[11.5px] text-ink hover:border-slate-300 hover:text-ink"
          >
            Reload visualization
          </button>
        </div>
      )
    }
    return <Fragment key={this.state.nonce}>{this.props.children}</Fragment>
  }
}
