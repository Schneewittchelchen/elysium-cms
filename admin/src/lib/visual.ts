import { ref, watch } from 'vue';
import { storage } from './ui';

/**
 * Visuell bearbeiten: Der Seitenbaum lässt sich ausblenden, damit die Website mehr Platz bekommt. Die Wahl wird gemerkt.
 */
const store = storage<boolean>('visual-tree-hidden', false);
export const visualTreeHidden = ref(store.get());
watch(visualTreeHidden, (hidden) => store.set(hidden));
