import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import tailwindcss from '@tailwindcss/vite';
// Macht die deutschen Texte der Oberfläche übersetzbar (Sprache je Benutzer unter „Mein Konto“) – siehe i18n/transform.mjs
import uiLanguages from './i18n/plugin.mjs';

const backend = process.env.ELYSIUM_BACKEND ?? 'http://127.0.0.1:4000';

export default defineConfig({
  base: '/admin/',
  // Laufen zwei Dev-Server aus diesem Ordner (z. B. eine zweite Testinstanz auf anderem Port), braucht jeder seinen
  // eigenen Zwischenspeicher – sonst macht der eine dem anderen die vorgebauten Abhängigkeiten ungültig.
  cacheDir: process.env.ELYSIUM_VITE_CACHE ?? 'node_modules/.vite',
  plugins: [uiLanguages(), vue(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      '/api': { target: backend, changeOrigin: false },
      '/uploads': { target: backend, changeOrigin: false },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    chunkSizeWarningLimit: 900,
  },
});
