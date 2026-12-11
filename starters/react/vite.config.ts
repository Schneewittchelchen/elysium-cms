import { defineConfig, loadEnv, type ProxyOptions } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', 'VITE_');
  const cms = (env.VITE_ELYSIUM_URL || 'http://localhost:4000').replace(/\/+$/, '');
  const frontend = env.VITE_ELYSIUM_ENV ? `?frontend=${encodeURIComponent(env.VITE_ELYSIUM_ENV)}` : '';
  // sitemap.xml und robots.txt kommen aus dem CMS (mit der Domain dieses Frontends). Das gilt hier nur für
  // `npm run dev` und `npm run preview` – im Betrieb leitet der Webserver beide Adressen ans CMS weiter (siehe README).
  const passThrough = (file: string): ProxyOptions => ({ target: cms, changeOrigin: true, rewrite: () => `/${file}${frontend}` });
  const proxy = { '/sitemap.xml': passThrough('sitemap.xml'), '/robots.txt': passThrough('robots.txt') };

  return {
    plugins: [react()],
    resolve: { tsconfigPaths: true },
    server: { proxy },
    preview: { proxy },
  };
});
