<script setup lang="ts">
import { PhMonitorPlay } from '@phosphor-icons/vue';
import EmptyState from '../components/EmptyState.vue';
</script>

<template>
  <div class="grid h-full place-items-center">
    <EmptyState
      :icon="PhMonitorPlay"
      title="Wähle eine Seite"
      text="Die Seite erscheint hier so, wie dein Frontend sie zeigt. Klick auf ein Element, um es direkt zu bearbeiten – Änderungen siehst du beim Tippen."
    />
  </div>
</template>
