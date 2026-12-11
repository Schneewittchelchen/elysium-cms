<script setup lang="ts">
import type { HeroData } from '@/types/elysium';

/** fp: Feldpfad-Präfix – nur gesetzt, wenn das Element verschachtelt ist (für die Inline-Bearbeitung) */
defineProps<{ data: HeroData; fp?: string }>();
</script>

<template>
  <section class="hero" :class="{ plain: !data.image }">
    <div class="container hero-grid">
      <div class="hero-copy">
        <h1 :data-elysium-field="`${fp ?? ''}headline`">{{ data.headline }}</h1>
        <p v-if="data.subline" class="lead" :data-elysium-field="`${fp ?? ''}subline`">{{ data.subline }}</p>
        <ElysiumLink v-if="data.ctaLabel && data.ctaLink" :link="data.ctaLink" class="btn" :data-elysium-field="`${fp ?? ''}ctaLabel`">{{ data.ctaLabel }}</ElysiumLink>
      </div>
      <div v-if="data.image" class="hero-media">
        <ElysiumImage :image="data.image" :width="1100" :ratio="1" sizes="(min-width: 900px) 46vw, 100vw" eager />
      </div>
    </div>
  </section>
</template>
