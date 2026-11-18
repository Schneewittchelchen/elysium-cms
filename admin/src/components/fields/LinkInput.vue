<script setup lang="ts">
import { computed, onMounted } from 'vue';
import { PhFileText, PhGlobeSimple, PhProhibit } from '@phosphor-icons/vue';
import { loadPages, pageOptions, pageStore } from '../../lib/stores';

type LinkValue = { type: 'page'; pageId: number | null; newTab?: boolean } | { type: 'url'; url: string; newTab?: boolean } | null;

const props = defineProps<{ modelValue: unknown }>();
const emit = defineEmits<{ 'update:modelValue': [value: LinkValue] }>();

onMounted(() => {
  if (!pageStore.loaded) loadPages();
});

const link = computed(() => (props.modelValue && typeof props.modelValue === 'object' ? (props.modelValue as LinkValue) : null));
const mode = computed(() => link.value?.type ?? 'none');

function setMode(next: 'page' | 'url' | 'none') {
  if (next === 'none') emit('update:modelValue', null);
  else if (next === 'page') emit('update:modelValue', { type: 'page', pageId: null, newTab: link.value?.newTab ?? false });
  else emit('update:modelValue', { type: 'url', url: '', newTab: link.value?.newTab ?? false });
}

function patch(p: Record<string, unknown>) {
  emit('update:modelValue', { ...(link.value as object), ...p } as LinkValue);
}

const modes = [
  { value: 'none' as const, label: 'Kein Link', icon: PhProhibit },
  { value: 'page' as const, label: 'Seite', icon: PhFileText },
  { value: 'url' as const, label: 'URL', icon: PhGlobeSimple },
];
</script>

<template>
  <div class="flex flex-col gap-2">
    <div class="inline-flex w-fit gap-0.5 rounded-sm border border-line bg-sunk p-[3px]">
      <button
        v-for="m in modes"
        :key="m.value"
        type="button"
        class="inline-flex h-7 items-center gap-1.5 rounded-xs px-3 text-[14px] font-medium transition"
        :class="mode === m.value ? 'bg-surface text-ink shadow-card' : 'text-ink-2 hover:text-ink'"
        :aria-pressed="mode === m.value"
        @click="setMode(m.value)"
      >
        <component :is="m.icon" :size="14" /> {{ m.label }}
      </button>
    </div>

    <div v-if="link" class="flex flex-wrap items-center gap-3">
      <select
        v-if="link.type === 'page'"
        class="select max-w-[420px] flex-1"
        :value="link.pageId ?? ''"
        @change="patch({ pageId: Number(($event.target as HTMLSelectElement).value) || null })"
      >
        <option value="">– Seite wählen –</option>
        <option v-for="o in pageOptions" :key="o.id" :value="o.id" :disabled="o.page.kind === 'folder'">
          {{ ' '.repeat(o.depth) }}{{ o.label }} · {{ o.page.path }}
        </option>
      </select>
      <input
        v-else
        class="input input-mono max-w-[420px] flex-1"
        placeholder="https://example.com"
        :value="link.url"
        @input="patch({ url: ($event.target as HTMLInputElement).value })"
      />
      <label class="inline-flex items-center gap-2 text-[14px] text-ink-2">
        <input type="checkbox" class="size-[15px] accent-brand" :checked="link.newTab" @change="patch({ newTab: ($event.target as HTMLInputElement).checked })" />
        In neuem Tab
      </label>
    </div>
  </div>
</template>
