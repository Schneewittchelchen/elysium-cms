// Zuerst: Einstellungen aus der Zeit, als das Projekt noch „Mediend“ hieß, übernehmen
import './lib/legacy-storage';
import { createApp } from 'vue';
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import './styles/main.css';
import App from './App.vue';
import { router } from './router';
import { t } from './lib/i18n';
import { toast } from './lib/ui';
import { unsavedWarning } from './lib/unsaved';
import { mayReloadNow, noteReload, sessionStore, takeReloadNotice } from './lib/stale-app';

try {
  const theme = localStorage.getItem('elysium:theme');
  if (theme === '"light"' || theme === '"dark"') document.documentElement.dataset.theme = JSON.parse(theme);
} catch {
  /* ignore */
}

// Ungespeicherte Änderungen in einem Editor: Der Browser fragt nach, bevor der Tab schließt oder neu lädt
window.addEventListener('beforeunload', unsavedWarning);
// Nach einem Update fehlen Teile der alten Oberfläche: einmal neu laden (siehe router.ts und lib/stale-app.ts)
window.addEventListener('vite:preloadError', (event) => {
  if (!mayReloadNow(sessionStore(), Date.now())) return;
  event.preventDefault();
  noteReload(sessionStore());
  location.reload();
});

const app = createApp(App);
// Die Vorlagen rufen $t auf – beim Bauen eingesetzt (admin/i18n/transform.mjs)
app.config.globalProperties.$t = t;
app.use(router).mount('#app');
if (takeReloadNotice(sessionStore())) toast.success('Elysium CMS wurde aktualisiert – die Seite wurde dafür neu geladen.');
