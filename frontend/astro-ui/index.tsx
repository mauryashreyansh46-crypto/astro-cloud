import React from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { App } from './App';

class PanelErrorBoundary extends React.Component<
    { children: React.ReactNode },
    { error: Error | null }
> {
    constructor(props: { children: React.ReactNode }) {
        super(props);
        this.state = { error: null };
    }

    static getDerivedStateFromError(error: Error) {
        return { error };
    }

    componentDidCatch(error: Error) {
        // Keep console trace for diagnostics without leaving a blank screen
        console.error('[Panel ErrorBoundary]', error);
    }

    render() {
        if (this.state.error) {
            return (
                <div
                    style={{
                        minHeight: '100vh',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        padding: 24,
                        background: '#070c0e',
                        color: '#e6f4f1',
                        fontFamily: 'system-ui, -apple-system, sans-serif',
                    }}
                >
                    <div
                        style={{
                            maxWidth: 460,
                            width: '100%',
                            padding: 24,
                            borderRadius: 16,
                            background: 'rgba(17, 25, 31, 0.96)',
                            border: '1px solid rgba(248, 113, 113, 0.35)',
                        }}
                    >
                        <h2 style={{ margin: '0 0 8px', fontSize: 18, color: '#fca5a5' }}>
                            Panel view encountered an error
                        </h2>
                        <p style={{ margin: '0 0 14px', fontSize: 13, color: '#94a3b8', lineHeight: 1.5 }}>
                            {this.state.error.message || 'Unexpected rendering error.'}
                        </p>
                        <div style={{ display: 'flex', gap: 10 }}>
                            <button
                                onClick={() => this.setState({ error: null })}
                                style={{
                                    padding: '8px 14px',
                                    borderRadius: 10,
                                    border: '1px solid rgba(148,163,184,0.3)',
                                    background: 'transparent',
                                    color: '#e6f4f1',
                                    cursor: 'pointer',
                                    fontWeight: 600,
                                }}
                            >
                                Try Again
                            </button>
                            <button
                                onClick={() => window.location.reload()}
                                style={{
                                    padding: '8px 14px',
                                    borderRadius: 10,
                                    border: 'none',
                                    background: '#10b981',
                                    color: '#052e16',
                                    cursor: 'pointer',
                                    fontWeight: 700,
                                }}
                            >
                                Reload Panel
                            </button>
                        </div>
                    </div>
                </div>
            );
        }
        return this.props.children;
    }
}

const rootEl = document.getElementById('app');
if (rootEl) {
    createRoot(rootEl).render(
        <PanelErrorBoundary>
            <App />
        </PanelErrorBoundary>
    );
}
