<script setup lang="ts">
import { PhTreeStructure } from '@phosphor-icons/vue';
import EmptyState from '../components/EmptyState.vue';
import { pageStore } from '../lib/stores';
</script>

<template>
  <div class="grid h-full place-items-center">
    <EmptyState
      :icon="PhTreeStructure"
      :title="pageStore.pages.length ? 'Wähle eine Seite aus' : 'Noch keine Seiten'"
      :text="
        pageStore.pages.length
          ? 'Klicke links im Seitenbaum auf eine Seite, um ihre Inhalte zu bearbeiten. Per Drag & Drop verschiebst du Seiten – davor, dahinter oder hinein.'
          : 'Lege oben links mit „Neu“ deine erste Seite an.'
      "
    />
  </div>
</template>
