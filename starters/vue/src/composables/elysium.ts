import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { connectEditor, isPreview, type ElysiumConfig } from '@/elysium/core';
import type { ElysiumPageResponse } from '@/types/elysium';

/** Wo das CMS läuft – aus der .env (VITE_ELYSIUM_URL und VITE_ELYSIUM_ENV) */
export function useElysiumConfig(): ElysiumConfig {
  return {
    url: import.meta.env.VITE_ELYSIUM_URL || 'http://localhost:4000',
    env: import.meta.env.VITE_ELYSIUM_ENV || undefined,
  };
}

/**
 * Aktuelle Seite – geteilt zwischen Seite und Layout (Navigation, Sprachumschalter).
 * Ein einfaches ref auf Modulebene genügt: die App läuft nur im Browser, also gibt es genau einen Besucher.
 */
const state = ref<ElysiumPageResponse | null>(null);
export const useElysiumState = () => state;

/**
 * Seite im Template verwenden. Geladen wird sie vorher im Router (`router.ts`, vor jeder Navigation),
 * damit Layout und Seite schon beim ersten Rendern dieselben Daten haben.
 * In der Vorschau des Backends übernimmt sie ungespeicherte Änderungen aus dem Editor.
 */
export function useElysiumPage() {
  const route = useRoute();
  const inPreview = computed(() => isPreview(route.query));

  const config = useElysiumConfig();
  let off: (() => void) | undefined;
  onMounted(() => {
    off = connectEditor(config, (json) => {
      state.value = json;
    });
  });
  onBeforeUnmount(() => off?.());

  return { data: state, inPreview };
}
