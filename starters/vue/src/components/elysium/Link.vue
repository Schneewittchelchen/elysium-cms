<script setup lang="ts">
import { computed } from 'vue';
import { RouterLink } from 'vue-router';
import { linkTarget } from '@/elysium/core';
import type { ElysiumLink } from '@/types/elysium';

/** Ein Link-Feld aus dem CMS: Seiten der eigenen Website über den Router, alles andere als geprüfte Adresse */
const props = defineProps<{ link: ElysiumLink | null }>();
const target = computed(() => linkTarget(props.link));
</script>

<template>
  <RouterLink v-if="target && 'to' in target" :to="target.to" :target="target.newTab ? '_blank' : undefined"><slot>{{ target.label }}</slot></RouterLink>
  <a v-else-if="target" :href="target.href" :target="target.newTab ? '_blank' : undefined" rel="noopener"><slot>{{ target.label }}</slot></a>
</template>
