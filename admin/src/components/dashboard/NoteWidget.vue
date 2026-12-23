<script setup lang="ts">
import { ref, watch } from 'vue';
import { errorMessage, http } from '../../lib/api';
import { toast } from '../../lib/ui';

/** Notiz: wird beim Verlassen des Felds gespeichert */
const props = defineProps<{ text: string }>();

const note = ref(props.text);
const noteSaved = ref(true);
async function saveNote() {
  if (noteSaved.value) return;
  try {
    await http.put('/api/admin/dashboard/note', { text: note.value });
    noteSaved.value = true;
  } catch (err) {
    toast.error(errorMessage(err));
  }
}
// Neu geladen: der Stand vom Server
watch(
  () => props.text,
  (text) => (note.value = text),
);
</script>

<template>
  <div class="flex h-full flex-col px-5 pb-4">
    <textarea
      v-model="note"
      class="textarea min-h-[72px] flex-1 resize-none text-[15px]"
      maxlength="5000"
      placeholder="Was du nicht vergessen willst …"
      @input="noteSaved = false"
      @blur="saveNote"
    />
  </div>
</template>
