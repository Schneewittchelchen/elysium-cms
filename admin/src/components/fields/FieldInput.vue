<script setup lang="ts">
import { computed, useId } from 'vue';
import FieldWrap from '../FieldWrap.vue';
import ToggleSwitch from '../ToggleSwitch.vue';
import RichTextInput from './RichTextInput.vue';
import LinkInput from './LinkInput.vue';
import MediaInput from './MediaInput.vue';
import RepeaterInput from './RepeaterInput.vue';
import BlocksInput from './BlocksInput.vue';
import RecordInput from './RecordInput.vue';
import type { FieldDef } from '../../lib/types';

const props = defineProps<{ field: FieldDef; modelValue: unknown; errors: Record<string, string>; path: string }>();
const emit = defineEmits<{ 'update:modelValue': [value: unknown] }>();

const id = useId();
const error = computed(() => props.errors[props.path]);
const value = computed({
  get: () => props.modelValue,
  set: (v) => emit('update:modelValue', v),
});
const text = computed({
  get: () => (typeof props.modelValue === 'string' ? props.modelValue : ''),
  set: (v: string) => emit('update:modelValue', v),
});
const maxLength = computed(() => props.field.maxLength ?? (props.field.type === 'text' ? 1000 : 20000));
const showCounter = computed(() => props.field.maxLength !== undefined && (props.field.type === 'text' || props.field.type === 'textarea'));

const multi = computed<string[]>(() => (Array.isArray(props.modelValue) ? (props.modelValue as string[]) : []));
function toggleOption(v: string) {
  const set = new Set(multi.value);
  if (set.has(v)) set.delete(v);
  else set.add(v);
  emit('update:modelValue', (props.field.options ?? []).map((o) => o.value).filter((x) => set.has(x)));
}
</script>

<template>
  <FieldWrap :label="field.label" :for="id" :required="field.required" :hint="field.help" :error="error">
    <template v-if="showCounter" #aside>
      <span class="font-mono text-[12px]" :class="text.length > maxLength * 0.9 ? 'text-draft' : 'text-ink-3'">
        {{ text.length }}/{{ maxLength }}
      </span>
    </template>

    <input
      v-if="field.type === 'text'"
      :id="id"
      v-model="text"
      class="input"
      :type="field.secret ? 'password' : 'text'"
      :placeholder="field.placeholder"
      :maxlength="maxLength"
      :aria-invalid="!!error"
      :autocomplete="field.secret ? 'new-password' : 'off'"
    />

    <textarea
      v-else-if="field.type === 'textarea'"
      :id="id"
      v-model="text"
      class="textarea"
      rows="4"
      :placeholder="field.placeholder"
      :maxlength="maxLength"
      :aria-invalid="!!error"
    />

    <RichTextInput v-else-if="field.type === 'richtext'" v-model="value" :invalid="!!error" :placeholder="field.placeholder" />

    <input
      v-else-if="field.type === 'number'"
      :id="id"
      class="input max-w-[220px]"
      type="number"
      :value="modelValue ?? ''"
      :min="field.min"
      :max="field.max"
      :placeholder="field.placeholder"
      :aria-invalid="!!error"
      @input="emit('update:modelValue', ($event.target as HTMLInputElement).value === '' ? null : Number(($event.target as HTMLInputElement).value))"
    />

    <ToggleSwitch v-else-if="field.type === 'boolean'" :model-value="modelValue === true" @update:model-value="emit('update:modelValue', $event)">
      {{ modelValue === true ? 'Ja' : 'Nein' }}
    </ToggleSwitch>

    <template v-else-if="field.type === 'select'">
      <div v-if="field.multiple" class="flex flex-wrap gap-1.5">
        <button
          v-for="o in field.options"
          :key="o.value"
          type="button"
          class="h-8 rounded-sm border px-3 text-[14px] font-medium transition-colors"
          :class="multi.includes(o.value) ? 'border-brand bg-brand-soft text-brand' : 'border-line-strong text-ink-2 hover:border-ink-3'"
          :aria-pressed="multi.includes(o.value)"
          @click="toggleOption(o.value)"
        >
          {{ o.label }}
        </button>
      </div>
      <select
        v-else
        :id="id"
        class="select max-w-[360px]"
        :value="modelValue ?? ''"
        :aria-invalid="!!error"
        @change="emit('update:modelValue', ($event.target as HTMLSelectElement).value || null)"
      >
        <option value="">– bitte wählen –</option>
        <option v-for="o in field.options" :key="o.value" :value="o.value">{{ o.label }}</option>
      </select>
    </template>

    <input
      v-else-if="field.type === 'date'"
      :id="id"
      class="input max-w-[220px]"
      type="date"
      :value="modelValue ?? ''"
      :aria-invalid="!!error"
      @input="emit('update:modelValue', ($event.target as HTMLInputElement).value || null)"
    />

    <LinkInput v-else-if="field.type === 'link'" v-model="value" :required="field.required" />

    <MediaInput v-else-if="field.type === 'media'" v-model="value" :invalid="!!error" />

    <RepeaterInput v-else-if="field.type === 'repeater'" v-model="value" :field="field" :errors="errors" :path="path" />

    <BlocksInput v-else-if="field.type === 'blocks'" v-model="value" :field="field" :errors="errors" :path="path" />

    <RecordInput v-else-if="field.type === 'record'" v-model="value" :field="field" :invalid="!!error" />
  </FieldWrap>
</template>
