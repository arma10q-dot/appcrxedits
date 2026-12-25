import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import { App } from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import { initContentGuard } from './lib/contentGuard';
import './index.css';

// Avoid immediate auto-reload so updates never kick users out mid-edit
if (import.meta.env.PROD) {
  registerSW({ immediate: false });
}

initContentGuard();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>
);
