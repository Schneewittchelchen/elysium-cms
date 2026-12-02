<script setup lang="ts">
import { computed, defineAsyncComponent, ref } from 'vue';
import { PhArrowDown, PhArrowUp, PhCaretRight, PhPlus, PhTrash } from '@phosphor-icons/vue';
import type { FieldDef } from '../../lib/types';

// Async, um die zirkuläre Abhängigkeit FieldForm → FieldInput → Repeater → FieldForm aufzulösen
const FieldForm = defineAsyncComponent(() => import('./FieldForm.vue'));

type Item = Record<string, unknown> & { _uid?: string };

const props = defineProps<{ modelValue: unknown; field: FieldDef; errors: Record<string, string>; path: string }>();
const emit = defineEmits<{ 'update:modelValue': [value: Item[]] }>();

const items = computed<Item[]>(() => (Array.isArray(props.modelValue) ? (props.modelValue as Item[]) : []));
const collapsed = ref(new Set<string>());
const uid = () => Math.random().toString(36).slice(2, 12);

function keyOf(item: Item, i: number) {
  return item._uid ?? `i${i}`;
}

function add() {
  const blank: Item = { _uid: uid() };
  for (const f of props.field.fields ?? []) blank[f.key] = f.type === 'boolean' ? false : f.type === 'text' || f.type === 'textarea' ? '' : null;
  emit('update:modelValue', [...items.value, blank]);
}

function update(i: number, value: Item) {
  const next = [...items.value];
  next[i] = { ...value, _uid: items.value[i]?._uid ?? uid() };
  emit('update:modelValue', next);
}

function remove(i: number) {
  emit('update:modelValue', items.value.filter((_, j) => j !== i));
}

function move(i: number, dir: -1 | 1) {
  const next = [...items.value];
  const [it] = next.splice(i, 1);
  next.splice(i + dir, 0, it!);
  emit('update:modelValue', next);
}

function toggle(key: string) {
  if (collapsed.value.has(key)) collapsed.value.delete(key);
  else collapsed.value.add(key);
}

function title(item: Item, i: number) {
  const first = (props.field.fields ?? []).find((f) => f.type === 'text' || f.type === 'textarea');
  const v = first ? item[first.key] : null;
  return typeof v === 'string' && v.trim() ? v : `Eintrag ${i + 1}`;
}

const hasError = (i: number) => Object.keys(props.errors).some((k) => k.startsWith(`${props.path}.${i}.`));
const max = computed(() => props.field.maxItems ?? 500);
</script>

<template>
  <div class="flex flex-col gap-2">
    <div
      v-for="(item, i) in items"
      :key="keyOf(item, i)"
      class="rounded-sm border bg-surface-2"
      :class="hasError(i) ? 'border-danger/60' : 'border-line'"
    >
      <div class="flex items-center gap-1 py-1 pr-1 pl-2">
        <button type="button" class="flex min-w-0 flex-1 items-center gap-2 py-1 text-left" @click="toggle(keyOf(item, i))">
          <PhCaretRight :size="12" weight="bold" class="shrink-0 text-ink-3 transition-transform" :class="!collapsed.has(keyOf(item, i)) && 'rotate-90'" />
          <span class="font-mono text-[12px] text-ink-3">{{ String(i + 1).padStart(2, '0') }}</span>
          <span class="truncate text-[14.5px] font-medium">{{ title(item, i) }}</span>
        </button>
        <button type="button" class="icon-btn icon-btn-sm" :disabled="i === 0" title="Nach oben" @click="move(i, -1)"><PhArrowUp :size="13" /></button>
        <button type="button" class="icon-btn icon-btn-sm" :disabled="i === items.length - 1" title="Nach unten" @click="move(i, 1)"><PhArrowDown :size="13" /></button>
        <button type="button" class="icon-btn icon-btn-sm icon-btn-danger" title="Entfernen" @click="remove(i)"><PhTrash :size="13" /></button>
      </div>
      <div v-if="!collapsed.has(keyOf(item, i))" class="rounded-b-[inherit] border-t border-line bg-surface px-3.5 py-3.5">
        <FieldForm
          :fields="field.fields ?? []"
          :model-value="item"
          :errors="errors"
          :prefix="`${path}.${i}.`"
          @update:model-value="update(i, $event as Item)"
        />
      </div>
    </div>
    <button
      type="button"
      class="flex h-9 items-center justify-center gap-1.5 rounded-sm border border-dashed border-line-strong text-[14px] font-medium text-ink-2 transition-colors hover:border-brand hover:bg-brand-softer hover:text-brand disabled:opacity-40"
      :disabled="items.length >= max"
      @click="add"
    >
      <PhPlus :size="14" weight="bold" /> {{ field.label }}: Eintrag hinzufügen
    </button>
  </div>
</template>
