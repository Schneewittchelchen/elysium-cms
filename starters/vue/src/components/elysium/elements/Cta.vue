<script setup lang="ts">
import type { CtaData } from '@/types/elysium';

defineProps<{ data: CtaData; fp?: string }>();
</script>

<template>
  <section class="container cta-wrap">
    <div class="cta" :class="`tone-${data.tone ?? 'light'}`">
      <div class="cta-copy">
        <h2 :data-elysium-field="`${fp ?? ''}title`">{{ data.title }}</h2>
        <p v-if="data.text" :data-elysium-field="`${fp ?? ''}text`">{{ data.text }}</p>
      </div>
      <ElysiumLink v-if="data.buttonLabel && data.link" :link="data.link" class="btn btn-inverse" :data-elysium-field="`${fp ?? ''}buttonLabel`">{{ data.buttonLabel }}</ElysiumLink>
    </div>
  </section>
</template>
