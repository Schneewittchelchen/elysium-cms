<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { PhSignpost } from '@phosphor-icons/vue';
import { markTourSeen, offerFor, setToursOffered, startTour, tourState, type TourDef } from '../lib/tours';
import { session } from '../lib/session';
import { toast } from '../lib/ui';

/**
 * Bietet beim ersten Besuch eines Bereichs dessen Führung an – ruhig unten rechts, ohne die Arbeit zu unterbrechen.
 * Jede Führung wird nur einmal angeboten: Wer das Angebot gesehen hat und weitergeht, bekommt es nicht wieder.
 * Ansehen lässt sich jede Führung jederzeit unter „Mein Konto“.
 */
const route = useRoute();
const offer = ref<TourDef | null>(null);
let timer = 0;

watch(
  () => [route.path, tourState.active, session.user?.tours],
  () => {
    window.clearTimeout(timer);
    const next = offerFor(route.path);
    const shown = offer.value;
    if (next && shown?.id === next.id) return;
    offer.value = null;
    // Gesehen und weitergegangen (nicht gestartet): Das war das eine Angebot
    if (shown && !tourState.active) markTourSeen(shown.id);
    // Erst wenn die Ansicht steht – wer nur durchklickt, sieht nichts aufblitzen
    if (next) timer = window.setTimeout(() => (offer.value = offerFor(route.path)), 900);
  },
  { immediate: true },
);
onBeforeUnmount(() => window.clearTimeout(timer));

function start() {
  const id = offer.value!.id;
  offer.value = null;
  startTour(id);
}
function never() {
  setToursOffered(false);
  toast.success('Führungen werden nicht mehr angeboten – du findest sie weiter unter „Mein Konto“');
}
</script>

<template>
  <!-- Der Rahmen steht immer da: So wird das Angebot vorgelesen, wenn es erscheint -->
  <div aria-live="polite">
    <!-- In „Visuell bearbeiten“ höher: Unten liegt dort die Leiste zum Speichern -->
    <section
      v-if="offer"
      class="fixed right-4 z-[60] sm:right-6 w-[340px] max-w-[calc(100vw-32px)] animate-pop rounded-[16px] border border-line bg-paper p-5 shadow-pop"
      :class="route.path.startsWith('/visual/') ? 'bottom-24' : 'bottom-6'"
      aria-labelledby="tour-offer-title"
    >
      <h2 id="tour-offer-title" class="flex items-center gap-2 text-[15.5px] font-semibold"><PhSignpost :size="18" class="shrink-0 text-brand" /> {{ `Kurze Führung durch „${offer.name}“?` }}</h2>
      <p class="mt-1.5 text-[14.5px] leading-relaxed text-ink-2">{{ offer.about }}</p>
      <div class="mt-4 flex items-center gap-2">
        <button type="button" class="btn btn-primary btn-sm" @click="start">Führung starten</button>
        <button type="button" class="btn btn-ghost btn-sm" @click="markTourSeen(offer.id)">Nicht jetzt</button>
      </div>
      <button type="button" class="mt-3 text-[13px] text-ink-3 hover:text-ink hover:underline" @click="never">Keine Führungen mehr anbieten</button>
    </section>
  </div>
</template>
