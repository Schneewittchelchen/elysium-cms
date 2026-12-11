<script setup lang="ts">
import type { TextImageData } from '~/types/elysium';

defineProps<{ data: TextImageData; fp?: string }>();
</script>

<template>
  <section class="container split" :class="{ reverse: data.imagePosition === 'right' }">
    <div class="split-media">
      <ElysiumImage :image="data.image" :width="900" :ratio="4 / 3" sizes="(min-width: 900px) 50vw, 100vw" />
    </div>
    <div class="split-copy">
      <h2 v-if="data.headline" :data-elysium-field="`${fp ?? ''}headline`">{{ data.headline }}</h2>
      <ElysiumRichText v-if="data.body" :doc="data.body" :field="`${fp ?? ''}body`" />
    </div>
  </section>
</template>
