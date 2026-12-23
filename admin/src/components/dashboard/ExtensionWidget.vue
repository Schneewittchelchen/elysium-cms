<script setup lang="ts">
import type { ExtensionView } from '../../lib/dashboard';

/** Widget einer Extension: Kennzahlen, Text, Tabelle (läuft bei Bedarf in sich) */
defineProps<{ view: ExtensionView }>();

const cell = (v: unknown) => (v == null ? '' : String(v));
</script>

<template>
  <div class="flex h-full flex-col gap-3 overflow-y-auto px-5 pb-4">
    <template v-for="(block, i) in view.blocks" :key="i">
      <dl v-if="block.type === 'stats'" class="flex flex-wrap gap-x-10 gap-y-3">
        <div v-for="s in block.items" :key="s.label" :title="s.hint">
          <dd class="text-[30px] leading-none font-semibold tracking-[-0.03em] tabular-nums">{{ s.value }}</dd>
          <dt class="mt-2 text-[14px] text-ink-3">{{ s.label }}</dt>
        </div>
      </dl>
      <p
        v-else-if="block.type === 'text'"
        class="rounded-sm px-3.5 py-2.5 text-[14.5px] leading-relaxed whitespace-pre-line"
        :class="{ 'bg-sunk text-ink-2': !block.tone || block.tone === 'info', 'bg-published/[0.08]': block.tone === 'success', 'bg-draft-soft': block.tone === 'warning' }"
      >
        {{ block.text }}
      </p>
      <div v-else-if="block.type === 'table'">
        <p v-if="block.title" class="mb-1.5 text-[14px] font-medium text-ink-2">{{ block.title }}</p>
        <p v-if="!block.rows.length" class="text-[14.5px] text-ink-3">{{ block.empty || 'Noch nichts vorhanden.' }}</p>
        <table v-else class="w-full table-fixed text-left text-[14.5px]">
          <tbody>
            <tr v-for="row in block.rows" :key="row.id" class="border-b border-line last:border-0">
              <td v-for="(c, ci) in block.columns" :key="c.key" class="truncate py-2 pr-3 last:pr-0" :class="ci > 0 && 'text-ink-3'" :title="cell(row[c.key])">
                <RouterLink v-if="ci === 0 && typeof row._to === 'string' && row._to.startsWith('/')" :to="row._to" class="font-medium">{{ cell(row[c.key]) }}</RouterLink>
                <template v-else>{{ cell(row[c.key]) }}</template>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
  </div>
</template>
