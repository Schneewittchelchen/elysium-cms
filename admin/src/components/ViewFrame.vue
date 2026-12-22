<script setup lang="ts">
// @container: Raster in den Ansichten richten sich nach dem Platz neben der Navigation (`@2xl:` …), nicht nach der Fensterbreite
// `medium`: Bereiche, deren Reiter Formulare und Tabellen mischen (Einstellungen) – alle Reiter gleich breit, nichts springt
withDefaults(defineProps<{ width?: 'narrow' | 'medium' | 'normal' | 'wide' }>(), { width: 'normal' });
</script>

<template>
  <div class="relative h-full overflow-y-auto [scrollbar-gutter:stable]">
    <div
      class="@container mx-auto px-4 pt-6 pb-16 sm:px-8 sm:pt-12 sm:pb-20 lg:px-14"
      :class="{ 'max-w-[860px]': width === 'narrow', 'max-w-[1080px]': width === 'medium', 'max-w-[1240px]': width === 'normal', 'max-w-[1520px]': width === 'wide' }"
    >
      <slot />
    </div>
  </div>
</template>
