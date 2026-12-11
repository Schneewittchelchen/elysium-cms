<script setup lang="ts">
import type { TextData } from '~/types/elysium';

defineProps<{ data: TextData; fp?: string }>();
</script>

<template>
  <section class="container narrow">
    <h2 v-if="data.headline" :data-elysium-field="`${fp ?? ''}headline`">{{ data.headline }}</h2>
    <ElysiumRichText v-if="data.body" :doc="data.body" :field="`${fp ?? ''}body`" />
  </section>
</template>
