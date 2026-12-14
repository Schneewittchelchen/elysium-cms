<script setup lang="ts">
import { computed } from 'vue';
import { RouterLink } from 'vue-router';
import { isCurrentUrl, linkPageTarget, pageHead } from '@/elysium/core';
import { useElysiumPage } from '@/composables/elysium';
import { useHead } from '@/composables/head';

const { data, inPreview } = useElysiumPage();
const page = computed(() => data.value?.page);
const head = computed(() => (data.value ? pageHead(data.value) : null));

useHead(() => ({
  title: head.value?.title ?? '',
  lang: head.value?.lang ?? 'de',
  meta: [
    { name: 'description', content: head.value?.description },
    { name: 'robots', content: head.value?.robots },
    { property: 'og:title', content: page.value?.meta.seoTitle },
    { property: 'og:description', content: head.value?.description },
    { property: 'og:image', content: head.value?.ogImage },
  ],
  alternates: head.value?.alternates ?? [],
}));

// Seiten der Art „Link“ führen auf eine andere Adresse – nie wieder hierher (zeigt sie auf sich selbst, nimmt der
// Router schon die Fehlerseite)
const target = linkPageTarget(data.value);
if (target && !isCurrentUrl(target, window.location.href)) window.location.replace(target);
</script>

<template>
  <div>
    <div v-if="!page && inPreview" class="container preview-wait">Vorschau wird geladen …</div>
    <template v-else-if="page">
      <nav v-if="page.breadcrumbs.length" class="container breadcrumbs" aria-label="Brotkrumen">
        <template v-for="b in page.breadcrumbs" :key="b.id">
          <RouterLink :to="b.path">{{ b.title }}</RouterLink><span class="sep" aria-hidden="true">/</span>
        </template>
        <span aria-current="page">{{ page.title }}</span>
      </nav>

      <ElysiumElements :elements="page.elements" />

      <div v-if="!page.elements.length" class="container empty">Diese Seite hat noch keine Inhalte.</div>

      <section v-if="page.children.length" class="container children">
        <p class="eyebrow">Mehr in diesem Bereich</p>
        <div class="child-grid">
          <RouterLink v-for="c in page.children" :key="c.id" :to="c.path" class="child-card">{{ c.title }} <span>→</span></RouterLink>
        </div>
      </section>
    </template>
  </div>
</template>
