import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';

// Dev-only proxy so the Vite server can talk to a locally running
// API server + wwt without CORS friction. In production everything is
// same-origin behind the ingress.
export default defineConfig({
  test: {
    // Let jsdom provide browser storage instead of Node's process-wide implementation.
    execArgv: ['--no-experimental-webstorage'],
  },
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    proxy: {
      '/api': 'http://localhost:8080',
      '/ws': { target: 'ws://localhost:8081', ws: true },
      // KasmVNC sessions: whole client app + its WebSocket, see wwt.
      '/kasm': { target: 'http://localhost:8081', ws: true },
    },
  },
});
