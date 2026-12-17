<script setup lang="ts">
import { computed } from 'vue';
import { fileUrl, imageAttrs, isImage } from '@/elysium/core';
import type { ElysiumMedia } from '@/types/elysium';

/** Bild aus dem CMS: WebP-Varianten in passenden Größen, Zuschnitt um den Fokuspunkt. Andere Dateien als Download-Link. */
const props = withDefaults(defineProps<{ image: ElysiumMedia | null; width?: number; ratio?: number; sizes?: string; eager?: boolean }>(), {
  width: 1200,
  sizes: '100vw',
});
const img = computed(() => (isImage(props.image) ? imageAttrs(props.image, { width: props.width, ratio: props.ratio, sizes: props.sizes }) : null));
// Andere Dateien: nur eine ungefährliche Adresse wird zum Link
const file = computed(() => fileUrl(props.image));
</script>

<template>
  <img
    v-if="img"
    :src="img.src"
    :srcset="img.srcset"
    :sizes="img.sizes"
    :alt="img.alt"
    :width="img.width"
    :height="img.height"
    :loading="eager ? 'eager' : 'lazy'"
    :style="{ objectPosition: img.objectPosition }"
    class="m-image"
  />
  <a v-else-if="image && file" :href="file" class="file-link" target="_blank" rel="noopener">{{ image.name }}</a>
</template>
