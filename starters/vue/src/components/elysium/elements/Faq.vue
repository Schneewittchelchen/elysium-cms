<script setup lang="ts">
import type { FaqData } from '@/types/elysium';

defineProps<{ data: FaqData; fp?: string }>();
</script>

<template>
  <section class="container faq" :class="{ single: !data.headline }">
    <h2 v-if="data.headline" :data-elysium-field="`${fp ?? ''}headline`">{{ data.headline }}</h2>
    <div class="faq-list">
      <details v-for="(item, i) in data.items ?? []" :key="item._uid ?? i">
        <summary><span :data-elysium-field="`${fp ?? ''}items.${i}.question`">{{ item.question }}</span></summary>
        <p :data-elysium-field="`${fp ?? ''}items.${i}.answer`">{{ item.answer }}</p>
      </details>
    </div>
  </section>
</template>
