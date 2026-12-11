import { loadPage, onLiveChange, trackVisits } from '~/elysium/core';

/**
 * Nur im Browser:
 * - Besucherstatistik ohne Cookies (Statistiken im Backend)
 * - Live-Updates: Wird im Backend etwas veröffentlicht, zurückgezogen oder verschoben, lädt die gerade offene Seite
 *   ihre Daten neu – ohne dass Besucher neu laden müssen.
 * Beides bleibt in der Vorschau des Backends aus; dort kommen die Änderungen über die Bridge.
 */
export default defineNuxtPlugin(() => {
  const config = useElysiumConfig();
  const state = useElysiumState();
  const router = useRouter();
  trackVisits(config);
  onLiveChange(config, async () => {
    const path = router.currentRoute.value.path;
    const fresh = await loadPage(config, path);
    // Nur übernehmen, wenn die Seite noch offen ist – sonst landete sie auf der Adresse, zu der inzwischen gewechselt wurde
    if (fresh.kind === 'page' && router.currentRoute.value.path === path) state.value = fresh.data;
  });
});
