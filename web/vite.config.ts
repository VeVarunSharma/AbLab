import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      // FastAPI backend (ablab core) — REST control plane
      '/api': {
        target: 'http://localhost:8000',
        changeOrigin: true,
      },
      // FastAPI backend — run event stream
      '/ws': {
        target: 'ws://localhost:8000',
        ws: true,
      },
    },
  },
});
