import React, { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { AuthActionPage } from './components/AuthActionPage';
import './auth-action.css';

interface ErrorBoundaryState {
  hasError: boolean;
}

class AuthActionErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  render() {
    if (this.state.hasError) {
      return (
        <main className="auth-action-backdrop min-h-[100dvh] w-full flex items-center justify-center px-4 py-10">
          <div className="w-full max-w-[440px] bg-white border border-slate-200 rounded-2xl shadow-[0_20px_50px_-24px_rgba(15,23,42,0.18)] p-7 text-center">
            <h1 className="text-xl font-bold text-slate-900">Something went wrong</h1>
            <p className="mt-2 text-sm text-slate-600 leading-relaxed">
              We could not display this security page. Please open your email link again or return to Site Drop.
            </p>
            <a
              href="./"
              className="mt-6 inline-flex w-full items-center justify-center rounded-xl bg-orange-600 hover:bg-orange-700 text-white font-semibold text-sm min-h-[46px] px-4 transition-colors"
            >
              Return to SiteDrop
            </a>
          </div>
        </main>
      );
    }

    return this.props.children;
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AuthActionErrorBoundary>
      <AuthActionPage />
    </AuthActionErrorBoundary>
  </StrictMode>
);
