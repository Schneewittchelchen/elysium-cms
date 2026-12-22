import { ref, watch } from 'vue';

/**
 * Eine Grenze für das ganze Backend (Tailwind `lg`): Darunter liegt die Navigation in einer ausklappbaren Leiste, und
 * Seitenbaum und Editor stehen nacheinander statt nebeneinander. In Klassen: `lg:` bzw. `max-lg:`.
 */
const media = window.matchMedia('(max-width: 1023.98px)');
export const compact = ref(media.matches);
media.addEventListener('change', () => (compact.value = media.matches));

/** Schmal: Ist die Navigation gerade ausgeklappt? */
export const navOpen = ref(false);
watch(compact, () => (navOpen.value = false));
