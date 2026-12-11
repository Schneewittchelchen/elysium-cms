import { connectEditor, isPreview, type ElysiumConfig } from '~/elysium/core';
import type { ElysiumPageResponse } from '~/types/elysium';

/** Wo das CMS läuft – aus nuxt.config.ts bzw. NUXT_PUBLIC_ELYSIUM_URL und NUXT_PUBLIC_ELYSIUM_ENV */
export function useElysiumConfig(): ElysiumConfig {
  const { elysiumUrl, elysiumEnv } = useRuntimeConfig().public;
  return { url: elysiumUrl, env: elysiumEnv || undefined };
}

/** Aktuelle Seite – geteilt zwischen Seite und Layout (Navigation, Sprachumschalter) */
export const useElysiumState = () => useState<ElysiumPageResponse | null>('elysium-page', () => null);

/**
 * Seite im Template verwenden. Geladen wird sie vorher in der Middleware `elysium.global.ts`
 * (damit Layout und Seite schon beim ersten Rendern dieselben Daten haben).
 * In der Vorschau des Backends übernimmt sie ungespeicherte Änderungen aus dem Editor.
 */
export function useElysiumPage() {
  const state = useElysiumState();
  const route = useRoute();
  const inPreview = computed(() => isPreview(route.query));

  if (import.meta.client) {
    const config = useElysiumConfig();
    let off: (() => void) | undefined;
    onMounted(() => {
      off = connectEditor(config, (json) => {
        state.value = json;
      });
    });
    onBeforeUnmount(() => off?.());
  }

  return { data: state, inPreview };
}
