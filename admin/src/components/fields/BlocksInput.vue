<script setup lang="ts">
import { computed, defineAsyncComponent, ref } from 'vue';
import { PhArrowDown, PhArrowUp, PhCaretRight, PhPlus, PhTrash, PhWarning } from '@phosphor-icons/vue';
import TypePicker from '../editor/TypePicker.vue';
import { typeIcon } from '../../lib/icons';
import { typeByKey } from '../../lib/stores';
import type { ContentType, FieldDef } from '../../lib/types';

// Async gegen die zirkuläre Abhängigkeit FieldForm → FieldInput → BlocksInput → FieldForm
const FieldForm = defineAsyncComponent(() => import('./FieldForm.vue'));

interface Block {
  _uid: string;
  type: string;
  data: Record<string, unknown>;
}

const props = defineProps<{ modelValue: unknown; field: FieldDef; errors: Record<string, string>; path: string }>();
const emit = defineEmits<{ 'update:modelValue': [value: Block[]] }>();

const items = computed<Block[]>(() => (Array.isArray(props.modelValue) ? (props.modelValue as Block[]) : []));
const open = ref(new Set<string>());
const picker = ref(false);
const uid = () => Math.random().toString(36).slice(2, 12);

function emptyData(fields: FieldDef[]) {
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    out[f.key] =
      f.type === 'text' || f.type === 'textarea' ? '' : f.type === 'boolean' ? false : f.type === 'repeater' || f.type === 'blocks' || (f.type === 'select' && f.multiple) ? [] : null;
  }
  return out;
}

function add(type: ContentType) {
  picker.value = false;
  const block: Block = { _uid: uid(), type: type.key, data: emptyData(type.fields) };
  open.value.add(block._uid);
  emit('update:modelValue', [...items.value, block]);
}

function update(i: number, data: Record<string, unknown>) {
  const next = [...items.value];
  next[i] = { ...next[i]!, data };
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

function toggle(id: string) {
  if (open.value.has(id)) open.value.delete(id);
  else open.value.add(id);
}

function summary(b: Block) {
  const fields = typeByKey(b.type)?.fields ?? [];
  for (const f of fields) {
    const v = b.data?.[f.key];
    if ((f.type === 'text' || f.type === 'textarea') && typeof v === 'string' && v.trim()) return v;
  }
  return '';
}

const hasError = (i: number) => Object.keys(props.errors).some((k) => k.startsWith(`${props.path}.${i}`));
</script>

<template>
  <div class="flex flex-col gap-2 rounded-[12px] border border-dashed border-line-strong bg-surface-2/60 p-2.5">
    <div
      v-for="(b, i) in items"
      :key="b._uid"
      class="rounded-[10px] border bg-surface"
      :class="hasError(i) ? 'border-danger/60' : 'border-line'"
    >
      <div class="flex items-center gap-1 py-1.5 pr-1.5 pl-2">
        <button type="button" class="flex min-w-0 flex-1 items-center gap-2.5 py-0.5 text-left" @click="toggle(b._uid)">
          <PhCaretRight :size="12" weight="bold" class="shrink-0 text-ink-3 transition-transform" :class="open.has(b._uid) && 'rotate-90'" />
          <span class="grid size-7 shrink-0 place-items-center rounded-[8px]" :class="typeByKey(b.type) ? 'bg-brand-soft text-brand' : 'bg-draft-soft text-draft'">
            <component :is="typeByKey(b.type) ? typeIcon(typeByKey(b.type)!.icon) : PhWarning" :size="15" weight="bold" />
          </span>
          <span class="shrink-0 text-[14px] font-medium">{{ typeByKey(b.type)?.name ?? b.type }}</span>
          <span class="truncate text-[13.5px] text-ink-3">{{ summary(b) }}</span>
        </button>
        <button type="button" class="icon-btn icon-btn-sm" :disabled="i === 0" title="Nach oben" @click="move(i, -1)"><PhArrowUp :size="14" /></button>
        <button type="button" class="icon-btn icon-btn-sm" :disabled="i === items.length - 1" title="Nach unten" @click="move(i, 1)"><PhArrowDown :size="14" /></button>
        <button type="button" class="icon-btn icon-btn-sm icon-btn-danger" title="Entfernen" @click="remove(i)"><PhTrash :size="14" /></button>
      </div>
      <div v-if="open.has(b._uid)" class="border-t border-line px-4 py-4">
        <FieldForm
          v-if="typeByKey(b.type)"
          :fields="typeByKey(b.type)!.fields"
          :model-value="b.data ?? {}"
          :errors="errors"
          :prefix="`${path}.${i}.data.`"
          @update:model-value="update(i, $event as Record<string, unknown>)"
        />
        <p v-else class="text-[13.5px] text-ink-3">Inhaltstyp „{{ b.type }}“ ist nicht verfügbar.</p>
      </div>
    </div>

    <button
      type="button"
      class="flex h-10 items-center justify-center gap-1.5 rounded-[10px] text-[14px] font-medium text-ink-2 transition-colors hover:bg-brand-softer hover:text-brand disabled:opacity-40"
      :disabled="!!field.maxItems && items.length >= field.maxItems"
      @click="picker = true"
    >
      <PhPlus :size="15" weight="bold" /> Element in „{{ field.label }}“ einfügen
    </button>
    <TypePicker :open="picker" :allowed="field.allowedTypes" :title="`Element in „${field.label}“`" @close="picker = false" @pick="add" />
  </div>
</template>
