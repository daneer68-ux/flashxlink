import React from 'react';

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean; error: Error | null }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    console.error('ErrorBoundary caught error:', error, errorInfo);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[#0A0B0E] text-white flex flex-col items-center justify-center p-6 text-center">
          <div className="w-16 h-16 bg-[#FF7A00]/20 text-[#FF7A00] rounded-3xl flex items-center justify-center mb-4 text-2xl font-bold">
            ⚡
          </div>
          <h2 className="text-2xl font-bold mb-2">FlashLink X Encountered an Issue</h2>
          <p className="text-slate-400 max-w-md mb-6 text-sm">
            {this.state.error?.message || 'An unexpected runtime state occurred.'}
          </p>
          <button
            onClick={() => window.location.reload()}
            className="px-6 py-3 bg-[#FF7A00] text-white rounded-2xl font-semibold shadow-flash-glow"
          >
            Reload Application
          </button>
        </div>
      );
    }

    return this.props.children;
  }
}
