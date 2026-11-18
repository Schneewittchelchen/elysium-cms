<script setup lang="ts">
import FieldInput from './FieldInput.vue';
import type { FieldDef } from '../../lib/types';

const props = withDefaults(
  defineProps<{ fields: FieldDef[]; modelValue: Record<string, unknown>; errors?: Record<string, string>; prefix?: string }>(),
  { errors: () => ({}), prefix: '' },
);
const emit = defineEmits<{ 'update:modelValue': [value: Record<string, unknown>] }>();

function update(key: string, value: unknown) {
  emit('update:modelValue', { ...props.modelValue, [key]: value });
}
</script>

<template>
  <div class="flex flex-col gap-[18px]">
    <FieldInput
      v-for="f in fields"
      :key="f.key"
      :field="f"
      :model-value="modelValue[f.key]"
      :errors="errors"
      :path="prefix + f.key"
      @update:model-value="update(f.key, $event)"
    />
    <p v-if="fields.length === 0" class="text-[14px] text-ink-3">Dieser Inhaltstyp hat noch keine Felder.</p>
  </div>
</template>
