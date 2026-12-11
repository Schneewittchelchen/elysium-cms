import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

// https://vite.dev/config/
export default defineConfig({
  plugins: [vue()],
  resolve: {
    // „@/…“ zeigt auf src/ – dieselbe Abkürzung steht für den Editor in tsconfig.json
    alias: { '@': '/src' },
  },
});
