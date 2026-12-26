<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from 'vue';
import { PhArrowsClockwise, PhGlobeHemisphereWest, PhHouseLine, PhInfo } from '@phosphor-icons/vue';
import FieldWrap from '../FieldWrap.vue';
import ToggleSwitch from '../ToggleSwitch.vue';
import { errorMessage, fieldErrors, http } from '../../lib/api';
import { loadPages, pageStore } from '../../lib/stores';
import { can, session } from '../../lib/session';
import { useSavedForm } from '../../lib/savedForm';
import { formatDate, slugify, toast } from '../../lib/ui';
import type { Page, PageKind } from '../../lib/types';

const props = defineProps<{ page: Page }>();
const emit = defineEmits<{ saved: [page: Page] }>();

const form = reactive({
  title: '',
  slug: '',
  kind: 'page' as PageKind,
  hiddenInNav: false,
  isHome: false,
  navTitle: '',
  linkUrl: '',
  linkNewTab: false,
  publishAt: '',
  unpublishAt: '',
  /** Nur in diesen Umgebungen ausliefern (leer = überall) */
  environments: [] as string[],
});

/** ISO ⇄ datetime-local */
function toLocal(iso: string | null | undefined) {
  if (!iso) return '';
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
const toIso = (v: string) => (v ? new Date(v).toISOString() : null);

const { reset, saving: whileSaving } = useSavedForm(
  form,
  () => ({
    title: props.page.title,
    slug: props.page.slug,
    kind: props.page.kind,
    hiddenInNav: props.page.hiddenInNav,
    isHome: props.page.isHome,
    navTitle: props.page.meta.navTitle ?? '',
    linkUrl: props.page.meta.linkUrl ?? '',
    linkNewTab: props.page.meta.linkNewTab ?? false,
    publishAt: toLocal(props.page.publishAt),
    unpublishAt: toLocal(props.page.unpublishAt),
    environments: [...(props.page.environments ?? [])],
  }),
  () => dirty.value,
);

const errors = ref<Record<string, string>>({});
const saving = ref(false);

const parentPath = computed(() => {
  if (form.isHome) return '';
  const parent = pageStore.pages.find((p) => p.id === props.page.parentId);
  return parent ? (parent.path === '/' ? '/' : `${parent.path}/`) : '/';
});

// Umgebungen: wie bei Elementen – „Überall“ oder eine Auswahl der hinterlegten Frontends
const environmentsChanged = computed(() => [...form.environments].sort().join('|') !== [...(props.page.environments ?? [])].sort().join('|'));
function toggleEnvironment(name: string) {
  form.environments = form.environments.includes(name) ? form.environments.filter((e) => e !== name) : [...form.environments, name];
}

// Ist das Pfad-Präfix im Slug-Feld abgeschnitten? Nur dann wird die volle Adresse zusätzlich ausgeschrieben.
const prefixEl = ref<HTMLElement | null>(null);
const prefixCut = ref(false);
const measurePrefix = () => {
  const el = prefixEl.value;
  prefixCut.value = !!el && el.scrollWidth > el.clientWidth + 1;
};
let prefixObserver: ResizeObserver | undefined;
watch(prefixEl, (el) => {
  prefixObserver?.disconnect();
  if (!el) return void (prefixCut.value = false);
  prefixObserver = new ResizeObserver(measurePrefix);
  prefixObserver.observe(el);
  measurePrefix();
});
watch(parentPath, () => void nextTick(measurePrefix));
onBeforeUnmount(() => prefixObserver?.disconnect());

const dirty = computed(
  () =>
    form.title !== props.page.title ||
    form.slug !== props.page.slug ||
    form.kind !== props.page.kind ||
    form.hiddenInNav !== props.page.hiddenInNav ||
    form.isHome !== props.page.isHome ||
    form.navTitle !== (props.page.meta.navTitle ?? '') ||
    form.linkUrl !== (props.page.meta.linkUrl ?? '') ||
    form.linkNewTab !== (props.page.meta.linkNewTab ?? false) ||
    form.publishAt !== toLocal(props.page.publishAt) ||
    form.unpublishAt !== toLocal(props.page.unpublishAt) ||
    environmentsChanged.value,
);

const scheduleChanged = computed(() => form.publishAt !== toLocal(props.page.publishAt) || form.unpublishAt !== toLocal(props.page.unpublishAt));

/** „/“ als Slug = Startseite (Root) */
function onSlugInput(el: HTMLInputElement) {
  const v = el.value.trim();
  if (v === '/' && form.kind === 'page') {
    form.isHome = true;
    el.value = form.slug;
    return;
  }
  form.slug = v.replace(/^\/+/, '');
}

async function save() {
  saving.value = true;
  errors.value = {};
  try {
    await whileSaving(async () => {
      const page = await http.patch<Page>(`/api/admin/pages/${props.page.id}`, {
        // Nur, was hier geändert wurde – sonst nähme man zurück, was inzwischen jemand anderes gespeichert hat
        ...(form.title !== props.page.title ? { title: form.title } : {}),
        ...(form.slug !== props.page.slug ? { slug: form.slug } : {}),
        ...(form.kind !== props.page.kind ? { kind: form.kind } : {}),
        ...(form.hiddenInNav !== props.page.hiddenInNav ? { hiddenInNav: form.hiddenInNav } : {}),
        ...(form.isHome !== props.page.isHome ? { isHome: form.isHome } : {}),
        ...(scheduleChanged.value ? { publishAt: toIso(form.publishAt), unpublishAt: toIso(form.unpublishAt) } : {}),
        ...(environmentsChanged.value ? { environments: form.environments } : {}),
        meta: {
          ...(form.navTitle !== (props.page.meta.navTitle ?? '') ? { navTitle: form.navTitle } : {}),
          ...(form.linkUrl !== (props.page.meta.linkUrl ?? '') ? { linkUrl: form.linkUrl } : {}),
          ...(form.linkNewTab !== (props.page.meta.linkNewTab ?? false) ? { linkNewTab: form.linkNewTab } : {}),
        },
      });
      emit('saved', page);
    });
    await loadPages();
    toast.success('Eigenschaften gespeichert');
  } catch (err) {
    errors.value = fieldErrors(err);
    toast.error(errorMessage(err));
  } finally {
    saving.value = false;
  }
}
defineExpose({ save, dirty });
</script>

<template>
  <form class="flex flex-col gap-6" @submit.prevent="save">
    <section class="card flex flex-col gap-5 p-6">
      <FieldWrap label="Titel" for="p-title" required :error="errors.title">
        <input id="p-title" v-model="form.title" class="input min-h-11 text-[16px]" maxlength="200" />
      </FieldWrap>

      <FieldWrap
        label="URL-Segment (Slug)"
        for="p-slug"
        :error="errors.slug"
        :hint="form.isHome ? 'Startseite – abrufbar unter /page. Unterseiten hängen direkt darunter.' : 'Kleinbuchstaben, Ziffern und Bindestriche. „/“ eingeben macht die Seite zur Startseite.'"
      >
        <template #aside>
          <button
            v-if="form.isHome"
            type="button"
            class="inline-flex items-center gap-1 text-[13px] font-medium text-brand hover:underline"
            @click="form.isHome = false"
          >
            Keine Startseite mehr
          </button>
          <button v-else type="button" class="inline-flex items-center gap-1 text-[13px] font-medium text-brand hover:underline" @click="form.slug = slugify(form.title)">
            <PhArrowsClockwise :size="12" /> aus Titel
          </button>
        </template>
        <div v-if="form.isHome" class="flex h-10 items-center gap-2 rounded-sm border border-brand/40 bg-brand-softer px-3.5 font-mono text-[14px] text-brand">
          <PhHouseLine :size="16" weight="fill" /> /
        </div>
        <template v-else>
          <div class="flex">
            <!-- Präfix nimmt seine volle Breite (schrumpft nicht); erst ab 60 % wird vorne gekürzt („…/eltern/“) -->
            <span class="addon max-w-[60%] shrink-0" :title="parentPath || '/'">
              <span ref="prefixEl" class="min-w-0 truncate [direction:rtl]"><bdi>{{ parentPath || '/' }}</bdi></span>
            </span>
            <input
              id="p-slug"
              :value="form.slug"
              class="input input-mono min-w-[9rem] rounded-l-none"
              :aria-invalid="!!errors.slug"
              @input="onSlugInput(($event.target as HTMLInputElement))"
            />
          </div>
          <!-- Nur wenn das Präfix oben gekürzt ist: vollständige Adresse ausgeschrieben (sonst stünde sie doppelt da) -->
          <p v-if="prefixCut" class="font-mono text-[12.5px] leading-snug break-all text-ink-2">
            <span class="font-sans text-ink-3">Adresse:</span> {{ parentPath || '/' }}<span class="font-medium text-ink">{{ form.slug }}</span>
          </p>
        </template>
      </FieldWrap>

      <div class="grid gap-5 grid-cols-1 sm:grid-cols-2">
        <FieldWrap label="Typ" for="p-kind">
          <select id="p-kind" v-model="form.kind" class="select" :disabled="form.isHome">
            <option value="page">Seite</option>
            <option value="folder">Ordner (nicht abrufbar)</option>
            <option value="link">Link / Weiterleitung</option>
          </select>
        </FieldWrap>
        <FieldWrap label="Navigationstitel" for="p-nav" hint="Optional kürzerer Titel für Menüs.">
          <input id="p-nav" v-model="form.navTitle" class="input" :placeholder="form.title" maxlength="200" />
        </FieldWrap>
      </div>

      <div v-if="form.kind === 'link'" class="grid gap-3 rounded-md border border-line bg-surface-2 p-4">
        <FieldWrap label="Ziel-URL" for="p-link" :error="errors['meta.linkUrl']">
          <input id="p-link" v-model="form.linkUrl" class="input input-mono" placeholder="https://… oder /pfad" />
        </FieldWrap>
        <ToggleSwitch v-model="form.linkNewTab" label="In neuem Tab öffnen" />
      </div>
    </section>

    <section v-if="form.kind !== 'folder'" class="card flex flex-col gap-4 p-6">
      <div>
        <h3>Zeitplan</h3>
        <p class="mt-1 text-[13.5px] text-ink-3">Die Seite ist nur in diesem Zeitraum live – zusätzlich zum Status „veröffentlicht“. Leer = unbegrenzt.</p>
      </div>
      <div class="grid gap-4 grid-cols-1 sm:grid-cols-2">
        <FieldWrap label="Online ab" :error="errors.publishAt">
          <input v-model="form.publishAt" type="datetime-local" class="input" :disabled="!can('pages.publish')" />
        </FieldWrap>
        <FieldWrap label="Offline ab" :error="errors.unpublishAt">
          <input v-model="form.unpublishAt" type="datetime-local" class="input" :disabled="!can('pages.publish')" />
        </FieldWrap>
      </div>
    </section>

    <section class="card flex flex-col gap-4 p-6">
      <div>
        <h3 class="flex items-center gap-1.5"><PhGlobeHemisphereWest :size="16" class="text-ink-3" /> Umgebungen</h3>
        <p class="mt-1 text-[13.5px] text-ink-3">
          Nur in bestimmten Frontends ausliefern – z. B. erst auf Staging testen. Gilt auch für alle Unterseiten.
        </p>
      </div>
      <template v-if="session.frontends.length">
        <div class="flex flex-wrap gap-2">
          <button
            type="button"
            class="inline-flex h-9 items-center gap-2 rounded-[8px] border px-3.5 text-[14px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-60"
            :class="form.environments.length === 0 ? 'border-brand bg-brand-soft text-brand' : 'border-line-strong text-ink-2 hover:border-ink-3'"
            :aria-pressed="form.environments.length === 0"
            :disabled="!can('pages.publish')"
            @click="form.environments = []"
          >
            Überall
          </button>
          <button
            v-for="f in session.frontends"
            :key="f.name"
            type="button"
            class="inline-flex h-9 items-center gap-2 rounded-[8px] border px-3.5 text-[14px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-60"
            :class="form.environments.includes(f.name) ? 'border-brand bg-brand-soft text-brand' : 'border-line-strong text-ink-2 hover:border-ink-3'"
            :aria-pressed="form.environments.includes(f.name)"
            :disabled="!can('pages.publish')"
            @click="toggleEnvironment(f.name)"
          >
            <span class="size-2 rounded-full" :class="form.environments.includes(f.name) ? 'bg-brand' : 'bg-line-strong'" />
            {{ f.name }}
          </button>
        </div>
        <p v-if="form.environments.length" class="text-[13px] leading-relaxed text-ink-3">
          Beschränkte Seiten bekommt nur ein Frontend, das sich ausweist:
          <code class="rounded-xs bg-sunk px-1">?env={{ form.environments[0] }}</code> oder Header
          <code class="rounded-xs bg-sunk px-1">X-Elysium-Env: {{ form.environments[0] }}</code>.
        </p>
        <p v-if="errors.environments || errors._" class="text-xs text-danger">{{ errors.environments || errors._ }}</p>
      </template>
      <p v-else class="text-[14px] text-ink-3">
        Noch keine Frontends hinterlegt.
        <RouterLink v-if="can('settings.manage')" to="/settings">Unter Einstellungen → Frontends anlegen</RouterLink>
      </p>
    </section>

    <section class="card flex flex-col gap-4 p-6">
      <ToggleSwitch
        v-model="form.hiddenInNav"
        label="In Navigation verstecken"
        description="Die Seite bleibt abrufbar, taucht aber nicht in „navigation“ auf – z. B. für Impressum."
      />
      <ToggleSwitch
        v-if="form.kind === 'page'"
        v-model="form.isHome"
        :disabled="!can('pages.publish')"
        description="Wird unter „/“ ausgeliefert. Unterseiten hängen direkt darunter (wie eine Site-Root in TYPO3)."
      >
        <span class="inline-flex items-center gap-1.5"><PhHouseLine :size="15" /> Startseite</span>
      </ToggleSwitch>
    </section>

    <div class="flex flex-wrap items-center justify-end gap-2">
      <p class="flex min-w-[min(100%,240px)] flex-1 items-center gap-1.5 text-[13.5px] text-ink-3">
        <PhInfo :size="14" class="shrink-0" /> Angelegt {{ formatDate(page.createdAt) }} · Geändert {{ formatDate(page.updatedAt) }}
      </p>
      <button type="button" class="btn btn-ghost" :disabled="!dirty || saving" @click="reset">Verwerfen</button>
      <button class="btn btn-primary" :disabled="!dirty || saving || !can('pages.edit')">Speichern</button>
    </div>
  </form>
</template>
