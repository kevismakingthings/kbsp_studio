import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Two pages from one build: index.html is the computer app, mobile.html the phone app.
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: { port: 5173, strictPort: true },
  build: {
    target: 'safari15',
    outDir: 'dist',
    emptyOutDir: true,
    chunkSizeWarningLimit: 4000,
    rollupOptions: { input: { main: 'index.html', mobile: 'mobile.html' } },
  },
});
