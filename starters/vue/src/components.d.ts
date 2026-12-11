/**
 * Diese Komponenten sind in main.ts global angemeldet – jede Element-Komponente kann sie ohne Import verwenden.
 * Die Angaben hier sorgen dafür, dass `npm run typecheck` und der Editor ihre Props trotzdem kennen.
 */
export {};

declare module 'vue' {
  export interface GlobalComponents {
    ElysiumElements: (typeof import('./components/elysium/Elements.vue'))['default'];
    ElysiumRichText: (typeof import('./components/elysium/RichText.vue'))['default'];
    ElysiumLink: (typeof import('./components/elysium/Link.vue'))['default'];
    ElysiumImage: (typeof import('./components/elysium/Image.vue'))['default'];
  }
}
