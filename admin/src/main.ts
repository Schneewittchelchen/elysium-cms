import { createApp } from 'vue';
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import './styles/main.css';
import App from './App.vue';
import { router } from './router';

try {
  const theme = localStorage.getItem('mediend:theme');
  if (theme === '"light"' || theme === '"dark"') document.documentElement.dataset.theme = JSON.parse(theme);
} catch {
  /* ignore */
}

createApp(App).use(router).mount('#app');
