<script setup lang="ts">
import { computed } from 'vue';
import { PhEnvelopeSimple, PhFileText, PhGlobeSimple, PhLinkBreak, PhPhone } from '@phosphor-icons/vue';
import { addressInput, kindOf, shownAddress, toAddress, type AddressKind } from '../../lib/links';
import PageSelect from '../PageSelect.vue';

type LinkValue = { type: 'page'; pageId: number | null; newTab?: boolean } | { type: 'url'; url: string; newTab?: boolean } | null;

const props = defineProps<{ modelValue: unknown; required?: boolean }>();
const emit = defineEmits<{ 'update:modelValue': [value: LinkValue] }>();

const link = computed(() => (props.modelValue && typeof props.modelValue === 'object' ? (props.modelValue as LinkValue) : null));
const address = computed(() => (link.value?.type === 'url' ? kindOf(link.value.url) : 'url'));
const mode = computed(() => (link.value?.type === 'url' ? address.value : (link.value?.type ?? 'none')));

function setMode(next: 'page' | AddressKind) {
  if (next === mode.value) return;
  if (next === 'page') emit('update:modelValue', { type: 'page', pageId: null, newTab: link.value?.newTab ?? false });
  // Ein neuer Tab ergibt nur bei Webadressen einen Sinn
  else emit('update:modelValue', { type: 'url', url: toAddress(next, ''), newTab: next === 'url' && (link.value?.newTab ?? false) });
}

function patch(p: Record<string, unknown>) {
  emit('update:modelValue', { ...(link.value as object), ...p } as LinkValue);
}

/**
 * Beim Verlassen des Felds aufräumen (Leerzeichen, „(0)“). Maßgeblich ist der jetzige Wert, nicht das Eingabefeld: Es meldet
 * sich auch dann noch, wenn die Änderung gerade verworfen wurde und hier längst wieder eine Seite steht.
 */
function tidy() {
  if (link.value?.type !== 'url') return;
  const url = toAddress(address.value, shownAddress(link.value.url));
  if (url !== link.value.url) patch({ url });
}

const modes = [
  { value: 'page' as const, label: 'Seite', icon: PhFileText },
  { value: 'url' as const, label: 'URL', icon: PhGlobeSimple },
  { value: 'email' as const, label: 'E-Mail', icon: PhEnvelopeSimple },
  { value: 'phone' as const, label: 'Telefon', icon: PhPhone },
];
</script>

<template>
  <div class="flex flex-col gap-2">
    <div class="seg h-auto flex-wrap">
      <button
        v-for="m in modes"
        :key="m.value"
        type="button"
        class="seg-item h-8"
        :aria-pressed="mode === m.value"
        @click="setMode(m.value)"
      >
        <component :is="m.icon" :size="14" /> {{ m.label }}
      </button>
    </div>

    <div v-if="link" class="flex flex-wrap items-center gap-3">
      <PageSelect v-if="link.type === 'page'" class="max-w-[420px] flex-1" :model-value="link.pageId ?? null" title="Seite verlinken" @update:model-value="patch({ pageId: $event })" />
      <input
        v-else
        class="input input-mono max-w-[420px] flex-1"
        :type="addressInput[address].type"
        :placeholder="addressInput[address].placeholder"
        :value="shownAddress(link.url)"
        @change="tidy"
        @input="patch({ url: (address === 'url' ? '' : address === 'email' ? 'mailto:' : 'tel:') + ($event.target as HTMLInputElement).value })"
      />
      <label v-if="link.type === 'page' || address === 'url'" class="inline-flex items-center gap-2 text-[14px] text-ink-2">
        <input type="checkbox" class="size-[15px] accent-brand" :checked="link.newTab" @change="patch({ newTab: ($event.target as HTMLInputElement).checked })" />
        In neuem Tab
      </label>
      <button v-if="!required" type="button" class="icon-btn" title="Link entfernen" @click="emit('update:modelValue', null)"><PhLinkBreak :size="16" /></button>
    </div>
  </div>
</template>
