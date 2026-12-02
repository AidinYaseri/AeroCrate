import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
  onHome: () => void;
}
interface State {
  error: Error | null;
}

/** Keeps one broken screen from blanking the whole app; shows what happened and a way out. */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Aero Crate screen error', error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="empty crash" role="alert">
        <h3>This screen ran into a problem</h3>
        <p>Your library and sets are safe. Reload to try again, or go back to Home.</p>
        <div className="empty-actions">
          <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>
            Reload
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => {
              this.setState({ error: null });
              this.props.onHome();
            }}
          >
            Go to Home
          </button>
        </div>
        <details>
          <summary>Technical details</summary>
          <pre>{String(error.stack ?? error.message).slice(0, 2000)}</pre>
        </details>
      </div>
    );
  }
}
