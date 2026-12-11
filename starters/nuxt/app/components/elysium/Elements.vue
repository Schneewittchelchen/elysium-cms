<script setup lang="ts">
import type { Component } from 'vue';
import { fieldPrefix, type ElysiumAnyElement } from '~/elysium/core';
import Hero from './elements/Hero.vue';
import Text from './elements/Text.vue';
import TextImage from './elements/TextImage.vue';
import Faq from './elements/Faq.vue';
import Gallery from './elements/Gallery.vue';
import Columns from './elements/Columns.vue';
import Cta from './elements/Cta.vue';
import Formular from './elements/Formular.vue';
import Generic from './elements/Generic.vue';

/** Schlüssel des Inhaltstyps im CMS → Komponente. Alles, was hier fehlt, stellt „Generic“ automatisch dar. */
const registry: Record<string, Component> = {
  hero: Hero,
  text: Text,
  'text-image': TextImage,
  faq: Faq,
  gallery: Gallery,
  columns: Columns,
  cta: Cta,
  formular: Formular,
};

/**
 * nested: verschachtelte Elemente (z. B. in Spalten). prefix: Feldpfad zum Elternfeld, z. B. "left." –
 * daraus wird "left.<id>.data.headline", damit der Editor den Text im richtigen Element ändert.
 */
const props = defineProps<{ elements: ElysiumAnyElement[]; nested?: boolean; prefix?: string }>();
</script>

<template>
  <div :class="nested ? 'nested-elements' : 'elements'">
    <component
      :is="Object.hasOwn(registry, el.type) ? registry[el.type] : Generic"
      v-for="el in elements"
      :id="el.anchor"
      :key="el.id"
      :data="el.data"
      :type="Object.hasOwn(registry, el.type) ? undefined : el.type"
      :data-elysium-element="nested ? undefined : el.id"
      :fp="fieldPrefix(el, !!props.nested, props.prefix)"
    />
  </div>
</template>
