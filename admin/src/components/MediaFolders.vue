<script setup lang="ts">
import { computed, nextTick, ref } from 'vue';
import { PhCaretRight, PhDotsThree, PhFolder, PhPencilSimple, PhTrash } from '@phosphor-icons/vue';
import Modal from './Modal.vue';
import PopMenu from './PopMenu.vue';
import FieldWrap from './FieldWrap.vue';
import { errorMessage, http } from '../lib/api';
import { FOLDER_DRAG, MEDIA_DRAG, loadMediaFolders, mediaFolders } from '../lib/stores';
import { confirmDialog, toast } from '../lib/ui';
import type { MediaFolder } from '../lib/types';

/**
 * Ordner der Medienverwaltung: Pfad zum aktuellen Ordner und seine Unterordner. Dateien und Ordner lassen sich
 * auf einen Ordner (oder eine Stelle im Pfad) ziehen. Dieselbe Leiste steckt in der Medienansicht und im Auswahldialog.
 */
const props = defineProps<{
  modelValue: number | null;
  manage?: boolean;
  /** Bei einer Suche über alle Ordner ausgeblendet */
  searching?: boolean;
  /** Kleinere Kacheln – wie das Dateiraster im Auswahldialog */
  compact?: boolean;
}>();
const emit = defineEmits<{ 'update:modelValue': [id: number | null]; changed: [] }>();

const byId = computed(() => new Map(mediaFolders.value.map((f) => [f.id, f])));
const current = computed(() => (props.modelValue === null ? null : (byId.value.get(props.modelValue) ?? null)));
const trail = computed(() => {
  const out: MediaFolder[] = [];
  let f = current.value;
  while (f) {
    out.unshift(f);
    f = f.parentId === null ? null : (byId.value.get(f.parentId) ?? null);
  }
  return out;
});
const children = computed(() => mediaFolders.value.filter((f) => f.parentId === props.modelValue));

/** Dateien im Ordner samt Unterordnern */
function count(folder: MediaFolder) {
  const prefix = folder.path.join('/') + '/';
  return mediaFolders.value.reduce((n, f) => (f.id === folder.id || (f.path.join('/') + '/').startsWith(prefix) ? n + f.files : n), 0);
}
const hasChildren = (folder: MediaFolder) => mediaFolders.value.some((f) => f.parentId === folder.id);
/** Zweite Zeile der Kachel: „3 Dateien · 2 Ordner“ */
function summary(folder: MediaFolder) {
  const files = count(folder);
  const subs = mediaFolders.value.filter((f) => f.parentId === folder.id).length;
  const parts = [files === 1 ? '1 Datei' : `${files} Dateien`];
  if (subs) parts.push(subs === 1 ? '1 Ordner' : `${subs} Ordner`);
  return files || subs ? parts.join(' · ') : 'Leer';
}

const go = (id: number | null) => emit('update:modelValue', id);

// ---------------------------------------------------------------- Ziehen & Ablegen

const NONE = -1;
const dropTarget = ref<number | null>(NONE);

function onOver(e: DragEvent, target: number | null) {
  const types = e.dataTransfer?.types ?? [];
  if (!props.manage || !(types.includes(MEDIA_DRAG) || types.includes(FOLDER_DRAG))) return;
  e.preventDefault();
  e.dataTransfer!.dropEffect = 'move';
  dropTarget.value = target;
}
function onLeave(target: number | null) {
  if (dropTarget.value === target) dropTarget.value = NONE;
}
async function onDrop(e: DragEvent, target: number | null) {
  dropTarget.value = NONE;
  if (!props.manage || !e.dataTransfer) return;
  const mediaId = Number(e.dataTransfer.getData(MEDIA_DRAG));
  const folderId = Number(e.dataTransfer.getData(FOLDER_DRAG));
  const where = target === null ? 'die oberste Ebene' : `„${byId.value.get(target)?.name ?? ''}“`;
  try {
    if (mediaId) await http.post('/api/admin/media/move', { ids: [mediaId], folderId: target });
    else if (folderId && folderId !== target) await http.patch(`/api/admin/media/folders/${folderId}`, { parentId: target });
    else return;
    toast.success(`In ${where} verschoben`);
    await loadMediaFolders();
    emit('changed');
  } catch (err) {
    toast.error(errorMessage(err));
  }
}
function onFolderDrag(e: DragEvent, folder: MediaFolder) {
  e.dataTransfer?.setData(FOLDER_DRAG, String(folder.id));
  if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
}

// ---------------------------------------------------------------- Anlegen, umbenennen, löschen

const dialog = ref<{ folder: MediaFolder | null } | null>(null);
const name = ref('');
const saving = ref(false);
const nameInput = ref<HTMLInputElement | null>(null);

async function openDialog(folder: MediaFolder | null) {
  name.value = folder?.name ?? '';
  dialog.value = { folder };
  await nextTick();
  nameInput.value?.focus();
  nameInput.value?.select();
}
/** „Neuer Ordner“ – legt im aktuellen Ordner an */
const startCreate = () => openDialog(null);
defineExpose({ startCreate });

async function submit() {
  if (!dialog.value || !name.value.trim() || saving.value) return;
  saving.value = true;
  try {
    const folder = dialog.value.folder;
    if (folder) await http.patch(`/api/admin/media/folders/${folder.id}`, { name: name.value });
    else await http.post('/api/admin/media/folders', { name: name.value, parentId: props.modelValue });
    await loadMediaFolders();
    dialog.value = null;
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    saving.value = false;
  }
}

async function remove(folder: MediaFolder) {
  const files = count(folder);
  // Ein leerer Ordner verschwindet ohne Nachfrage – es geht nichts verloren
  if (files || hasChildren(folder)) {
    const parent = folder.parentId === null ? null : byId.value.get(folder.parentId);
    const ok = await confirmDialog({
      title: `Ordner „${folder.name}“ löschen?`,
      message: `${hasChildren(folder) ? 'Der Ordner und seine Unterordner verschwinden.' : 'Der Ordner verschwindet.'} Dateien werden dabei nicht gelöscht${
        files ? ` – die ${files === 1 ? 'Datei' : `${files} Dateien`} darin ${files === 1 ? 'liegt' : 'liegen'} danach ${parent ? `in „${parent.name}“` : 'auf der obersten Ebene'}` : ''
      }.`,
      confirmLabel: 'Ordner löschen',
      danger: true,
    });
    if (!ok) return;
  }
  try {
    await http.del(`/api/admin/media/folders/${folder.id}`);
    await loadMediaFolders();
    emit('changed');
  } catch (err) {
    toast.error(errorMessage(err));
  }
}
</script>

<template>
  <div v-if="!searching && (current || children.length)" class="mb-5 flex flex-col gap-3">
    <nav v-if="current" class="-ml-1.5 flex flex-wrap items-center gap-0.5 text-[15px]" aria-label="Ordnerpfad">
      <button
        type="button"
        class="rounded-xs px-1.5 py-0.5 transition-colors"
        :class="dropTarget === null ? 'bg-brand-softer text-brand' : 'text-ink-2 hover:bg-sunk hover:text-ink'"
        @click="go(null)"
        @dragover="onOver($event, null)"
        @dragleave="onLeave(null)"
        @drop.prevent="onDrop($event, null)"
      >
        Medien
      </button>
      <template v-for="(f, i) in trail" :key="f.id">
        <PhCaretRight :size="11" weight="bold" class="text-ink-3" />
        <span v-if="i === trail.length - 1" class="px-1.5 py-0.5 font-medium">{{ f.name }}</span>
        <button
          v-else
          type="button"
          class="rounded-xs px-1.5 py-0.5 transition-colors"
          :class="dropTarget === f.id ? 'bg-brand-softer text-brand' : 'text-ink-2 hover:bg-sunk hover:text-ink'"
          @click="go(f.id)"
          @dragover="onOver($event, f.id)"
          @dragleave="onLeave(f.id)"
          @drop.prevent="onDrop($event, f.id)"
        >
          {{ f.name }}
        </button>
      </template>
    </nav>

    <!-- Dieselben Kacheln wie im Dateiraster: gleiche Spalten, gleiche Höhe -->
    <ul v-if="children.length" class="grid gap-3" :class="compact ? 'grid-cols-[repeat(auto-fill,minmax(120px,1fr))]' : 'grid-cols-[repeat(auto-fill,minmax(168px,1fr))]'">
      <li v-for="f in children" :key="f.id">
        <div
          class="group relative overflow-hidden rounded-md border bg-surface transition hover:-translate-y-px hover:shadow-float"
          :class="dropTarget === f.id ? 'border-brand ring-2 ring-brand' : 'border-line'"
          :draggable="manage"
          @dragstart="onFolderDrag($event, f)"
          @dragover="onOver($event, f.id)"
          @dragleave="onLeave(f.id)"
          @drop.prevent="onDrop($event, f.id)"
        >
          <button type="button" class="flex w-full flex-col text-left" @click="go(f.id)">
            <span class="grid aspect-[4/3] w-full place-items-center transition-colors" :class="dropTarget === f.id ? 'bg-brand-soft text-brand' : 'bg-brand-softer text-brand'">
              <PhFolder :size="compact ? 44 : 60" weight="duotone" />
            </span>
            <span class="flex flex-col gap-0.5 px-2.5 py-2">
              <span class="truncate text-[13.5px] font-medium">{{ f.name }}</span>
              <span class="truncate text-[11.5px] text-ink-3">{{ summary(f) }}</span>
            </span>
          </button>
          <span v-if="manage" class="absolute top-1.5 right-1.5">
            <PopMenu :width="200">
              <template #trigger>
                <button type="button" class="icon-btn icon-btn-sm bg-surface/80 backdrop-blur-sm" :aria-label="`Aktionen für Ordner ${f.name}`"><PhDotsThree :size="17" weight="bold" /></button>
              </template>
              <button class="menu-item" @click="openDialog(f)"><PhPencilSimple :size="17" /> Umbenennen</button>
              <button class="menu-item menu-item-danger" @click="remove(f)"><PhTrash :size="17" /> Löschen</button>
            </PopMenu>
          </span>
        </div>
      </li>
    </ul>
  </div>

  <Modal :open="!!dialog" :title="dialog?.folder ? 'Ordner umbenennen' : 'Neuer Ordner'" :subtitle="!dialog?.folder && current ? `in „${current.name}“` : undefined" :width="420" @close="dialog = null">
    <form id="media-folder-form" @submit.prevent="submit">
      <FieldWrap label="Name" for="media-folder-name">
        <input id="media-folder-name" ref="nameInput" v-model="name" class="input" maxlength="60" autocomplete="off" data-1p-ignore data-lpignore="true" />
      </FieldWrap>
    </form>
    <template #footer>
      <button type="button" class="btn" @click="dialog = null">Abbrechen</button>
      <button type="submit" form="media-folder-form" class="btn btn-primary" :disabled="!name.trim() || saving">{{ dialog?.folder ? 'Speichern' : 'Anlegen' }}</button>
    </template>
  </Modal>
</template>
