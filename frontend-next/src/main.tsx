import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@/i18n';
import '@/index.css';
import { App } from '@/App';
import { applyTheme, storedTheme } from '@/lib/theme';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('missing #root element');
}

// Before the first render: App's effect alone would paint it light first.
applyTheme(storedTheme());

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
