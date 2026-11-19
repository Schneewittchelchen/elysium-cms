<script setup lang="ts">
import { PhClipboardText, PhPlus, PhX } from '@phosphor-icons/vue';

/**
 * Einfüge-Zeile zwischen und nach Content-Elementen: überall derselbe gestrichelte Button.
 * Immer sichtbar und ruhig; beim Überfahren ändert sich nur die Farbe.
 */
defineProps<{
  /** Anzeigename der Zwischenablage – gesetzt = „Kopie einfügen“ wird angeboten */
  clipLabel?: string | null;
  pasting?: boolean;
  /** zeigt zusätzlich „Zwischenablage leeren“ (nur an einer Stelle nötig) */
  clearable?: boolean;
}>();
defineEmits<{ add: []; paste: []; clear: [] }>();

const dashed =
  'h-12 items-center rounded-md border border-dashed border-line-strong text-[14.5px] font-semibold text-ink-2 transition-colors duration-150';
const hover = 'hover:border-brand hover:bg-brand-softer hover:text-brand';
</script>

<template>
  <div class="flex gap-2 py-2">
    <button type="button" :class="[dashed, hover, 'flex min-w-0 flex-1 justify-center gap-2']" @click="$emit('add')">
      <PhPlus :size="15" weight="bold" /> Element hinzufügen
    </button>
    <!-- Zwischenablage: zusätzlich „Kopie einfügen“, solange etwas kopiert ist -->
    <div v-if="clipLabel" :class="[dashed, 'flex max-w-[50%] min-w-0 hover:border-brand']">
      <button
        type="button"
        class="flex h-full min-w-0 items-center gap-2 rounded-md px-4 hover:text-brand"
        :disabled="pasting"
        :title="`Einfügen: ${clipLabel}`"
        @click="$emit('paste')"
      >
        <PhClipboardText :size="16" class="shrink-0" />
        <span class="shrink-0">Kopie einfügen</span>
        <span v-if="clearable" class="truncate font-normal text-ink-3">{{ clipLabel }}</span>
      </button>
      <button
        v-if="clearable"
        type="button"
        class="icon-btn icon-btn-sm mr-1.5 -ml-2 shrink-0"
        title="Zwischenablage leeren"
        aria-label="Zwischenablage leeren"
        @click="$emit('clear')"
      >
        <PhX :size="13" />
      </button>
    </div>
  </div>
</template>
