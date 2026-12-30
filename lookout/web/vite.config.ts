import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// In development the API runs on :3000 and Vite proxies /api to it, so the
// browser only ever talks to one origin, exactly as in production.
export default defineConfig({
  root: 'web',
  plugins: [react()],
  // assetsInlineLimit 0: the CSP allows fonts and images from 'self' only, and Vite would otherwise inline small files as data: URIs.
  build: { outDir: '../dist/web', emptyOutDir: true, assetsInlineLimit: 0 },
  server: { proxy: { '/api': 'http://localhost:3000' } },
});
