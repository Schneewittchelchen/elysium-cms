<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { PhCaretDown, PhLockSimple, PhPlus, PhShieldCheck, PhTrash, PhTreeStructure } from '@phosphor-icons/vue';
import ViewFrame from '../components/ViewFrame.vue';
import SectionTabs from '../components/SectionTabs.vue';
import { SECTIONS } from '../lib/sections';
import PageHeader from '../components/PageHeader.vue';
import Modal from '../components/Modal.vue';
import FieldWrap from '../components/FieldWrap.vue';
import { errorMessage, fieldErrors, http } from '../lib/api';
import { confirmDialog, toast } from '../lib/ui';
import { loadPages, pageOptions, pageStore } from '../lib/stores';
import type { Permission, Role } from '../lib/types';

const roles = ref<Role[]>([]);
const permissions = ref<Permission[]>([]);
const loading = ref(true);

async function load() {
  try {
    [roles.value, permissions.value] = await Promise.all([http.get<Role[]>('/api/admin/roles'), http.get<Permission[]>('/api/admin/permissions')]);
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    loading.value = false;
  }
}
onMounted(() => {
  load();
  if (!pageStore.loaded) loadPages().catch(() => null);
});

const pageTitle = (id: number) => pageStore.pages.find((p) => p.id === id)?.title ?? `#${id}`;

const groups = computed(() => {
  const map = new Map<string, Permission[]>();
  for (const p of permissions.value) map.set(p.group, [...(map.get(p.group) ?? []), p]);
  return [...map.entries()];
});

const label = (key: string) => permissions.value.find((p) => p.key === key)?.label ?? key;

const editor = reactive({
  open: false,
  role: null as Role | null,
  name: '',
  description: '',
  permissions: new Set<string>(),
  pageMounts: new Set<number>(),
  errors: {} as Record<string, string>,
  busy: false,
});

function openEditor(role?: Role) {
  Object.assign(editor, {
    open: true,
    role: role ?? null,
    name: role?.name ?? '',
    description: role?.description ?? '',
    permissions: new Set(role?.permissions ?? ['pages.view']),
    pageMounts: new Set(role?.pageMounts ?? []),
    errors: {},
  });
}

function toggle(key: string) {
  if (editor.permissions.has(key)) editor.permissions.delete(key);
  else editor.permissions.add(key);
}

function toggleGroup(perms: Permission[]) {
  const all = perms.every((p) => editor.permissions.has(p.key));
  for (const p of perms) {
    if (all) editor.permissions.delete(p.key);
    else editor.permissions.add(p.key);
  }
}

async function save() {
  editor.busy = true;
  editor.errors = {};
  const body = { name: editor.name, description: editor.description, permissions: [...editor.permissions], pageMounts: [...editor.pageMounts] };
  try {
    if (editor.role) await http.patch(`/api/admin/roles/${editor.role.id}`, body);
    else await http.post('/api/admin/roles', body);
    editor.open = false;
    toast.success('Rolle gespeichert');
    await load();
  } catch (err) {
    editor.errors = fieldErrors(err);
    toast.error(errorMessage(err));
  } finally {
    editor.busy = false;
  }
}

async function remove(role: Role) {
  const ok = await confirmDialog({
    title: 'Rolle löschen?',
    message: role.userCount
      ? `„${role.name}“ ist ${role.userCount} Benutzer(n) zugewiesen. Sie verlieren die damit verbundenen Rechte.`
      : `„${role.name}“ wird gelöscht.`,
    confirmLabel: 'Löschen',
    danger: true,
  });
  if (!ok) return;
  try {
    await http.del(`/api/admin/roles/${role.id}`);
    editor.open = false;
    toast.success('Rolle gelöscht');
    await load();
  } catch (err) {
    toast.error(errorMessage(err));
  }
}
</script>

<template>
  <ViewFrame>
    <SectionTabs :tabs="SECTIONS.users" />
    <PageHeader title="Rollen" description="Rollen bündeln Rechte. Ein Benutzer kann mehrere Rollen haben – die Rechte addieren sich.">
      <button class="btn btn-primary" @click="openEditor()"><PhPlus :size="15" weight="bold" /> Rolle anlegen</button>
    </PageHeader>

    <div v-if="loading" class="grid gap-4 md:grid-cols-2"><div v-for="i in 3" :key="i" class="h-40 animate-pulse rounded-md bg-sunk" /></div>

    <ul v-else class="grid gap-4 md:grid-cols-2">
      <li v-for="r in roles" :key="r.id">
        <button class="card flex h-full w-full flex-col p-5 text-left transition hover:border-line-strong hover:shadow-float" @click="openEditor(r)">
          <div class="flex items-center gap-3">
            <span class="grid size-9 place-items-center rounded-sm" :class="r.isSystem ? 'bg-brand-soft text-brand' : 'bg-sunk text-ink-2'">
              <PhShieldCheck :size="18" :weight="r.isSystem ? 'fill' : 'regular'" />
            </span>
            <div class="min-w-0 flex-1">
              <p class="flex items-center gap-1.5 font-semibold">{{ r.name }} <PhLockSimple v-if="r.isSystem" :size="13" class="text-ink-3" /></p>
              <p class="text-[13.5px] text-ink-3">{{ r.userCount }} {{ r.userCount === 1 ? 'Benutzer' : 'Benutzer' }}</p>
            </div>
          </div>
          <p class="mt-3 text-[14px] text-ink-2">{{ r.description || 'Keine Beschreibung' }}</p>
          <div class="mt-4 flex flex-wrap gap-1">
            <span v-if="r.permissions.includes('*')" class="badge badge-brand">Alle Rechte</span>
            <template v-else>
              <span v-for="p in r.permissions.slice(0, 5)" :key="p" class="badge">{{ label(p) }}</span>
              <span v-if="r.permissions.length > 5" class="badge">+{{ r.permissions.length - 5 }}</span>
            </template>
          </div>
          <p v-if="r.pageMounts.length" class="mt-3 flex items-center gap-1.5 text-[13px] text-ink-2">
            <PhTreeStructure :size="14" class="text-ink-3" /> Nur: {{ r.pageMounts.map(pageTitle).join(', ') }}
          </p>
        </button>
      </li>
    </ul>

    <Modal :open="editor.open" :title="editor.role ? editor.role.name : 'Neue Rolle'" :width="620" @close="editor.open = false">
      <form id="role-form" class="flex flex-col gap-5" @submit.prevent="save">
        <div class="grid gap-4 sm:grid-cols-[1fr_1.4fr]">
          <FieldWrap label="Name" required :error="editor.errors.name">
            <input v-model="editor.name" class="input" />
          </FieldWrap>
          <FieldWrap label="Beschreibung">
            <input v-model="editor.description" class="input" />
          </FieldWrap>
        </div>

        <div v-if="editor.role?.isSystem" class="rounded-sm bg-brand-softer px-3.5 py-3 text-[14px] text-ink-2">
          Die Administrator-Rolle hat immer alle Rechte – auch solche, die Extensions später hinzufügen.
        </div>

        <div v-else class="flex flex-col gap-4">
          <div v-if="[...editor.permissions].some((p) => p.startsWith('pages.'))">
            <div class="mb-1.5 flex items-center">
              <p class="text-[13.5px] font-semibold text-ink-2">Seitenbereich</p>
              <span class="flex-1" />
              <button v-if="editor.pageMounts.size" type="button" class="text-[13px] font-medium text-brand hover:underline" @click="editor.pageMounts.clear()">
                Ganzer Seitenbaum
              </button>
            </div>
            <p class="mb-2 text-[13px] text-ink-3">
              {{ editor.pageMounts.size ? 'Benutzer mit dieser Rolle sehen und bearbeiten nur diese Teilbäume.' : 'Kein Bereich gewählt = ganzer Seitenbaum. Wähle Seiten, um die Rolle auf deren Teilbäume zu beschränken.' }}
            </p>
            <div class="max-h-[220px] overflow-y-auto rounded-sm border border-line px-2 py-1">
              <label v-for="o in pageOptions" :key="o.id" class="flex cursor-pointer items-center gap-2.5 rounded-[6px] py-1.5 pr-2 text-[14px] hover:bg-sunk" :style="{ paddingLeft: `${8 + o.depth * 18}px` }">
                <input
                  type="checkbox"
                  class="size-[15px] accent-brand"
                  :checked="editor.pageMounts.has(o.id)"
                  @change="editor.pageMounts.has(o.id) ? editor.pageMounts.delete(o.id) : editor.pageMounts.add(o.id)"
                />
                {{ o.label }}
                <span class="truncate font-mono text-[11.5px] text-ink-3">{{ o.page.path }}</span>
              </label>
            </div>
          </div>

          <div v-for="[group, perms] in groups" :key="group">
            <div class="mb-1.5 flex items-center">
              <p class="text-[13.5px] font-semibold text-ink-2">{{ group }}</p>
              <span class="flex-1" />
              <button type="button" class="text-[13px] font-medium text-brand hover:underline" @click="toggleGroup(perms)">
                {{ perms.every((p) => editor.permissions.has(p.key)) ? 'Keine' : 'Alle' }}
              </button>
            </div>
            <div class="grid gap-x-4 rounded-sm border border-line px-3 py-1 sm:grid-cols-2">
              <label v-for="p in perms" :key="p.key" class="flex cursor-pointer items-center gap-2.5 py-1.5 text-[14.5px]">
                <input type="checkbox" class="size-[15px] accent-brand" :checked="editor.permissions.has(p.key)" @change="toggle(p.key)" />
                {{ p.label }}
              </label>
            </div>
          </div>
        </div>
      </form>
      <template #footer>
        <button v-if="editor.role && !editor.role.isSystem" class="btn btn-danger mr-auto" @click="remove(editor.role)">
          <PhTrash :size="15" /> Löschen
        </button>
        <button class="btn" @click="editor.open = false">Abbrechen</button>
        <button class="btn btn-primary" form="role-form" :disabled="editor.busy">Speichern</button>
      </template>
    </Modal>
  </ViewFrame>
</template>
