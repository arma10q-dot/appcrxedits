import { Component, type ErrorInfo, type ReactNode } from 'react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo) {
    // Kept quiet so internal details are not exposed in the UI or console.
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[#090B0E] text-[#F1F5F9] flex flex-col items-center justify-center p-6 text-center gap-4">
          <h1 className="text-lg font-semibold">Ocurrió un problema inesperado</h1>
          <p className="text-sm text-[#94A3B8] max-w-md">
            Intenta volver a la vista del editor sin recargar la página. Si el problema continúa,
            recarga manualmente.
          </p>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => this.setState({ hasError: false })}
              className="px-4 py-2 rounded-md bg-[#F43F2C] text-white text-xs font-semibold hover:bg-[#FF5542] cursor-pointer"
            >
              Volver al editor
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2 rounded-md border border-[#2D3645] text-[#E2E8F0] text-xs font-medium hover:bg-[#1B222D] cursor-pointer"
            >
              Recargar app
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
