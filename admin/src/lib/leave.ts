import { onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router';

/**
 * Vor dem Verlassen eines Editors fragen. `onBeforeRouteLeave` allein reicht nicht: Der Wechsel von einer Seite (einem
 * Eintrag, einem Inhaltstyp) zur nächsten bleibt auf derselben Route, der Editor wird trotzdem neu aufgebaut.
 */
export function guardLeave(ask: () => boolean | Promise<boolean>): void {
  onBeforeRouteLeave(ask);
  onBeforeRouteUpdate((to, from) => to.path === from.path || ask());
}
