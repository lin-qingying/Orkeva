import { localPorts } from '@orkeva/shared';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const host = '127.0.0.1';
const headers = { 'Content-Security-Policy': "frame-ancestors 'self'", 'Referrer-Policy': 'same-origin' };

export default defineConfig(({ command }) => {
  const { api, web } = localPorts(process.env, command === 'serve');
  return {
    plugins: [react(), tailwindcss()],
    build: {
      chunkSizeWarningLimit: 1600,
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('node_modules/elkjs')) return 'elkjs';
            if (id.includes('node_modules/@xyflow')) return 'xyflow';
            if (id.includes('node_modules/lucide-react')) return 'lucide';
            if (id.includes('node_modules/react') || id.includes('node_modules/zustand')) {
              return 'react-vendor';
            }
            return undefined;
          },
        },
      },
    },
    server: {
      host,
      port: web,
      strictPort: true,
      cors: false,
      headers,
      // Keep the browser Host and Origin intact for the local session checks.
      proxy: {
        '/api': { target: `http://${host}:${api}`, changeOrigin: false },
        '/ws': { target: `ws://${host}:${api}`, changeOrigin: false, ws: true },
      },
    },
    preview: { host, port: web, strictPort: true, cors: false, headers },
  };
});
