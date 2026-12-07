import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// Dev: `npm run dev:api` runs the Worker + Durable Object on :8787 and Vite proxies /api to it.
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api': { target: 'http://127.0.0.1:8787', ws: true, changeOrigin: true },
    },
  },
  build: { outDir: 'dist' },
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
  },
});
