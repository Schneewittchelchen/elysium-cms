<script setup lang="ts">
import { computed } from 'vue';

/**
 * Rangliste für die Statistiken: je Zeile ein Name, die Zahl und ein dünner Balken, der den Anteil am größten Wert zeigt.
 * Die Zahl steht immer als Text daneben – der Balken ist nur die schnelle Orientierung.
 */
export interface StatRow {
  key: string;
  label: string;
  /** Kleiner Zusatz hinter dem Namen, z. B. die Adresse der Seite */
  sub?: string;
  to?: string;
  value: number;
  hint?: string;
}
const props = defineProps<{ rows: StatRow[]; unit: string; empty: string }>();
const max = computed(() => Math.max(1, ...props.rows.map((r) => r.value)));
const number = new Intl.NumberFormat('de-DE');
</script>

<template>
  <p v-if="rows.length === 0" class="px-5 pb-5 text-[14.5px] text-ink-3">{{ empty }}</p>
  <div v-else class="px-5 pb-4">
    <div class="flex justify-between border-b border-line pb-2 text-[12.5px] text-ink-3">
      <span>Name</span>
      <span>{{ unit }}</span>
    </div>
    <ul>
      <li v-for="r in rows" :key="r.key" class="border-b border-line py-2.5 last:border-b-0" :title="r.hint">
        <div class="flex items-baseline gap-3">
          <span class="min-w-0 flex-1 truncate text-[14.5px]">
            <RouterLink v-if="r.to" :to="r.to" class="font-medium text-ink">{{ r.label }}</RouterLink>
            <span v-else class="font-medium text-ink">{{ r.label }}</span>
            <span v-if="r.sub" class="ml-2 font-mono text-[12.5px] text-ink-3">{{ r.sub }}</span>
          </span>
          <span class="shrink-0 text-[14.5px] text-ink tabular-nums">{{ number.format(r.value) }}</span>
        </div>
        <div class="mt-1.5 h-1 overflow-hidden rounded-full bg-sunk" aria-hidden="true">
          <div class="h-full rounded-full bg-brand" :style="{ width: `${(r.value / max) * 100}%` }" />
        </div>
      </li>
    </ul>
  </div>
</template>
