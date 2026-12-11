import { createApp } from 'vue';
import { loadPage, onLiveChange, trackVisits } from '@/elysium/core';
import { useElysiumConfig, useElysiumState } from '@/composables/elysium';
import { currentTicket, router } from '@/router';
import App from '@/App.vue';
import ElysiumElements from '@/components/elysium/Elements.vue';
import ElysiumRichText from '@/components/elysium/RichText.vue';
import ElysiumLink from '@/components/elysium/Link.vue';
import ElysiumImage from '@/components/elysium/Image.vue';
import '@/assets/main.css';

const app = createApp(App);
app.use(router);
// Global angemeldet: Element-Komponenten verwenden sie ohne Import (Typen dazu in components.d.ts)
app.component('ElysiumElements', ElysiumElements);
app.component('ElysiumRichText', ElysiumRichText);
app.component('ElysiumLink', ElysiumLink);
app.component('ElysiumImage', ElysiumImage);

/**
 * - Besucherstatistik ohne Cookies (Statistiken im Backend)
 * - Live-Updates: Wird im Backend etwas veröffentlicht, zurückgezogen oder verschoben, lädt die gerade offene Seite
 *   ihre Daten neu – ohne dass Besucher neu laden müssen.
 * Beides bleibt in der Vorschau des Backends aus; dort kommen die Änderungen über die Bridge.
 */
const config = useElysiumConfig();
const state = useElysiumState();
trackVisits(config);
onLiveChange(config, async () => {
  const path = router.currentRoute.value.path;
  const ticket = currentTicket();
  const fresh = await loadPage(config, path);
  // Inzwischen auf eine andere Seite gewechselt (oder unterwegs dorthin)? Dann gehören diese Daten nicht mehr dazu.
  if (fresh.kind === 'page' && router.currentRoute.value.path === path && currentTicket() === ticket) state.value = fresh.data;
});

app.mount('#app');
