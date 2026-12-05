import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The hosted site (web/hosted): onboarding plus the same dashboard, as ordinary static files.
// `node hosted/build.mjs` runs this and then adds the Python runtime beside the output.
export default defineConfig({
  root: 'hosted',
  publicDir: 'public',
  plugins: [react()],
  define: { 'process.env.NODE_ENV': '"production"' },
  build: { outDir: '../hosted-dist', emptyOutDir: true, sourcemap: false },
});
