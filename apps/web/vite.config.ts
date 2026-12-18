import { localPorts } from '@orkeva/shared';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const host = '127.0.0.1';
const headers = { 'Content-Security-Policy': "frame-ancestors 'self'", 'Referrer-Policy': 'same-origin' };

export default defineConfig(({ command, mode }) => {
  const { api, web } = localPorts(process.env, command === 'serve');
  const preview = command === 'build' && mode === 'verified-canvas-preview' &&
    loadEnv(mode, process.cwd(), 'VITE_').VITE_VERIFIED_CANVAS === '1';
  return {
    plugins: [react(), tailwindcss(), {
      name: 'orkeva-preview-package-marker',
      apply: 'build',
      generateBundle() {
        if (!preview) return;
        this.emitFile({
          type: 'asset', fileName: 'orkeva-verified-canvas-preview.json',
          source: JSON.stringify({ format: 1, profile: 'orkeva-verified-canvas-preview' }),
        });
      },
    }],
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
