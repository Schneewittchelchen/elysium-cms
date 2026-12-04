<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';
import Modal from './Modal.vue';
import FieldWrap from './FieldWrap.vue';

/** Kleiner Dialog, der nur nach einem Namen fragt (Vorlage speichern, Block anlegen, umbenennen) */
const props = defineProps<{ open: boolean; title: string; subtitle?: string; label?: string; initial?: string; confirmLabel?: string; busy?: boolean }>();
const emit = defineEmits<{ close: []; submit: [name: string] }>();

const name = ref('');
const input = ref<HTMLInputElement>();
watch(
  () => props.open,
  async (open) => {
    if (!open) return;
    name.value = props.initial ?? '';
    // Gleich lostippen können – ein vorgeschlagener Name ist markiert und wird beim Tippen ersetzt
    await nextTick();
    input.value?.focus();
    input.value?.select();
  },
);
</script>

<template>
  <Modal :open="open" :title="title" :subtitle="subtitle" :width="460" @close="emit('close')">
    <form id="name-modal" @submit.prevent="name.trim() && emit('submit', name.trim())">
      <FieldWrap :label="label ?? 'Name'" for="name-modal-input" required>
        <input id="name-modal-input" ref="input" v-model="name" class="input" maxlength="120" required />
      </FieldWrap>
    </form>
    <template #footer>
      <button class="btn" @click="emit('close')">Abbrechen</button>
      <button class="btn btn-primary" form="name-modal" :disabled="busy || !name.trim()">{{ confirmLabel ?? 'Speichern' }}</button>
    </template>
  </Modal>
</template>
