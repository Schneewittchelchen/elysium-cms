<script setup lang="ts">
import Modal from './Modal.vue';
import { confirmState } from '../lib/ui';

function close(ok: boolean) {
  confirmState.resolve?.(ok);
  confirmState.open = false;
  confirmState.resolve = null;
}
</script>

<template>
  <Modal :open="confirmState.open" :title="confirmState.title" :width="440" @close="close(false)">
    <p class="text-ink-2">{{ confirmState.message }}</p>
    <template #footer>
      <button class="btn" @click="close(false)">Abbrechen</button>
      <button class="btn" :class="confirmState.danger ? 'btn-danger-solid' : 'btn-primary'" autofocus @click="close(true)">
        {{ confirmState.confirmLabel }}
      </button>
    </template>
  </Modal>
</template>
