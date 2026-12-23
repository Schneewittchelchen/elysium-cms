<script setup lang="ts">
import { computed } from 'vue';
import { amount, type Size, type WidgetData } from '../../lib/dashboard';

/** Besucher der letzten 30 Tage: klein die Zahl, mittel mit Verlauf daneben, groß mit Aufrufen und Verlauf darunter */
const props = defineProps<{ visits: WidgetData['visits']; size: Size }>();

// Vergleich zu den 30 Tagen davor – in Worten
const trend = computed(() => {
  const v = props.visits;
  if (v.previous.visitors === 0) return '';
  const percent = Math.round(((v.totals.visitors - v.previous.visitors) / v.previous.visitors) * 100);
  return percent === 0 ? 'so viele wie in den 30 Tagen davor' : `${Math.abs(percent)} % ${percent > 0 ? 'mehr' : 'weniger'} als in den 30 Tagen davor`;
});
const top = computed(() => Math.max(1, ...props.visits.series.map((p) => p.visitors)));
const day = (date: string) => new Intl.DateTimeFormat('de-DE', { day: 'numeric', month: 'short' }).format(new Date(`${date}T12:00:00`));
</script>

<template>
  <p v-if="!visits.hasData" class="px-5 text-[14.5px] text-ink-3">Noch keine Zahlen – die Website muss ihre Aufrufe erst melden. Wie das geht, steht unter „Statistiken“.</p>
  <div v-else class="flex h-full gap-6 px-5 pt-2" :class="size === 'l' && 'flex-col gap-5'">
    <div class="flex shrink-0 gap-x-12">
      <div>
        <p class="text-[34px] leading-none font-semibold tracking-[-0.03em] tabular-nums">{{ amount.format(visits.totals.visitors) }}</p>
        <p class="mt-2.5 text-[14px] text-ink-3">Besucher in 30 Tagen</p>
        <p v-if="trend && size !== 'l'" class="mt-0.5 max-w-[190px] text-[13px] text-ink-3">{{ trend }}</p>
      </div>
      <div v-if="size === 'l'">
        <p class="text-[34px] leading-none font-semibold tracking-[-0.03em] tabular-nums">{{ amount.format(visits.totals.views) }}</p>
        <p class="mt-2.5 text-[14px] text-ink-3">Aufrufe in 30 Tagen</p>
      </div>
      <p v-if="trend && size === 'l'" class="max-w-[200px] self-end text-[13px] text-ink-3">Besucher: {{ trend }}</p>
    </div>
    <div v-if="size !== 's'" class="flex min-h-0 min-w-0 flex-1 flex-col" :class="size === 'm' && 'pb-5'">
      <div class="flex min-h-0 flex-1 items-end gap-[2px] border-b border-line" role="img" aria-label="Besucher je Tag in den letzten 30 Tagen – die Zahlen stehen unter „Statistiken“">
        <span
          v-for="p in visits.series"
          :key="p.date"
          class="min-w-0 flex-1 rounded-t-[3px] bg-brand"
          :style="{ height: `${(p.visitors / top) * 100}%`, minHeight: p.visitors > 0 ? '2px' : '0' }"
          :title="`${day(p.date)}: ${amount.format(p.visitors)} Besucher`"
        />
      </div>
      <div v-if="size === 'l'" class="mt-1.5 flex justify-between pb-5 text-[12px] text-ink-3" aria-hidden="true">
        <span>{{ day(visits.series[0]!.date) }}</span>
        <span>heute</span>
      </div>
    </div>
  </div>
</template>
