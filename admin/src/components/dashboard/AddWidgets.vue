<script setup lang="ts">
import { PhPlus } from '@phosphor-icons/vue';
import { SIZE_NAME, type WidgetInfo } from '../../lib/dashboard';

/** Beim Anpassen: weitere Widgets zur Auswahl */
defineProps<{ widgets: WidgetInfo[]; custom: boolean; busy: boolean }>();
defineEmits<{ add: [widget: WidgetInfo]; reset: [] }>();
</script>

<template>
  <section>
    <div class="mb-3 flex items-baseline gap-3">
      <h2 class="text-[18px]">Widget hinzufügen</h2>
      <span class="flex-1" />
      <button v-if="custom" class="text-[14px] font-medium text-ink-3 hover:text-ink hover:underline" :disabled="busy" @click="$emit('reset')">Standard wiederherstellen</button>
    </div>
    <p v-if="!widgets.length" class="rounded-md border border-dashed border-line-strong px-5 py-6 text-center text-[14.5px] text-ink-3">
      Alle verfügbaren Widgets stehen schon auf deiner Übersicht. Extensions können weitere mitbringen.
    </p>
    <ul v-else class="grid gap-3 grid-cols-1 @2xl:grid-cols-2 @5xl:grid-cols-3">
      <li v-for="w in widgets" :key="w.key" class="flex items-center gap-4 rounded-md border border-dashed border-line-strong px-5 py-3.5">
        <div class="min-w-0 flex-1">
          <p class="flex items-center gap-2 text-[15px] font-medium">
            {{ w.title }}
            <span v-if="w.source" class="badge h-[20px] px-2 text-[11.5px]">{{ w.source }}</span>
          </p>
          <p v-if="w.description" class="mt-0.5 text-[13.5px] leading-snug text-ink-3">{{ w.description }}</p>
          <p class="mt-1 text-[12.5px] text-ink-3">{{ w.sizes.map((s) => SIZE_NAME[s]).join(' · ') }}</p>
        </div>
        <button class="btn btn-sm shrink-0" :disabled="busy" @click="$emit('add', w)"><PhPlus :size="14" weight="bold" /> Hinzufügen</button>
      </li>
    </ul>
    <p class="mt-4 text-[13.5px] text-ink-3">Neue Widgets kommen an den ersten freien Platz. Die Zusammenstellung gilt nur für dich – andere Benutzer richten sich ihre eigene ein.</p>
  </section>
</template>
