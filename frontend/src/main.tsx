import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@/i18n';
import '@/index.css';
import { App } from '@/App';
import { applyBranding, storedBranding } from '@/lib/branding';
import { applyTheme, storedTheme } from '@/lib/theme';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('missing #root element');
}

// Before the first render: App's effect alone would paint it light first.
applyTheme(storedTheme());
// The appearance last read here, likewise: the read under way would paint
// the portal's own first.
applyBranding(storedBranding());

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
