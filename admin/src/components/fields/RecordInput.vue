<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { PhArrowSquareOut, PhMagnifyingGlass, PhPlus, PhX } from '@phosphor-icons/vue';
import PopMenu from '../PopMenu.vue';
import { getRecords, typeByKey } from '../../lib/stores';
import type { FieldDef, RecordItem } from '../../lib/types';

/** Verweis auf Datensätze (z. B. News) – einzeln oder mehrere, mit Suche. */
const props = defineProps<{ modelValue: unknown; field: FieldDef; invalid?: boolean }>();
const emit = defineEmits<{ 'update:modelValue': [value: unknown] }>();

type Summary = Omit<RecordItem, 'data'>;
const records = ref<Summary[]>([]);
const loaded = ref(false);
const query = ref('');

async function load(force = false) {
  if (!props.field.recordType) return;
  records.value = await getRecords(props.field.recordType, force);
  loaded.value = true;
}
onMounted(() => load());

const typeName = computed(() => typeByKey(props.field.recordType ?? '')?.name ?? 'Datensatz');
const ids = computed<number[]>(() => {
  const v = props.modelValue;
  return (Array.isArray(v) ? v : v == null ? [] : [v]).filter((x): x is number => typeof x === 'number');
});
const selected = computed(() => ids.value.map((id) => records.value.find((r) => r.id === id) ?? { id, title: `#${id}`, status: 'draft' as const, missing: !loaded.value ? false : true }));
const options = computed(() => {
  const q = query.value.trim().toLowerCase();
  return records.value.filter((r) => !ids.value.includes(r.id) && (!q || r.title.toLowerCase().includes(q))).slice(0, 50);
});
const full = computed(() => !props.field.multiple ? false : !!props.field.maxItems && ids.value.length >= props.field.maxItems);

function pick(id: number) {
  emit('update:modelValue', props.field.multiple ? [...ids.value, id] : id);
  query.value = '';
}
function remove(id: number) {
  emit('update:modelValue', props.field.multiple ? ids.value.filter((x) => x !== id) : null);
}
function move(i: number, dir: -1 | 1) {
  const next = [...ids.value];
  const [x] = next.splice(i, 1);
  next.splice(i + dir, 0, x!);
  emit('update:modelValue', next);
}
</script>

<template>
  <div class="flex flex-col gap-2">
    <ul v-if="selected.length" class="flex flex-col gap-1.5">
      <li
        v-for="(r, i) in selected"
        :key="r.id"
        class="flex h-11 items-center gap-2.5 rounded-[10px] border bg-surface pr-1.5 pl-3.5"
        :class="'missing' in r && r.missing ? 'border-danger/50' : 'border-line'"
      >
        <span
          class="size-2 shrink-0 rounded-full"
          :class="r.status === 'published' ? 'bg-published' : 'shadow-[inset_0_0_0_1.5px_var(--draft)]'"
          :title="r.status === 'published' ? 'Veröffentlicht' : 'Entwurf – wird nicht ausgeliefert'"
        />
        <span class="min-w-0 flex-1 truncate text-[14.5px]">{{ 'missing' in r && r.missing ? 'Gelöschter Datensatz' : r.title }}</span>
        <template v-if="field.multiple && selected.length > 1">
          <button type="button" class="icon-btn icon-btn-sm" :disabled="i === 0" title="Nach oben" @click="move(i, -1)">↑</button>
          <button type="button" class="icon-btn icon-btn-sm" :disabled="i === selected.length - 1" title="Nach unten" @click="move(i, 1)">↓</button>
        </template>
        <RouterLink :to="`/records/${field.recordType}/${r.id}`" target="_blank" class="icon-btn icon-btn-sm" title="In neuem Tab öffnen">
          <PhArrowSquareOut :size="14" />
        </RouterLink>
        <button type="button" class="icon-btn icon-btn-sm" title="Verweis entfernen" @click="remove(r.id)"><PhX :size="14" /></button>
      </li>
    </ul>

    <PopMenu v-if="field.multiple ? !full : !selected.length" align="left" :width="360">
      <template #trigger>
        <button type="button" class="btn btn-sm self-start" :class="invalid && 'border-danger'" @click="load(true)">
          <PhPlus :size="13" /> {{ typeName }} wählen
        </button>
      </template>
      <div class="p-1.5">
        <label class="relative block">
          <PhMagnifyingGlass :size="15" class="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-3" />
          <input v-model="query" class="input min-h-9 pl-9 text-[14px]" :placeholder="`${typeName} suchen …`" @click.stop @keydown.stop />
        </label>
      </div>
      <div class="max-h-[280px] overflow-y-auto pb-1">
        <button v-for="r in options" :key="r.id" type="button" class="menu-item" @click="pick(r.id)">
          <span class="size-2 shrink-0 rounded-full" :class="r.status === 'published' ? 'bg-published' : 'shadow-[inset_0_0_0_1.5px_var(--draft)]'" />
          <span class="truncate">{{ r.title }}</span>
        </button>
        <p v-if="loaded && !options.length" class="px-3 py-2 text-[13.5px] text-ink-3">
          {{ records.length ? 'Nichts gefunden.' : `Noch keine ${typeName}-Datensätze.` }}
        </p>
        <RouterLink :to="`/records/${field.recordType}`" target="_blank" class="menu-item text-ink-3 no-underline hover:no-underline">
          <PhPlus :size="15" /> {{ typeName }} anlegen
        </RouterLink>
      </div>
    </PopMenu>
    <p v-if="!field.recordType" class="text-[13px] text-danger">Für dieses Feld ist kein Datensatz-Typ eingestellt.</p>
  </div>
</template>
