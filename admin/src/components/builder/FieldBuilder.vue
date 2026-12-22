<script setup lang="ts">
import { computed, defineAsyncComponent, ref } from 'vue';
import { PhArrowDown, PhArrowUp, PhCaretRight, PhPlus, PhTrash, PhX } from '@phosphor-icons/vue';
import FieldWrap from '../FieldWrap.vue';
import ToggleSwitch from '../ToggleSwitch.vue';
import PopMenu from '../PopMenu.vue';
import { FIELD_TYPE_META } from '../../lib/icons';
import { keyify } from '../../lib/ui';
import type { FieldDef, FieldType } from '../../lib/types';
import { elementTypes, recordTypes } from '../../lib/stores';

// Rekursiv für Repeater-Unterfelder
const SubBuilder = defineAsyncComponent(() => import('./FieldBuilder.vue'));

const props = withDefaults(
  defineProps<{ modelValue: FieldDef[]; nested?: boolean; readOnly?: boolean; errors?: Record<string, string>; prefix?: string }>(),
  { nested: false, readOnly: false, errors: () => ({}), prefix: 'fields.' },
);
const emit = defineEmits<{ 'update:modelValue': [fields: FieldDef[]] }>();

const openIndex = ref<number | null>(null);
/** Schlüssel, die der Nutzer selbst angefasst hat, werden nicht mehr automatisch abgeleitet. */
const touchedKeys = ref(new Set<number>());

const types = computed(() =>
  (Object.keys(FIELD_TYPE_META) as FieldType[]).filter((t) => !(props.nested && (t === 'repeater' || t === 'blocks'))),
);

function set(i: number, patch: Partial<FieldDef>) {
  const next = props.modelValue.map((f, j) => (j === i ? { ...f, ...patch } : f));
  emit('update:modelValue', next);
}

function setLabel(i: number, label: string) {
  const f = props.modelValue[i]!;
  set(i, touchedKeys.value.has(i) ? { label } : { label, key: uniqueKey(keyify(label), i) });
}

function uniqueKey(base: string, self: number) {
  const taken = new Set(props.modelValue.filter((_, j) => j !== self).map((f) => f.key));
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base}${n}`)) n++;
  return `${base}${n}`;
}

function add(type: FieldType) {
  const label = FIELD_TYPE_META[type].label;
  const field: FieldDef = { key: uniqueKey(keyify(label), -1), label, type };
  if (type === 'select') field.options = [{ value: 'option1', label: 'Option 1' }];
  if (type === 'repeater') field.fields = [{ key: 'title', label: 'Titel', type: 'text' }];
  emit('update:modelValue', [...props.modelValue, field]);
  openIndex.value = props.modelValue.length;
}

function remove(i: number) {
  emit('update:modelValue', props.modelValue.filter((_, j) => j !== i));
  openIndex.value = null;
}

function move(i: number, dir: -1 | 1) {
  const next = [...props.modelValue];
  const [f] = next.splice(i, 1);
  next.splice(i + dir, 0, f!);
  emit('update:modelValue', next);
  if (openIndex.value === i) openIndex.value = i + dir;
}

function changeType(i: number, type: FieldType) {
  const f = props.modelValue[i]!;
  const patch: Partial<FieldDef> = { type };
  if (type === 'select' && !f.options?.length) patch.options = [{ value: 'option1', label: 'Option 1' }];
  if (type === 'repeater' && !f.fields?.length) patch.fields = [{ key: 'title', label: 'Titel', type: 'text' }];
  if (type !== 'repeater') patch.fields = undefined;
  set(i, patch);
}

function setOption(i: number, oi: number, patch: Partial<{ value: string; label: string }>) {
  const options = [...(props.modelValue[i]!.options ?? [])];
  const current = options[oi]!;
  const next = { ...current, ...patch };
  // Wert automatisch aus Label ableiten, solange er noch dem alten Label entsprach
  if (patch.label !== undefined && current.value === keyify(current.label).toLowerCase()) next.value = keyify(patch.label).toLowerCase();
  options[oi] = next;
  set(i, { options });
}

function addOption(i: number) {
  const options = [...(props.modelValue[i]!.options ?? [])];
  const n = options.length + 1;
  options.push({ value: `option${n}`, label: `Option ${n}` });
  set(i, { options });
}

function removeOption(i: number, oi: number) {
  set(i, { options: (props.modelValue[i]!.options ?? []).filter((_, j) => j !== oi) });
}

const numOrUndef = (v: string) => (v === '' ? undefined : Number(v));
const fieldErrorsAt = (i: number) => Object.entries(props.errors).filter(([k]) => k.startsWith(`${props.prefix}${i}.`));
</script>

<template>
  <div class="flex flex-col gap-2">
    <div
      v-for="(f, i) in modelValue"
      :key="i"
      class="rounded-md border bg-surface transition-shadow"
      :class="[openIndex === i ? 'border-line-strong shadow-float' : 'border-line', fieldErrorsAt(i).length && 'border-danger/60']"
    >
      <div class="flex items-center gap-2 py-1.5 pr-1.5 pl-2.5">
        <button type="button" class="flex min-w-0 flex-1 items-center gap-2.5 py-1 text-left" @click="openIndex = openIndex === i ? null : i">
          <PhCaretRight :size="12" weight="bold" class="shrink-0 text-ink-3 transition-transform" :class="openIndex === i && 'rotate-90'" />
          <span class="grid size-7 shrink-0 place-items-center rounded-xs bg-sunk text-ink-2">
            <component :is="FIELD_TYPE_META[f.type].icon" :size="15" />
          </span>
          <span class="truncate text-[14.5px] font-semibold">{{ f.label || 'Ohne Bezeichnung' }}</span>
          <span v-if="f.required" class="font-bold text-brand">*</span>
          <code class="truncate text-[12.5px] text-ink-3 max-sm:hidden">{{ f.key }}</code>
          <span class="badge ml-auto h-5 shrink-0 text-[11.5px] max-sm:hidden">{{ FIELD_TYPE_META[f.type].label }}</span>
        </button>
        <template v-if="!readOnly">
          <button type="button" class="icon-btn icon-btn-sm" :disabled="i === 0" title="Nach oben" @click="move(i, -1)"><PhArrowUp :size="13" /></button>
          <button type="button" class="icon-btn icon-btn-sm" :disabled="i === modelValue.length - 1" title="Nach unten" @click="move(i, 1)"><PhArrowDown :size="13" /></button>
          <button type="button" class="icon-btn icon-btn-sm icon-btn-danger" title="Feld entfernen" @click="remove(i)"><PhTrash :size="13" /></button>
        </template>
      </div>

      <fieldset v-if="openIndex === i" class="flex flex-col gap-4 border-t border-line px-4 py-4" :disabled="readOnly">
        <div class="grid gap-4 grid-cols-1 sm:grid-cols-2">
          <FieldWrap label="Bezeichnung" required :error="errors[`${prefix}${i}.label`]">
            <input class="input" :value="f.label" @input="setLabel(i, ($event.target as HTMLInputElement).value)" />
          </FieldWrap>
          <FieldWrap label="Schlüssel im JSON" :error="errors[`${prefix}${i}.key`]">
            <input
              class="input input-mono"
              :value="f.key"
              @input="touchedKeys.add(i), set(i, { key: ($event.target as HTMLInputElement).value })"
            />
          </FieldWrap>
        </div>

        <div class="grid gap-4 grid-cols-1 sm:grid-cols-2">
          <FieldWrap label="Feldtyp">
            <select class="select" :value="f.type" @change="changeType(i, ($event.target as HTMLSelectElement).value as FieldType)">
              <option v-for="t in types" :key="t" :value="t">{{ FIELD_TYPE_META[t].label }} – {{ FIELD_TYPE_META[t].description }}</option>
            </select>
          </FieldWrap>
          <div class="flex items-end pb-2">
            <ToggleSwitch :model-value="!!f.required" label="Pflichtfeld" @update:model-value="set(i, { required: $event || undefined })" />
          </div>
        </div>

        <div class="grid gap-4 grid-cols-1 sm:grid-cols-2">
          <FieldWrap label="Hilfetext" hint="Wird unter dem Feld angezeigt.">
            <input class="input" :value="f.help ?? ''" maxlength="300" @input="set(i, { help: ($event.target as HTMLInputElement).value || undefined })" />
          </FieldWrap>
          <FieldWrap v-if="['text', 'textarea', 'number', 'richtext'].includes(f.type)" label="Platzhalter">
            <input class="input" :value="f.placeholder ?? ''" maxlength="200" @input="set(i, { placeholder: ($event.target as HTMLInputElement).value || undefined })" />
          </FieldWrap>
        </div>

        <!-- Typ-spezifisch -->
        <FieldWrap v-if="f.type === 'text' || f.type === 'textarea'" label="Maximale Länge" hint="Leer = Standard (1.000 bzw. 20.000 Zeichen).">
          <input class="input max-w-[200px]" type="number" min="1" :value="f.maxLength ?? ''" @input="set(i, { maxLength: numOrUndef(($event.target as HTMLInputElement).value) })" />
        </FieldWrap>

        <div v-if="f.type === 'number'" class="grid max-w-[420px] grid-cols-2 gap-4">
          <FieldWrap label="Minimum">
            <input class="input" type="number" :value="f.min ?? ''" @input="set(i, { min: numOrUndef(($event.target as HTMLInputElement).value) })" />
          </FieldWrap>
          <FieldWrap label="Maximum" :error="errors[`${prefix}${i}.min`]">
            <input class="input" type="number" :value="f.max ?? ''" @input="set(i, { max: numOrUndef(($event.target as HTMLInputElement).value) })" />
          </FieldWrap>
        </div>

        <div v-if="f.type === 'select'" class="flex flex-col gap-2">
          <p class="text-[13.5px] font-semibold text-ink-2">Optionen</p>
          <div v-for="(o, oi) in f.options ?? []" :key="oi" class="flex items-center gap-2">
            <input class="input" placeholder="Bezeichnung" :value="o.label" @input="setOption(i, oi, { label: ($event.target as HTMLInputElement).value })" />
            <input class="input input-mono max-w-[200px]" placeholder="wert" :value="o.value" @input="setOption(i, oi, { value: ($event.target as HTMLInputElement).value })" />
            <button type="button" class="icon-btn icon-btn-danger" title="Option entfernen" @click="removeOption(i, oi)"><PhX :size="14" /></button>
          </div>
          <p v-if="errors[`${prefix}${i}.options`]" class="text-xs text-danger">{{ errors[`${prefix}${i}.options`] }}</p>
          <div class="flex items-center gap-4">
            <button type="button" class="btn btn-sm" @click="addOption(i)"><PhPlus :size="13" /> Option</button>
            <ToggleSwitch :model-value="!!f.multiple" label="Mehrfachauswahl" @update:model-value="set(i, { multiple: $event || undefined })" />
          </div>
        </div>

        <div v-if="f.type === 'record'" class="flex flex-col gap-3 rounded-md border border-dashed border-line-strong bg-surface-2 p-3">
          <FieldWrap label="Verweist auf" :error="errors[`${prefix}${i}.recordType`]">
            <select class="select max-w-[320px]" :value="f.recordType ?? ''" :disabled="readOnly" @change="set(i, { recordType: ($event.target as HTMLSelectElement).value || undefined })">
              <option value="">Datensatz-Typ wählen …</option>
              <option v-for="t in recordTypes()" :key="t.key" :value="t.key">{{ t.name }}</option>
            </select>
          </FieldWrap>
          <p v-if="!recordTypes().length" class="text-[13px] text-ink-3">Noch keine Datensatz-Typen – lege einen Inhaltstyp mit der Art „Datensatz“ an (z. B. News).</p>
          <div class="flex items-center gap-4">
            <ToggleSwitch :model-value="!!f.multiple" label="Mehrere erlauben" @update:model-value="set(i, { multiple: $event || undefined })" />
            <label v-if="f.multiple" class="flex items-center gap-2 text-[13.5px] text-ink-2">
              max.
              <input class="input min-h-8 w-20 py-1" type="number" min="1" :value="f.maxItems ?? ''" @input="set(i, { maxItems: numOrUndef(($event.target as HTMLInputElement).value) })" />
            </label>
          </div>
        </div>

        <div v-if="f.type === 'repeater'" class="flex flex-col gap-3 rounded-md border border-dashed border-line-strong bg-surface-2 p-3">
          <div class="flex items-center gap-3">
            <p class="flex-1 text-[13.5px] font-semibold text-ink-2">Unterfelder je Eintrag</p>
            <label class="flex items-center gap-2 text-[13.5px] text-ink-2">
              max.
              <input class="input min-h-8 w-20 py-1" type="number" min="1" :value="f.maxItems ?? ''" @input="set(i, { maxItems: numOrUndef(($event.target as HTMLInputElement).value) })" />
            </label>
          </div>
          <SubBuilder
            :model-value="f.fields ?? []"
            nested
            :read-only="readOnly"
            :errors="errors"
            :prefix="`${prefix}${i}.fields.`"
            @update:model-value="set(i, { fields: $event })"
          />
        </div>

        <div v-if="f.type === 'blocks'" class="flex flex-col gap-2.5 rounded-md border border-dashed border-line-strong bg-surface-2 p-3">
          <p class="text-[13.5px] font-semibold text-ink-2">Erlaubte Inhaltstypen <span class="font-normal text-ink-3">– keiner gewählt = alle</span></p>
          <div class="flex flex-wrap gap-1.5">
            <button
              v-for="t in elementTypes()"
              :key="t.key"
              type="button"
              class="h-8 rounded-[8px] border px-3 text-[13.5px] font-medium transition-colors"
              :class="f.allowedTypes?.includes(t.key) ? 'border-brand bg-brand-soft text-brand' : 'border-line-strong text-ink-2 hover:border-ink-3'"
              @click="
                set(i, {
                  allowedTypes: f.allowedTypes?.includes(t.key) ? f.allowedTypes.filter((k) => k !== t.key) : [...(f.allowedTypes ?? []), t.key],
                })
              "
            >
              {{ t.name }}
            </button>
          </div>
          <label class="flex items-center gap-2 text-[13.5px] text-ink-2">
            max.
            <input class="input min-h-8 w-20 py-1" type="number" min="1" :value="f.maxItems ?? ''" @input="set(i, { maxItems: numOrUndef(($event.target as HTMLInputElement).value) })" />
            Elemente
          </label>
        </div>

        <ul v-if="fieldErrorsAt(i).length" class="flex flex-col gap-1 text-xs text-danger">
          <li v-for="[k, msg] in fieldErrorsAt(i)" :key="k">{{ msg }}</li>
        </ul>
      </fieldset>
    </div>

    <PopMenu v-if="!readOnly" align="left" :width="300">
      <template #trigger>
        <button
          type="button"
          class="flex h-10 w-full items-center justify-center gap-1.5 rounded-md border border-dashed border-line-strong text-[14px] font-semibold text-ink-2 transition-colors hover:border-brand hover:bg-brand-softer hover:text-brand"
          :class="nested && 'h-9 bg-surface'"
        >
          <PhPlus :size="14" weight="bold" /> {{ nested ? 'Unterfeld' : 'Feld' }} hinzufügen
        </button>
      </template>
      <button v-for="t in types" :key="t" type="button" class="menu-item h-auto py-1.5" @click="add(t)">
        <component :is="FIELD_TYPE_META[t].icon" :size="17" />
        <span class="flex flex-col">
          <span class="font-medium">{{ FIELD_TYPE_META[t].label }}</span>
          <span class="text-[12.5px] text-ink-3">{{ FIELD_TYPE_META[t].description }}</span>
        </span>
      </button>
    </PopMenu>
  </div>
</template>
