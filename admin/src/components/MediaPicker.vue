<script setup lang="ts">
import { ref, watch } from 'vue';
import { PhFolderPlus, PhMagnifyingGlass, PhUploadSimple, PhImages } from '@phosphor-icons/vue';
import Modal from './Modal.vue';
import MediaGrid from './MediaGrid.vue';
import MediaFolders from './MediaFolders.vue';
import EmptyState from './EmptyState.vue';
import { errorMessage, http } from '../lib/api';
import { loadMediaFolders, mediaFolders, pickerFolder as folder, uploadFile } from '../lib/stores';
import { toast } from '../lib/ui';
import { can } from '../lib/session';
import type { Media } from '../lib/types';

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ close: []; select: [media: Media] }>();

const items = ref<Media[]>([]);
const q = ref('');
const loading = ref(false);
const uploading = ref(false);
const input = ref<HTMLInputElement | null>(null);
const folderBar = ref<InstanceType<typeof MediaFolders> | null>(null);

async function load() {
  loading.value = true;
  try {
    const params = new URLSearchParams({ limit: '120' });
    if (q.value) params.set('q', q.value);
    else params.set('folder', folder.value === null ? 'root' : String(folder.value));
    items.value = (await http.get<{ items: Media[] }>(`/api/admin/media?${params}`)).items;
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    loading.value = false;
  }
}

watch(
  () => props.open,
  async (open) => {
    if (!open) return;
    await loadMediaFolders().catch(() => undefined);
    if (folder.value !== null && !mediaFolders.value.some((f) => f.id === folder.value)) folder.value = null;
    void load();
  },
);
watch(folder, () => props.open && load());

let timer: ReturnType<typeof setTimeout>;
watch(q, () => {
  clearTimeout(timer);
  timer = setTimeout(load, 250);
});

async function onFiles(files: FileList | null) {
  if (!files?.length) return;
  uploading.value = true;
  try {
    let last: Media | null = null;
    for (const file of Array.from(files)) last = await uploadFile(file, folder.value);
    if (last) emit('select', last);
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    uploading.value = false;
    if (input.value) input.value.value = '';
  }
}
</script>

<template>
  <Modal :open="open" title="Datei wählen" :width="880" @close="emit('close')">
    <div class="mb-4 flex items-center gap-2">
      <label class="relative flex-1">
        <PhMagnifyingGlass :size="15" class="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-3" />
        <input v-model="q" class="input pl-9" placeholder="Dateien durchsuchen …" />
      </label>
      <template v-if="can('media.manage')">
        <input ref="input" type="file" class="hidden" multiple accept="image/*,application/pdf,video/mp4" @change="onFiles(($event.target as HTMLInputElement).files)" />
        <button class="btn" @click="folderBar?.startCreate()"><PhFolderPlus :size="16" /> Neuer Ordner</button>
        <button class="btn btn-primary" :disabled="uploading" @click="input?.click()">
          <span v-if="uploading" class="size-3.5 animate-spin rounded-full border-2 border-current border-r-transparent" />
          <PhUploadSimple v-else :size="16" /> Hochladen
        </button>
      </template>
    </div>
    <div
      class="min-h-[320px]"
      @dragover.prevent
      @drop.prevent="can('media.manage') && onFiles($event.dataTransfer?.files ?? null)"
    >
      <MediaFolders ref="folderBar" v-model="folder" compact :manage="can('media.manage')" :searching="!!q" @changed="load" />
      <MediaGrid v-if="items.length" :items="items" compact :draggable="can('media.manage') && mediaFolders.length > 0" @pick="emit('select', $event)" />
      <EmptyState
        v-else-if="!loading"
        :icon="PhImages"
        :title="q ? 'Keine Treffer' : folder !== null ? 'Dieser Ordner ist leer' : 'Keine Dateien'"
        text="Lade eine Datei hoch oder zieh sie einfach hier hinein."
      />
    </div>
  </Modal>
</template>
