<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router';
import { PhBookmarkSimple, PhLinkSimple, PhPencilSimple, PhPlus, PhTrash } from '@phosphor-icons/vue';
import ViewFrame from '../components/ViewFrame.vue';
import SectionTabs from '../components/SectionTabs.vue';
import { SECTIONS } from '../lib/sections';
import PageHeader from '../components/PageHeader.vue';
import Modal from '../components/Modal.vue';
import NameModal from '../components/NameModal.vue';
import FieldWrap from '../components/FieldWrap.vue';
import EmptyState from '../components/EmptyState.vue';
import FieldForm from '../components/fields/FieldForm.vue';
import TypePicker from '../components/editor/TypePicker.vue';
import LanguageMenu, { type LanguageState } from '../components/LanguageMenu.vue';
import { errorMessage, fieldErrors, http } from '../lib/api';
import { library, loadLibrary } from '../lib/library';
import { loadTypes, typeByKey } from '../lib/stores';
import { can, session } from '../lib/session';
import { clone, confirmDialog, relativeTime, toast } from '../lib/ui';
import { registerUnsaved } from '../lib/unsaved';
import type { ContentType, GlobalBlock, Template } from '../lib/types';

const route = useRoute();
const router = useRouter();
const loading = ref(true);
const tab = computed<'templates' | 'blocks'>(() => (route.query.tab === 'blocks' ? 'blocks' : 'templates'));
const mayEdit = can('pages.edit');
const mayPublish = can('pages.publish');

onMounted(async () => {
  try {
    await Promise.all([loadLibrary(true), loadTypes()]);
    const wanted = Number(route.query.block);
    const block = wanted ? library.blocks.find((b) => b.id === wanted) : null;
    if (block) openBlock(block);
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    loading.value = false;
  }
});

const typeNames = (keys: string[]) => keys.map((k) => typeByKey(k)?.name ?? k).join(' · ');

// ---------------------------------------------------------------- Vorlagen
const renaming = ref<Template | null>(null);
const busy = ref(false);

async function rename(name: string) {
  if (!renaming.value) return;
  busy.value = true;
  try {
    await http.patch(`/api/admin/templates/${renaming.value.id}`, { name });
    renaming.value = null;
    await loadLibrary(true);
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    busy.value = false;
  }
}

async function removeTemplate(t: Template) {
  const ok = await confirmDialog({ title: 'Vorlage löschen?', message: `„${t.name}“ wird entfernt. Was daraus schon eingefügt wurde, bleibt unverändert.`, confirmLabel: 'Löschen', danger: true });
  if (!ok) return;
  try {
    await http.del(`/api/admin/templates/${t.id}`);
    await loadLibrary(true);
    toast.success('Vorlage gelöscht');
  } catch (err) {
    toast.error(errorMessage(err));
  }
}

// ---------------------------------------------------------------- Globale Blöcke
const defaultLang = computed(() => session.languages[0]?.code ?? 'de');
const edit = reactive({
  open: false,
  block: null as GlobalBlock | null,
  name: '',
  lang: '',
  data: {} as Record<string, unknown>,
  /** Übersetzungen, an denen gearbeitet wird; `null` = wird beim Speichern entfernt */
  translations: {} as Record<string, Record<string, unknown> | null>,
  errors: {} as Record<string, string>,
  saving: false,
});
const editType = computed(() => (edit.block ? typeByKey(edit.block.type) : undefined));
const translating = computed(() => edit.lang !== defaultLang.value);
const hasTranslation = computed(() => !!edit.translations[edit.lang]);
const blockLangState = (code: string): LanguageState => (code === defaultLang.value ? 'default' : edit.translations[code] ? 'translated' : 'missing');

function openBlock(block: GlobalBlock) {
  Object.assign(edit, {
    open: true,
    block,
    name: block.name,
    lang: defaultLang.value,
    data: clone(block.data),
    translations: clone(block.translations) as Record<string, Record<string, unknown> | null>,
    errors: {},
  });
  openedAs = blockState();
}
/** Name, Inhalt und Übersetzungen, wie sie beim Öffnen waren */
let openedAs = '';
const blockState = () => JSON.stringify([edit.name, edit.data, edit.translations]);
const blockDirty = () => edit.open && blockState() !== openedAs;
onBeforeUnmount(registerUnsaved(blockDirty));
const mayLeave = async () => !blockDirty() || confirmDialog({ title: 'Ungespeicherte Änderungen', message: 'Trotzdem schließen?', confirmLabel: 'Schließen', danger: true });
onBeforeRouteLeave(mayLeave);
async function askClose() {
  if (await mayLeave()) closeBlock();
}
function closeBlock() {
  edit.open = false;
  if (route.query.block) void router.replace({ query: { tab: 'blocks' } });
}
/** Was im Formular steht: die Standardsprache oder die gewählte Übersetzung (neu: vorausgefüllt mit dem Original) */
const form = computed({
  get: () => (translating.value ? (edit.translations[edit.lang] ?? edit.data) : edit.data),
  set: (next: Record<string, unknown>) => {
    if (translating.value) edit.translations[edit.lang] = next;
    else edit.data = next;
  },
});
watch(
  () => edit.lang,
  () => (edit.errors = {}),
);

async function saveBlock() {
  if (!edit.block) return;
  edit.saving = true;
  edit.errors = {};
  try {
    const before = edit.block.translations;
    const changed = Object.fromEntries(Object.entries(edit.translations).filter(([lang, data]) => JSON.stringify(data) !== JSON.stringify(before[lang] ?? null)));
    await http.patch(`/api/admin/blocks/${edit.block.id}`, { name: edit.name, data: edit.data, baseUpdatedAt: edit.block.updatedAt, ...(Object.keys(changed).length ? { translations: changed } : {}) });
    await loadLibrary(true);
    closeBlock();
    toast.success(edit.block.usage ? `Gespeichert – sofort aktuell auf ${edit.block.usage === 1 ? 'einer Seite' : `${edit.block.usage} Seiten`}` : 'Gespeichert');
  } catch (err) {
    edit.errors = fieldErrors(err);
    toast.error(errorMessage(err));
  } finally {
    edit.saving = false;
  }
}

async function removeBlock(b: GlobalBlock) {
  const ok = await confirmDialog({
    title: 'Globalen Block löschen?',
    message: b.usage
      ? `„${b.name}“ steht auf ${b.usage === 1 ? 'einer Seite' : `${b.usage} Seiten`}. Dort bleibt der Inhalt stehen – als gewöhnliches Element, das nicht mehr zentral gepflegt wird.`
      : `„${b.name}“ wird entfernt.`,
    confirmLabel: 'Löschen',
    danger: true,
  });
  if (!ok) return;
  try {
    await http.del(`/api/admin/blocks/${b.id}`);
    await loadLibrary(true);
    toast.success('Block gelöscht');
  } catch (err) {
    toast.error(errorMessage(err));
  }
}

// Neuer Block: erst der Inhaltstyp, dann der Name
const picking = ref(false);
const naming = ref<ContentType | null>(null);
async function createBlock(name: string) {
  if (!naming.value) return;
  busy.value = true;
  try {
    const block = await http.post<GlobalBlock>('/api/admin/blocks', { name, type: naming.value.key });
    naming.value = null;
    await loadLibrary(true);
    openBlock(library.blocks.find((b) => b.id === block.id) ?? block);
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <ViewFrame>
    <SectionTabs :tabs="SECTIONS.kit" />
    <PageHeader
      eyebrow="Bausteine"
      :title="tab === 'blocks' ? 'Globale Blöcke' : 'Vorlagen'"
      :description="
        tab === 'blocks'
          ? 'Ein globaler Block wird an einer Stelle gepflegt und erscheint auf jeder Seite, die ihn zeigt – etwa ein Kontakt-Band.'
          : 'Gespeicherte Elemente oder ganze Seiten zum Wiederverwenden. Eingefügt werden eigenständige Kopien.'
      "
    >
      <button v-if="tab === 'blocks' && mayPublish" class="btn btn-primary" @click="picking = true"><PhPlus :size="15" weight="bold" /> Globaler Block</button>
    </PageHeader>

    <div class="card overflow-hidden">
      <div v-if="loading" class="h-40 animate-pulse bg-sunk" />

      <template v-else-if="tab === 'templates'">
        <EmptyState
          v-if="library.templates.length === 0"
          :icon="PhBookmarkSimple"
          title="Noch keine Vorlagen"
          text="Im Menü (···) eines Elements oder einer Seite findest du „Als Vorlage speichern“. Eingefügt wird eine Vorlage dort, wo du auch neue Elemente hinzufügst."
        />
        <table v-else class="table table-stack">
          <thead>
            <tr>
              <th>Name</th>
              <th>Inhalt</th>
              <th>Angelegt</th>
              <th />
            </tr>
          </thead>
          <tbody>
            <tr v-for="t in library.templates" :key="t.id">
              <td class="font-medium">{{ t.name }}</td>
              <td class="min-w-[180px] text-[13.5px] text-ink-2">
                <span class="badge mr-1.5">{{ t.kind === 'page' ? 'Ganze Seite' : t.types.length === 1 ? 'Element' : `${t.types.length} Elemente` }}</span>{{ typeNames(t.types) }}
              </td>
              <td class="text-[13.5px] text-ink-3"><span class="cell-label">Angelegt</span>{{ relativeTime(t.createdAt) }}<template v-if="t.createdBy"> · {{ t.createdBy }}</template></td>
              <td class="text-right whitespace-nowrap">
                <template v-if="mayEdit">
                  <button class="icon-btn" title="Umbenennen" @click="renaming = t"><PhPencilSimple :size="16" /></button>
                  <button class="icon-btn icon-btn-danger" title="Löschen" @click="removeTemplate(t)"><PhTrash :size="16" /></button>
                </template>
              </td>
            </tr>
          </tbody>
        </table>
      </template>

      <template v-else>
        <EmptyState
          v-if="library.blocks.length === 0"
          :icon="PhLinkSimple"
          title="Noch keine globalen Blöcke"
          text="Ein globaler Block ist ein Inhalt für viele Seiten – etwa ein Kontakt-Band. Lege hier einen an oder mache im Menü (···) eines Elements daraus einen."
        />
        <table v-else class="table table-stack">
          <thead>
            <tr>
              <th>Name</th>
              <th>Inhaltstyp</th>
              <th>Steht auf</th>
              <th>Geändert</th>
              <th />
            </tr>
          </thead>
          <tbody>
            <tr v-for="b in library.blocks" :key="b.id">
              <td class="font-medium">{{ b.name }}</td>
              <td class="text-[13.5px] text-ink-2">{{ typeByKey(b.type)?.name ?? b.type }}</td>
              <td class="min-w-[180px] text-[13.5px] text-ink-2">
                <span class="cell-label">Steht auf</span><span v-if="b.usage === 0" class="whitespace-nowrap text-ink-3">noch keiner Seite</span>
                <template v-else>
                  <template v-for="(p, i) in b.pages.slice(0, 3)" :key="p.id"><template v-if="i">, </template><RouterLink :to="`/pages/${p.id}`">{{ p.title }}</RouterLink></template>
                  <span v-if="b.usage > Math.min(3, b.pages.length)" class="text-ink-3"> und {{ b.usage - Math.min(3, b.pages.length) }} weiteren</span>
                </template>
              </td>
              <td class="text-[13.5px] text-ink-3"><span class="cell-label">Geändert</span>{{ relativeTime(b.updatedAt) }}</td>
              <td class="text-right whitespace-nowrap">
                <template v-if="mayPublish">
                  <button class="icon-btn" title="Bearbeiten" @click="openBlock(b)"><PhPencilSimple :size="16" /></button>
                  <button class="icon-btn icon-btn-danger" title="Löschen" @click="removeBlock(b)"><PhTrash :size="16" /></button>
                </template>
              </td>
            </tr>
          </tbody>
        </table>
      </template>
    </div>

    <NameModal :open="!!renaming" title="Vorlage umbenennen" :initial="renaming?.name" :busy="busy" @close="renaming = null" @submit="rename" />
    <TypePicker :open="picking" title="Neuer globaler Block" @close="picking = false" @pick="((naming = $event), (picking = false))" />
    <NameModal
      :open="!!naming"
      title="Neuer globaler Block"
      :subtitle="naming ? `Inhaltstyp „${naming.name}“` : ''"
      :initial="naming?.name"
      confirm-label="Anlegen"
      :busy="busy"
      @close="naming = null"
      @submit="createBlock"
    />

    <Modal
      :open="edit.open"
      :title="edit.block ? `Globaler Block · ${editType?.name ?? edit.block.type}` : ''"
      :subtitle="edit.block?.usage ? `Änderungen sind sofort auf ${edit.block.usage === 1 ? 'einer Seite' : `${edit.block.usage} Seiten`} sichtbar – auch auf veröffentlichten.` : 'Steht noch auf keiner Seite.'"
      :width="760"
      @close="askClose"
    >
      <form v-if="edit.block" id="block-form" class="flex flex-col gap-5" @submit.prevent="saveBlock">
        <FieldWrap label="Name" hint="Nur im Backend sichtbar" required>
          <input v-model="edit.name" class="input" maxlength="120" required />
        </FieldWrap>
        <div v-if="session.languages.length > 1" class="flex flex-wrap items-center gap-3">
          <LanguageMenu :current="edit.lang" :state="blockLangState" button-class="btn btn-sm" align="left" @select="edit.lang = $event" />
          <template v-if="translating">
            <span class="text-[13.5px] text-ink-3">{{ hasTranslation ? 'Übersetzung' : 'Noch nicht übersetzt – vorausgefüllt mit dem Original' }}</span>
            <button v-if="hasTranslation" type="button" class="text-[13.5px] font-medium text-danger hover:underline" @click="edit.translations[edit.lang] = null">Übersetzung entfernen</button>
          </template>
        </div>
        <p v-if="!editType" class="rounded-[10px] bg-draft-soft px-4 py-3 text-[14px] text-ink-2">Den Inhaltstyp „{{ edit.block.type }}“ gibt es nicht mehr – der Block wird nicht ausgeliefert.</p>
        <FieldForm v-else v-model="form" :fields="editType.fields" :errors="edit.errors" />
      </form>
      <template #footer>
        <button class="btn" @click="closeBlock">Abbrechen</button>
        <button class="btn btn-primary" form="block-form" :disabled="edit.saving">Speichern</button>
      </template>
    </Modal>
  </ViewFrame>
</template>
