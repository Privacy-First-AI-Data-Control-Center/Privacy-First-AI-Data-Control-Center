import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './index.css';
import { tokenStorage } from './lib/api';

// Remove credentials left by older versions.
tokenStorage.clear();

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  void navigator.serviceWorker.register('/sw.js').catch(() => { /* dashboard remains network-only */ });
}
const rootEl = document.getElementById('root');
if (!rootEl) {
  throw new Error('Root mount element #root was not found');
}

createRoot(rootEl).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
