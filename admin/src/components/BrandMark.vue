<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { session } from '../lib/session';

/**
 * Logo oben links und auf der Anmeldeseite: das eigene Logo aus den Einstellungen, sonst das Elysium-CMS-Zeichen.
 * `compact` (eingeklappte Navigation): quadratischer Platz – dort erscheint das Favicon bzw. das verkleinerte Logo.
 */
const props = withDefaults(defineProps<{ size?: number; wordmark?: boolean; compact?: boolean }>(), { size: 28, wordmark: false, compact: false });
/** Form des gezeigten Zeichens: „wide“ = Schriftzug-Logo (braucht keinen Namen daneben), „square“ = Bildmarke, „default“ = Elysium CMS */
const emit = defineEmits<{ shape: [shape: 'default' | 'square' | 'wide'] }>();

// Eingeklappt ist nur Platz für ein Quadrat: dort das Favicon zeigen (falls gesetzt), sonst das verkleinerte Logo
const src = computed(() => (props.compact ? (session.faviconUrl ?? session.logoUrl) : session.logoUrl));

// Lässt sich das Bild nicht laden (z. B. Datei gelöscht), fällt die Anzeige auf den Standard zurück
const broken = ref(false);
watch(
  src,
  (url) => {
    broken.value = false;
    if (!url) emit('shape', 'default');
  },
  { immediate: true },
);
function onLoad(e: Event) {
  const img = e.target as HTMLImageElement;
  emit('shape', img.naturalWidth / Math.max(1, img.naturalHeight) > 1.6 ? 'wide' : 'square');
}
function onError() {
  broken.value = true;
  emit('shape', 'default');
}
</script>

<template>
  <span class="inline-flex items-center gap-2">
    <img
      v-if="src && !broken"
      :src="src"
      :alt="session.siteName || 'Logo'"
      class="shrink-0 object-contain"
      :style="{ height: `${props.size}px`, maxWidth: `${props.compact ? props.size * 1.3 : props.size * 4.5}px` }"
      @load="onLoad"
      @error="onError"
    />
    <svg v-else :width="size" :height="size" viewBox="0 0 32 32" aria-hidden="true" class="shrink-0">
      <rect width="32" height="32" rx="9" fill="var(--brand)" />
      <path
        d="M21.5 10.5h-9.5v11h9.5M12 16h7.5"
        fill="none"
        stroke="var(--on-brand)"
        stroke-width="2.4"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
    <span v-if="wordmark" class="text-[18px] leading-none font-semibold tracking-[-0.03em] text-ink">Elysium CMS</span>
  </span>
</template>
