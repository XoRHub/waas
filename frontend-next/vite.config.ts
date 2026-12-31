import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';

// Dev-only proxy so the Vite server can talk to a locally running
// API server + wwt without CORS friction. In production everything is
// same-origin behind the ingress.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  test: {
    setupFiles: ['src/test/setup.ts'],
    // Node 25+ ships an experimental global localStorage that, without
    // --localstorage-file, is undefined and masks jsdom's in the workers.
    execArgv: ['--no-experimental-webstorage'],
    // The default 5 s is too short for the dialog tests on a loaded machine.
    testTimeout: 15000,
    // Style sheets are emptied in tests, but for the tokens: a test reads
    // them (?raw) against the copy lib/branding.ts holds.
    css: { include: /tokens\.css/ },
  },
  server: {
    // Tests read the settings catalogue, the wrapper page's script and the
    // api-server's audit calls, outside this package.
    fs: {
      allow: ['.', '../operator/pkg/params', '../wwt/internal/gateway', '../api-server/internal'],
    },
    proxy: {
      '/api': 'http://localhost:8080',
      '/ws': { target: 'ws://localhost:8081', ws: true },
      // KasmVNC and Selkies sessions: whole client app + its WebSocket, see wwt.
      '/p/kasmvnc': { target: 'http://localhost:8081', ws: true },
      '/p/selkies': { target: 'http://localhost:8081', ws: true },
      // The waas-agent's routes: files, and the kasmvnc audio WebSockets.
      '/p/agent': { target: 'http://localhost:8081', ws: true },
    },
  },
});
