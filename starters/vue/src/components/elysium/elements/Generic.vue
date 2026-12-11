<script setup lang="ts">
import { computed } from 'vue';
import { genericParts } from '@/elysium/core';

/**
 * Automatische Darstellung für Inhaltstypen ohne eigene Komponente – z. B. einen Typ, der gerade erst im CMS
 * angelegt wurde. Für volle Kontrolle über das Aussehen: eigene Komponente in diesem Ordner anlegen (im Backend unter
 * Bausteine → Inhaltstypen gibt es dafür ein fertiges Gerüst) und in Elements.vue eintragen.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const props = defineProps<{ data: Record<string, any>; type: string; fp?: string }>();
const dev = import.meta.env.DEV;
const el = computed(() => genericParts(props.data, props.fp ?? ''));
</script>

<template>
  <section class="container generic">
    <div class="intro" :class="{ split: el.images.length > 0 }">
      <div class="copy">
        <h2 v-if="el.title" :data-elysium-field="el.title.key">{{ el.title.value }}</h2>
        <p v-for="t in el.texts" :key="t.key" :data-elysium-field="t.key">{{ t.value }}</p>
        <ElysiumRichText v-for="d in el.docs" :key="d.key" :doc="d.value" :field="d.key" />
        <p v-if="el.links.length" class="actions">
          <ElysiumLink v-for="(l, i) in el.links" :key="i" :link="l" :class="i === 0 ? 'btn' : 'text-link'">{{ l.type === 'page' ? l.title : 'Mehr erfahren' }}</ElysiumLink>
        </p>
      </div>
      <div v-if="el.images.length" class="media">
        <ElysiumImage :image="el.images[0]!" :width="900" :ratio="4 / 3" sizes="(min-width: 900px) 50vw, 100vw" />
      </div>
    </div>

    <div v-for="list in el.lists" :key="list.key" class="cards">
      <article v-for="(item, i) in list.items" :key="i" class="card" :class="{ linked: item.links.length > 0 }">
        <div v-if="item.images.length" class="card-media">
          <ElysiumImage :image="item.images[0]!" :width="720" :ratio="3 / 2" sizes="(min-width: 1000px) 33vw, 100vw" />
        </div>
        <div class="card-body">
          <h3 v-if="item.title" :data-elysium-field="item.title.key">{{ item.title.value }}</h3>
          <p v-for="t in item.texts" :key="t.key" :data-elysium-field="t.key">{{ t.value }}</p>
          <ElysiumRichText v-for="d in item.docs" :key="d.key" :doc="d.value" :field="d.key" />
          <ElysiumLink v-if="item.links.length" :link="item.links[0]!" class="text-link">Mehr erfahren</ElysiumLink>
        </div>
      </article>
    </div>

    <ElysiumElements v-for="n in el.nested" :key="n.key" :elements="n.elements" nested :prefix="`${n.key}.`" />

    <p v-if="dev" class="hint">Automatische Darstellung für „{{ type }}“ – für ein eigenes Aussehen eine Komponente in <code>src/components/elysium/elements</code> anlegen.</p>
  </section>
</template>
