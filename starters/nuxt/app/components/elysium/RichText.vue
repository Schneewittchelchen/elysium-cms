<script setup lang="ts">
import { h, resolveComponent, type VNode } from 'vue';
import { richText, type RichNode } from '~/elysium/core';
import type { ElysiumRichText } from '~/types/elysium';

/**
 * Stellt Richtext aus dem CMS dar. Kein v-html – der Kern liefert einen Baum erlaubter Tags, Text bleibt immer Text.
 * field: Feldpfad (z. B. "body") – macht die Texte in der Vorschau des Backends direkt bearbeitbar.
 */
const props = defineProps<{ doc: ElysiumRichText | null; field?: string }>();
const NuxtLink = resolveComponent('NuxtLink');

function render(node: RichNode, key: number): VNode | string {
  if (typeof node === 'string') return node;
  const children = node.children.map(render);
  if (node.to) return h(NuxtLink, { key, to: node.to }, () => children);
  return h(node.tag, { key, ...node.attrs, ...(node.align && { style: { textAlign: node.align } }) }, children);
}

const Render = () => h('div', { class: 'prose' }, richText(props.doc, props.field).map(render));
</script>

<template>
  <Render />
</template>
