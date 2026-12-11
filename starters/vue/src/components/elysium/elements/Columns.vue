<script setup lang="ts">
import type { ColumnsData } from '@/types/elysium';

// Verschachtelte Elemente (Feldart „Elemente“) – stellt einfach wieder ElysiumElements dar
defineProps<{ data: ColumnsData; fp?: string }>();
</script>

<template>
  <section class="container columns">
    <ElysiumElements :elements="data.left ?? []" nested :prefix="`${fp ?? ''}left.`" />
    <ElysiumElements :elements="data.right ?? []" nested :prefix="`${fp ?? ''}right.`" />
  </section>
</template>
