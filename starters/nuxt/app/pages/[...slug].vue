<script setup lang="ts">
import { linkPageTarget, pageHead } from '~/elysium/core';

const { data, inPreview } = useElysiumPage();
const page = computed(() => data.value?.page);
const head = computed(() => (data.value ? pageHead(data.value) : null));

useSeoMeta({
  title: () => head.value?.title ?? '',
  description: () => head.value?.description,
  // Wartet die Vorschau noch auf den Editor, gehört die Seite in keinen Suchindex
  robots: () => head.value?.robots ?? (inPreview.value && !page.value ? 'noindex, nofollow' : undefined),
  ogTitle: () => page.value?.meta.seoTitle,
  ogDescription: () => head.value?.description,
  ogImage: () => head.value?.ogImage,
});
useHead({
  htmlAttrs: { lang: () => head.value?.lang ?? 'de' },
  link: () => (head.value?.alternates ?? []).map((a) => ({ rel: 'alternate', hreflang: a.lang, href: a.path })),
});

// Seiten der Art „Link“ führen auf eine andere Adresse
const target = linkPageTarget(data.value);
if (target) await navigateTo(target, { external: true });
</script>

<template>
  <div>
    <div v-if="!page && inPreview" class="container preview-wait">Vorschau wird geladen …</div>
    <template v-else-if="page">
      <nav v-if="page.breadcrumbs.length" class="container breadcrumbs" aria-label="Brotkrumen">
        <template v-for="b in page.breadcrumbs" :key="b.id">
          <NuxtLink :to="b.path">{{ b.title }}</NuxtLink><span class="sep" aria-hidden="true">/</span>
        </template>
        <span aria-current="page">{{ page.title }}</span>
      </nav>

      <ElysiumElements :elements="page.elements" />

      <div v-if="!page.elements.length" class="container empty">Diese Seite hat noch keine Inhalte.</div>

      <section v-if="page.children.length" class="container children">
        <p class="eyebrow">Mehr in diesem Bereich</p>
        <div class="child-grid">
          <NuxtLink v-for="c in page.children" :key="c.id" :to="c.path" class="child-card">{{ c.title }} <span>→</span></NuxtLink>
        </div>
      </section>
    </template>
  </div>
</template>
