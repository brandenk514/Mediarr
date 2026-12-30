import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { pdfjsAssets } from './pdfjs-assets';

export default defineConfig({
  plugins: [react(), tailwindcss(), pdfjsAssets()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        // changeOrigin is intentionally NOT set: the server's Origin/Host
        // CSRF guard compares the browser Origin against the forwarded Host
        // header, so Host must stay localhost:5173 in development.
        target: 'http://localhost:3001',
      },
    },
  },
});