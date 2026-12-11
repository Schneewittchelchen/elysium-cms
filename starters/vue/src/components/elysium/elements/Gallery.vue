<script setup lang="ts">
import { computed } from 'vue';
import { galleryLayout } from '@/elysium/core';
import type { GalleryData } from '@/types/elysium';

const props = defineProps<{ data: GalleryData; fp?: string }>();
const layout = computed(() => galleryLayout(props.data.images?.length ?? 0));
</script>

<template>
  <section class="container gallery">
    <div v-if="data.headline" class="section-head">
      <h2 :data-elysium-field="`${fp ?? ''}headline`">{{ data.headline }}</h2>
    </div>
    <div class="gallery-grid" :class="{ featured: layout.featured, wide: layout.columns === 1 }" :style="{ '--columns': layout.columns }">
      <figure v-for="(item, i) in data.images ?? []" :key="item._uid ?? i">
        <ElysiumImage :image="item.image" :width="900" :ratio="1" sizes="(min-width: 900px) 40vw, 100vw" />
        <figcaption v-if="item.caption" :data-elysium-field="`${fp ?? ''}images.${i}.caption`">{{ item.caption }}</figcaption>
      </figure>
    </div>
  </section>
</template>
