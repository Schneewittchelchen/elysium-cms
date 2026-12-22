<script setup lang="ts">
import { PhCopy, PhInfo } from '@phosphor-icons/vue';
import { toast } from '../../lib/ui';
import type { DocBlock } from '../../lib/docs';
import { RichText as Rich } from './RichText';

/** Bausteine eines Doku-Abschnitts: Absatz, Liste, Schritte, Tabelle, Karten, Code, Hinweis */
defineProps<{ blocks: DocBlock[] }>();

function copy(text: string) {
  navigator.clipboard.writeText(text).then(
    () => toast.success('Kopiert'),
    () => toast.error('Kopieren hat nicht geklappt – bitte von Hand markieren.'),
  );
}
</script>

<template>
  <template v-for="(b, i) in blocks" :key="i">
    <p v-if="'p' in b" class="mt-3 max-w-[70ch] text-[15px] leading-relaxed text-ink-2"><Rich :text="b.p" /></p>

    <ul v-else-if="'list' in b" class="mt-3 flex max-w-[70ch] flex-col gap-2">
      <li v-for="(item, k) in b.list" :key="k" class="flex gap-2.5 text-[15px] leading-relaxed text-ink-2">
        <span class="mt-[9px] size-1.5 shrink-0 rounded-full bg-brand" /><span class="min-w-0"><Rich :text="item" /></span>
      </li>
    </ul>

    <ol v-else-if="'steps' in b" class="mt-3 flex max-w-[70ch] flex-col gap-2.5">
      <li v-for="(item, k) in b.steps" :key="k" class="flex gap-3 text-[15px] leading-relaxed text-ink-2">
        <span class="grid size-6 shrink-0 place-items-center rounded-full bg-brand-soft font-mono text-[12.5px] font-semibold text-brand">{{ k + 1 }}</span>
        <span class="min-w-0"><Rich :text="item" /></span>
      </li>
    </ol>

    <!-- Nachschlagen statt lesen: links das Stichwort, rechts die Erklärung -->
    <div v-else-if="'table' in b" class="mt-3 overflow-hidden rounded-md border border-line">
      <div v-if="b.head" class="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-4 border-b max-sm:hidden border-line bg-sunk/60 px-4 py-2 text-[12.5px] font-semibold tracking-wide text-ink-3 uppercase">
        <span>{{ b.head[0] }}</span><span>{{ b.head[1] }}</span>
      </div>
      <div v-for="(row, k) in b.table" :key="k" class="grid gap-x-4 gap-y-1 px-4 py-2.5 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] text-[14.5px] leading-snug" :class="k > 0 && 'border-t border-line'">
        <span class="font-medium break-words text-ink"><Rich :text="row[0]" /></span>
        <span class="break-words text-ink-2"><Rich :text="row[1]" /></span>
      </div>
    </div>

    <div v-else-if="'cards' in b" class="mt-3 grid gap-3 grid-cols-1 sm:grid-cols-2">
      <div v-for="c in b.cards" :key="c.title" class="rounded-md border border-line bg-sunk/40 px-4 py-3.5">
        <p class="text-[15px] font-semibold">{{ c.title }}</p>
        <p class="mt-1 text-[14.5px] leading-relaxed text-ink-2"><Rich :text="c.text" /></p>
      </div>
    </div>

    <div v-else-if="'code' in b" class="mt-3">
      <div class="mb-1.5 flex flex-wrap items-center gap-2">
        <p class="text-[13px] font-medium text-ink-3">{{ b.title ?? 'Beispiel' }}</p>
        <span class="flex-1" />
        <button class="btn btn-sm" @click="copy(b.code)"><PhCopy :size="14" /> Kopieren</button>
      </div>
      <code class="code break-words">{{ b.code }}</code>
    </div>

    <p v-else-if="'note' in b" class="mt-3 flex max-w-[70ch] gap-2.5 rounded-md bg-brand-softer px-3.5 py-3 text-[14.5px] leading-relaxed text-ink-2">
      <PhInfo :size="18" class="mt-0.5 shrink-0 text-brand" /><span class="min-w-0"><Rich :text="b.note" /></span>
    </p>
  </template>
</template>
