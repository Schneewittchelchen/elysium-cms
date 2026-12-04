// Zuerst: Einstellungen aus der Zeit, als das Projekt noch „Mediend“ hieß, übernehmen
import './lib/legacy-storage';
import { createApp } from 'vue';
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import './styles/main.css';
import App from './App.vue';
import { router } from './router';
import { t } from './lib/i18n';

try {
  const theme = localStorage.getItem('elysium:theme');
  if (theme === '"light"' || theme === '"dark"') document.documentElement.dataset.theme = JSON.parse(theme);
} catch {
  /* ignore */
}

const app = createApp(App);
// Die Vorlagen rufen $t auf – beim Bauen eingesetzt (admin/i18n/transform.mjs)
app.config.globalProperties.$t = t;
app.use(router).mount('#app');
