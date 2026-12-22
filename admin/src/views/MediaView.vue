<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { RouterLink } from 'vue-router';
import { PhCopy, PhFolderPlus, PhImages, PhMagnifyingGlass, PhTrash, PhUploadSimple, PhFilePdf } from '@phosphor-icons/vue';
import ViewFrame from '../components/ViewFrame.vue';
import PageHeader from '../components/PageHeader.vue';
import MediaGrid from '../components/MediaGrid.vue';
import MediaFolders from '../components/MediaFolders.vue';
import EmptyState from '../components/EmptyState.vue';
import Modal from '../components/Modal.vue';
import FieldWrap from '../components/FieldWrap.vue';
import { deliveryOrigin, errorMessage, http } from '../lib/api';
import { forgetMedia, loadMediaFolders, mediaFolders, rememberMedia, uploadFile } from '../lib/stores';
import { can } from '../lib/session';
import { confirmDialog, formatBytes, formatDate, toast } from '../lib/ui';
import type { Media, MediaUse } from '../lib/types';

const items = ref<Media[]>([]);
const total = ref(0);
const q = ref('');
const kind = ref<'' | 'image' | 'document' | 'video'>('');
const loading = ref(true);
const uploading = ref(0);
const dragOver = ref(false);
const input = ref<HTMLInputElement | null>(null);
/** Aktueller Ordner, null = oberste Ebene. Die Suche geht über alle Ordner. */
const folder = ref<number | null>(null);
const folderBar = ref<InstanceType<typeof MediaFolders> | null>(null);
const refreshFolders = () => loadMediaFolders().catch((err) => toast.error(errorMessage(err)));

async function load() {
  loading.value = true;
  try {
    const params = new URLSearchParams({ limit: '200' });
    if (q.value) params.set('q', q.value);
    else params.set('folder', folder.value === null ? 'root' : String(folder.value));
    if (kind.value) params.set('kind', kind.value);
    const res = await http.get<{ items: Media[]; total: number }>(`/api/admin/media?${params}`);
    items.value = res.items;
    total.value = res.total;
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    loading.value = false;
  }
}
onMounted(() => {
  void refreshFolders();
  void load();
});
watch([kind, folder], load);
let timer: ReturnType<typeof setTimeout>;
watch(q, () => {
  clearTimeout(timer);
  timer = setTimeout(load, 250);
});

async function onFiles(files: FileList | null | undefined) {
  if (!files?.length || !can('media.manage')) return;
  const list = Array.from(files);
  uploading.value = list.length;
  let ok = 0;
  for (const file of list) {
    try {
      const m = await uploadFile(file, folder.value);
      items.value.unshift(m);
      total.value++;
      ok++;
    } catch (err) {
      toast.error(`${file.name}: ${errorMessage(err)}`);
    } finally {
      uploading.value--;
    }
  }
  if (ok) toast.success(ok === 1 ? 'Datei hochgeladen' : `${ok} Dateien hochgeladen`);
  if (ok) void refreshFolders();
  if (input.value) input.value.value = '';
}

// Detailansicht
const current = ref<Media | null>(null);
const alt = ref('');
const name = ref('');
const focus = ref<{ x: number; y: number } | null>(null);
const inFolder = ref<number | null>(null);
watch(current, (m) => {
  alt.value = m?.alt ?? '';
  name.value = m?.originalName ?? '';
  inFolder.value = m?.folderId ?? null;
  focus.value = m && m.focusX != null && m.focusY != null ? { x: m.focusX, y: m.focusY } : null;
});
// Wo ist die Datei eingesetzt? (null = wird noch geladen)
const uses = ref<MediaUse[] | null>(null);
const usesHidden = ref(0);
watch(
  () => current.value?.id,
  async (id) => {
    uses.value = null;
    usesHidden.value = 0;
    if (!id) return;
    try {
      const res = await http.get<{ uses: MediaUse[]; hidden: number }>(`/api/admin/media/${id}/usage`);
      if (current.value?.id !== id) return;
      uses.value = res.uses;
      usesHidden.value = res.hidden;
    } catch {
      if (current.value?.id === id) uses.value = [];
    }
  },
);
const useCount = computed(() => (uses.value?.length ?? 0) + usesHidden.value);

const focusChanged = computed(
  () => !!current.value && ((focus.value?.x ?? null) !== current.value.focusX || (focus.value?.y ?? null) !== current.value.focusY),
);
const dirty = computed(
  () =>
    current.value &&
    (alt.value !== current.value.alt || name.value !== current.value.originalName || inFolder.value !== current.value.folderId || focusChanged.value),
);

/** Fokuspunkt per Klick ins Bild setzen (0–1) */
function setFocus(e: MouseEvent) {
  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
  focus.value = {
    x: Math.round(((e.clientX - rect.left) / rect.width) * 1000) / 1000,
    y: Math.round(((e.clientY - rect.top) / rect.height) * 1000) / 1000,
  };
}
const objectPosition = computed(() => `${(focus.value?.x ?? 0.5) * 100}% ${(focus.value?.y ?? 0.5) * 100}%`);

async function saveDetails() {
  if (!current.value) return;
  try {
    const m = await http.patch<Media>(`/api/admin/media/${current.value.id}`, {
      alt: alt.value,
      originalName: name.value,
      focusX: focus.value?.x ?? null,
      focusY: focus.value?.y ?? null,
      folderId: inFolder.value,
    });
    const moved = m.folderId !== current.value.folderId;
    rememberMedia(m);
    items.value = items.value.map((x) => (x.id === m.id ? m : x));
    current.value = m;
    toast.success('Gespeichert');
    if (moved) {
      void refreshFolders();
      // Liegt die Datei jetzt woanders, verschwindet sie aus dem angezeigten Ordner
      if (!q.value && m.folderId !== folder.value) {
        items.value = items.value.filter((x) => x.id !== m.id);
        total.value--;
        current.value = null;
      }
    }
  } catch (err) {
    toast.error(errorMessage(err));
  }
}

async function remove() {
  const m = current.value;
  if (!m) return;
  const ok = await confirmDialog({
    title: 'Datei löschen?',
    message: useCount.value
      ? `„${m.originalName}“ wird endgültig gelöscht – obwohl sie noch an ${useCount.value === 1 ? 'einer Stelle' : `${useCount.value} Stellen`} eingesetzt ist${
          uses.value?.length ? ` (${uses.value.slice(0, 3).map((u) => u.title).join(', ')}${useCount.value > 3 ? ' …' : ''})` : ''
        }. Dort bleibt das Feld dann leer.`
      : `„${m.originalName}“ wird endgültig gelöscht. Sie wird nirgends verwendet.`,
    confirmLabel: 'Löschen',
    danger: true,
  });
  if (!ok) return;
  try {
    await http.del(`/api/admin/media/${m.id}`);
    forgetMedia(m.id);
    items.value = items.value.filter((x) => x.id !== m.id);
    total.value--;
    current.value = null;
    toast.success('Datei gelöscht');
    void refreshFolders();
  } catch (err) {
    toast.error(errorMessage(err));
  }
}

function copyUrl(m: Media) {
  navigator.clipboard.writeText(`${deliveryOrigin}${m.url}`).then(() => toast.success('URL kopiert'));
}

const filters = [
  { value: '' as const, label: 'Alle' },
  { value: 'image' as const, label: 'Bilder' },
  { value: 'document' as const, label: 'Dokumente' },
  { value: 'video' as const, label: 'Videos' },
];
</script>

<template>
  <ViewFrame width="wide">
    <div
      class="relative min-h-[calc(100vh-72px)]"
      @dragover.prevent="can('media.manage') && $event.dataTransfer?.types.includes('Files') && (dragOver = true)"
      @dragleave.self="dragOver = false"
      @drop.prevent="(dragOver = false), onFiles($event.dataTransfer?.files)"
    >
      <PageHeader title="Medien" :description="`${total === 1 ? '1 Datei' : `${total} Dateien`}${folder !== null && !q ? ' in diesem Ordner' : ''} · JPG, PNG, GIF, WebP, AVIF, PDF und MP4 bis 25 MB`">
        <template v-if="can('media.manage')">
          <input ref="input" type="file" class="hidden" multiple accept="image/*,application/pdf,video/mp4" @change="onFiles(($event.target as HTMLInputElement).files)" />
          <button class="btn" data-tour="media-folder-new" @click="folderBar?.startCreate()"><PhFolderPlus :size="16" /> Neuer Ordner</button>
          <button class="btn btn-primary" data-tour="media-upload" :disabled="uploading > 0" @click="input?.click()">
            <span v-if="uploading" class="size-3.5 animate-spin rounded-full border-2 border-current border-r-transparent" />
            <PhUploadSimple v-else :size="16" />
            {{ uploading ? `Lade hoch (${uploading}) …` : 'Hochladen' }}
          </button>
        </template>
      </PageHeader>

      <div class="mb-5 flex flex-wrap items-center gap-3" data-tour="media-filter">
        <div class="seg">
          <button
            v-for="f in filters"
            :key="f.value"
            class="seg-item"
            :aria-pressed="kind === f.value"
            @click="kind = f.value"
          >
            {{ f.label }}
          </button>
        </div>
        <label class="relative w-full sm:ml-auto sm:max-w-[300px]">
          <PhMagnifyingGlass :size="15" class="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-3" />
          <input v-model="q" class="input pl-9" placeholder="Name oder Alt-Text …" />
        </label>
      </div>

      <MediaFolders ref="folderBar" v-model="folder" :manage="can('media.manage')" :searching="!!q" @changed="load" />

      <MediaGrid v-if="items.length" data-tour="media-grid" :items="items" :draggable="can('media.manage') && mediaFolders.length > 0" @pick="current = $event" />
      <EmptyState
        v-else-if="!loading"
        :icon="PhImages"
        :title="q || kind ? 'Keine Treffer' : folder !== null ? 'Dieser Ordner ist leer' : mediaFolders.length ? 'Keine Dateien außerhalb der Ordner' : 'Noch keine Medien'"
        text="Zieh Dateien einfach in dieses Fenster oder nutze „Hochladen“."
      />

      <div
        v-if="dragOver"
        class="pointer-events-none absolute inset-0 z-10 grid place-items-center rounded-lg border-2 border-dashed border-brand bg-brand-softer/90"
      >
        <p class="flex items-center gap-2 text-[16px] font-medium text-brand"><PhUploadSimple :size="20" /> Loslassen zum Hochladen</p>
      </div>
    </div>

    <Modal :open="!!current" :title="current?.originalName ?? ''" :width="760" @close="current = null">
      <div v-if="current" class="grid gap-6 grid-cols-1 md:grid-cols-[minmax(0,1fr)_260px]">
        <div class="flex flex-col gap-3">
          <div class="grid min-h-[260px] place-items-center overflow-hidden rounded-md bg-sunk">
            <div v-if="current.mime.startsWith('image/')" class="relative cursor-crosshair" title="Klicken, um den Fokuspunkt zu setzen" @click="setFocus">
              <img :src="current.url" :alt="current.alt" class="block max-h-[52vh] object-contain select-none" draggable="false" />
              <span
                v-if="focus"
                class="pointer-events-none absolute size-7 -translate-x-1/2 -translate-y-1/2 rounded-full border-[3px] border-white shadow-[0_0_0_1px_rgb(0_0_0/0.35),0_2px_8px_rgb(0_0_0/0.3)]"
                :style="{ left: `${focus.x * 100}%`, top: `${focus.y * 100}%` }"
              >
                <span class="absolute inset-[7px] rounded-full bg-white" />
              </span>
            </div>
            <video v-else-if="current.mime.startsWith('video/')" :src="current.url" controls class="max-h-[60vh]" />
            <PhFilePdf v-else :size="56" weight="duotone" class="text-ink-3" />
          </div>
          <div v-if="current.mime.startsWith('image/')" class="flex items-end gap-3">
            <div v-for="r in [{ l: '16:9', w: 112, h: 63 }, { l: '1:1', w: 63, h: 63 }, { l: '4:5', w: 56, h: 70 }]" :key="r.l" class="flex flex-col gap-1">
              <img :src="current.url" alt="" class="rounded-[6px] object-cover" :style="{ width: `${r.w}px`, height: `${r.h}px`, objectPosition }" />
              <span class="text-[11.5px] text-ink-3">{{ r.l }}</span>
            </div>
            <p class="flex-1 text-[12.5px] leading-snug text-ink-3">
              {{ focus ? 'So schneiden Frontends das Bild zu (?w=…&h=…).' : 'Klick ins Bild, um festzulegen, was beim Zuschneiden sichtbar bleibt.' }}
            </p>
          </div>
        </div>
        <div class="flex flex-col gap-4">
          <FieldWrap label="Alt-Text" hint="Beschreibt das Bild für Screenreader und Suchmaschinen.">
            <textarea v-model="alt" class="textarea min-h-[80px]" :disabled="!can('media.manage')" />
          </FieldWrap>
          <FieldWrap label="Dateiname">
            <input v-model="name" class="input" :disabled="!can('media.manage')" />
          </FieldWrap>
          <FieldWrap v-if="mediaFolders.length" label="Ordner">
            <select v-model="inFolder" class="select" :disabled="!can('media.manage')">
              <option :value="null">Oberste Ebene</option>
              <option v-for="f in mediaFolders" :key="f.id" :value="f.id">{{ f.path.join(' / ') }}</option>
            </select>
          </FieldWrap>
          <dl class="grid grid-cols-[80px_1fr] gap-y-1.5 text-[13.5px]">
            <dt class="text-ink-3">Typ</dt>
            <dd>{{ current.mime }}</dd>
            <template v-if="current.width">
              <dt class="text-ink-3">Größe</dt>
              <dd>{{ current.width }} × {{ current.height }} px</dd>
            </template>
            <dt class="text-ink-3">Datei</dt>
            <dd>{{ formatBytes(current.size) }}</dd>
            <dt class="text-ink-3">Hochgeladen</dt>
            <dd>{{ formatDate(current.createdAt) }}</dd>
            <dt class="text-ink-3">ID</dt>
            <dd class="font-mono">{{ current.id }}</dd>
          </dl>
          <button class="btn btn-sm w-fit" @click="copyUrl(current)"><PhCopy :size="14" /> URL kopieren</button>
          <div v-if="uses" class="flex flex-col gap-1.5 border-t border-line pt-3.5">
            <p class="text-[13.5px] font-semibold text-ink-2">Verwendet in</p>
            <p v-if="!useCount" class="text-[13.5px] text-ink-3">Nirgends – die Datei ist nicht eingesetzt.</p>
            <ul v-else class="flex max-h-[168px] flex-col gap-2 overflow-y-auto">
              <li v-for="u in uses" :key="`${u.kind}-${u.id}`" class="text-[13.5px] leading-snug">
                <RouterLink v-if="u.to" :to="u.to" class="font-medium text-brand hover:underline">{{ u.title }}</RouterLink>
                <span v-else class="font-medium">{{ u.title }}</span>
                <span class="block text-[12.5px] text-ink-3">
                  {{ [u.info, ...u.where].join(' · ') }}<template v-if="u.liveOnly"> · nur noch im veröffentlichten Stand</template>
                </span>
              </li>
              <li v-if="usesHidden" class="text-[12.5px] text-ink-3">
                {{ uses.length ? 'und ' : '' }}{{ usesHidden === 1 ? 'eine Stelle' : `${usesHidden} Stellen` }} außerhalb deines Bereichs
              </li>
            </ul>
          </div>
        </div>
      </div>
      <template #footer>
        <button v-if="can('media.manage')" class="btn btn-danger mr-auto" @click="remove"><PhTrash :size="15" /> Löschen</button>
        <button class="btn" @click="current = null">Schließen</button>
        <button v-if="can('media.manage')" class="btn btn-primary" :disabled="!dirty" @click="saveDetails">Speichern</button>
      </template>
    </Modal>
  </ViewFrame>
</template>
