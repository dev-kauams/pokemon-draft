import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Em dev o browser fala só com o Vite (5173): HTTP e WebSocket são proxados
// para a API (3000), mantendo o cookie de sessão same-origin.
const API_ORIGIN = process.env.VITE_API_ORIGIN ?? 'http://127.0.0.1:3000';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': { target: API_ORIGIN, changeOrigin: true },
      '/socket.io': { target: API_ORIGIN, changeOrigin: true, ws: true },
    },
  },
});
