<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { onBeforeRouteLeave } from 'vue-router';
import { PhArrowSquareOut, PhPlus, PhX, PhArrowLineDown, PhCheck, PhArrowUp, PhDownloadSimple, PhUploadSimple, PhStar } from '@phosphor-icons/vue';
import ViewFrame from '../components/ViewFrame.vue';
import SectionTabs from '../components/SectionTabs.vue';
import { SECTIONS } from '../lib/sections';
import PageHeader from '../components/PageHeader.vue';
import FieldWrap from '../components/FieldWrap.vue';
import ToggleSwitch from '../components/ToggleSwitch.vue';
import MediaInput from '../components/fields/MediaInput.vue';
import { deliveryOrigin, errorMessage, fieldErrors, http } from '../lib/api';
import { loadPages, pageStore } from '../lib/stores';
import PageSelect from '../components/PageSelect.vue';
import BackupsPanel from '../components/BackupsPanel.vue';
import { loadSite, session } from '../lib/session';
import { t as translate } from '../lib/i18n';
import { registerUnsaved } from '../lib/unsaved';
import { BRAND_COLORS, applyBrand } from '../lib/theme';
import { clone, confirmDialog, toast } from '../lib/ui';
import { FRONTEND_FRAMEWORKS, type SiteSettings } from '../lib/types';

const form = ref<SiteSettings | null>(null);
const origins = ref('');
const original = ref('');
/** Die gespeicherte Standardsprache – die erste der Liste */
const savedDefault = ref<{ code: string; name: string } | null>(null);
const errors = ref<Record<string, string>>({});
const saving = ref(false);

const snapshot = () => JSON.stringify({ ...form.value, corsOrigins: origins.value });
/** Den geladenen bzw. gespeicherten Stand merken */
function remember() {
  original.value = snapshot();
  savedDefault.value = form.value?.languages[0] ? { ...form.value.languages[0] } : null;
}

onMounted(async () => {
  if (!pageStore.loaded) loadPages().catch(() => null);
  try {
    form.value = await http.get<SiteSettings>('/api/admin/settings');
    origins.value = form.value.corsOrigins.join('\n');
    remember();
  } catch (err) {
    toast.error(errorMessage(err));
  }
});

const dirty = computed(() => !!form.value && snapshot() !== original.value);

// Ungespeichertes zählt auch für die Warnung beim Schließen des Tabs und bei abgelaufener Anmeldung
onBeforeUnmount(registerUnsaved(() => dirty.value));
onBeforeRouteLeave(async () => !dirty.value || confirmDialog({ title: 'Ungespeicherte Änderungen', message: 'Trotzdem verlassen?', confirmLabel: 'Verlassen', danger: true }));

/** Farbe sofort als Vorschau anwenden; ungespeichert beim Verlassen zurücksetzen */
function pickColor(key: string) {
  if (!form.value) return;
  form.value.brandColor = key;
  applyBrand(key);
}
onBeforeUnmount(() => applyBrand(session.brandColor));

// ---------------- Sprachen
function addLanguage() {
  form.value?.languages.push({ code: '', name: '' });
}
function makeDefault(i: number) {
  if (!form.value) return;
  const [l] = form.value.languages.splice(i, 1);
  form.value.languages.unshift(l!);
}

// ---------------- Export / Import
const withFiles = ref(false);
async function exportNow() {
  // Mit Dateien kann der Export zu groß werden – vorher fragen, damit statt einer Fehlerseite eine Meldung erscheint
  if (withFiles.value) {
    try {
      await http.get('/api/admin/export?files=1&check=1');
    } catch (err) {
      toast.error(errorMessage(err));
      return;
    }
  }
  window.location.href = `/api/admin/export?files=${withFiles.value ? 1 : 0}`;
}
const importFile = ref<File | null>(null);
const importMode = ref<'merge' | 'replace'>('merge');
const importParent = ref<number | null>(null);
const importing = ref(false);
/** Was beim letzten Import nicht mitkam – bleibt stehen, bis der nächste beginnt */
const importWarnings = ref<{ text: string; args: string[] }[]>([]);
async function runImport() {
  if (!importFile.value) return;
  if (importMode.value === 'replace') {
    const ok = await confirmDialog({
      title: 'Alle Seiten ersetzen?',
      message: 'Alle bestehenden Seiten, Inhalte und Weiterleitungen werden gelöscht und durch den Import ersetzt. Das lässt sich nicht rückgängig machen – exportiere vorher eine Sicherung.',
      confirmLabel: 'Ersetzen',
      danger: true,
    });
    if (!ok) return;
  }
  importing.value = true;
  importWarnings.value = [];
  try {
    const fd = new FormData();
    fd.append('mode', importMode.value);
    if (importMode.value === 'merge' && importParent.value) fd.append('parentId', String(importParent.value));
    fd.append('file', importFile.value);
    const res = await http.post<{ pages: number; elements: number; media: number; contentTypes: number; translationsMoved?: number; warnings: { text: string; args: string[] }[] }>('/api/admin/import', fd);
    importWarnings.value = res.warnings;
    toast.success(`Importiert: ${res.pages} Seiten, ${res.elements} Elemente, ${res.media} Dateien`);
    if (res.translationsMoved) toast.success(`${res.translationsMoved} Übersetzung(en) hatten eine schon belegte Adresse – sie haben eine neue bekommen und sind jetzt Entwurf.`);
    importFile.value = null;
    await loadPages();
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    importing.value = false;
  }
}
const currentColor = computed(() => BRAND_COLORS.find((c) => c.key === form.value?.brandColor) ?? BRAND_COLORS[0]!);

const PRESETS = ['Live', 'Staging', 'Dev', 'Preview', 'Lokal'];
function addFrontend() {
  if (!form.value) return;
  const used = new Set(form.value.frontends.map((f) => f.name));
  const name = PRESETS.find((p) => !used.has(p)) ?? `Umgebung ${form.value.frontends.length + 1}`;
  form.value.frontends.push({ name, url: '' });
}

function removeFrontend(i: number) {
  form.value?.frontends.splice(i, 1);
}

/** Origins der Frontends in die CORS-Liste übernehmen */
function originsFromFrontends() {
  if (!form.value) return;
  const list = new Set(origins.value.split(/\s+/).filter(Boolean));
  for (const f of form.value.frontends) {
    try {
      list.add(new URL(f.url).origin);
    } catch {
      /* ungültige URL ignorieren */
    }
  }
  origins.value = [...list].join('\n');
}

async function save() {
  if (!form.value) return;
  // Alle vorhandenen Texte gehören zur ersten Sprache der Liste – sie zu tauschen übersetzt nichts
  const before = savedDefault.value;
  const next = form.value.languages[0];
  if (before && next && next.code !== before.code) {
    const ok = await confirmDialog({
      title: 'Standardsprache wechseln?',
      message: `Titel, Adressen und Texte aller Seiten gelten danach als ${next.name}, obwohl sie auf ${before.name} geschrieben sind. Vorhandene Übersetzungen auf ${next.name} werden nicht mehr angezeigt.`,
      confirmLabel: 'Trotzdem wechseln',
      danger: true,
    });
    if (!ok) return;
  }
  saving.value = true;
  errors.value = {};
  try {
    const body = {
      ...clone(form.value),
      frontends: form.value.frontends.filter((f) => f.url.trim()).map((f) => ({ name: f.name.trim(), url: f.url.trim() })),
      corsOrigins: origins.value.split(/\s+/).map((o) => o.trim()).filter(Boolean),
    };
    form.value = await http.put<SiteSettings>('/api/admin/settings', body);
    origins.value = form.value.corsOrigins.join('\n');
    remember();
    await loadSite();
    toast.success('Einstellungen gespeichert');
  } catch (err) {
    errors.value = fieldErrors(err);
    toast.error(errorMessage(err));
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <ViewFrame width="narrow">
    <SectionTabs :tabs="SECTIONS.settings" />
    <PageHeader title="Einstellungen" description="Gilt für die gesamte Installation.">
      <button class="btn btn-primary" :disabled="!dirty || saving" @click="save">Speichern</button>
    </PageHeader>

    <div v-if="!form" class="h-64 animate-pulse rounded-md bg-sunk" />

    <form v-else class="divide-y divide-line border-y border-line" @submit.prevent="save">
      <!-- Website -->
      <section class="grid gap-6 py-10 grid-cols-1 @2xl:grid-cols-[220px_minmax(0,1fr)]">
        <div>
          <h2>Website</h2>
          <p class="mt-1.5 text-[14px] leading-relaxed text-ink-3">Name im Backend und in der JSON-Ausgabe.</p>
        </div>
        <FieldWrap label="Name" required :error="errors.name">
          <input v-model="form.name" class="input" maxlength="120" />
        </FieldWrap>
      </section>

      <!-- Erscheinungsbild -->
      <section class="grid gap-6 py-10 grid-cols-1 @2xl:grid-cols-[220px_minmax(0,1fr)]">
        <div>
          <h2>Primärfarbe</h2>
          <p class="mt-1.5 text-[14px] leading-relaxed text-ink-3">Für Buttons, Auswahl und Akzente – gilt für alle Benutzer. Der Status „live“ bleibt grün.</p>
        </div>
        <div>
          <div class="grid grid-cols-4 gap-x-2 @3xl:grid-cols-8 gap-y-3 sm:max-w-[480px]">
            <button
              v-for="c in BRAND_COLORS"
              :key="c.key"
              type="button"
              class="group flex flex-col items-center gap-1.5"
              :title="c.label"
              :aria-label="c.label"
              :aria-pressed="form.brandColor === c.key"
              @click="pickColor(c.key)"
            >
              <span
                class="grid size-10 place-items-center rounded-[10px] text-white shadow-[inset_0_0_0_1px_rgb(0_0_0/0.08)] transition-transform group-hover:scale-105"
                :class="form.brandColor === c.key && 'ring-2 ring-ink ring-offset-2 ring-offset-paper'"
                :style="{ background: `linear-gradient(135deg, ${c.dark[0]}, ${c.light[0]})` }"
              >
                <PhCheck v-if="form.brandColor === c.key" :size="18" weight="bold" />
              </span>
              <span class="text-[11.5px] text-ink-3 group-hover:text-ink-2" :class="form.brandColor === c.key && 'font-medium text-ink'">{{ c.label }}</span>
            </button>
          </div>
          <div class="mt-6 flex flex-wrap items-center gap-3 rounded-[12px] border border-line bg-surface p-4">
            <span class="text-[13px] text-ink-3">Vorschau</span>
            <button type="button" class="btn btn-primary btn-sm">Speichern</button>
            <span class="badge badge-brand">{{ currentColor.label }}</span>
            <span class="inline-flex h-8 items-center gap-2 rounded-[8px] bg-surface px-3 text-[13.5px] font-medium shadow-raised">
              <span class="size-2 rounded-full bg-brand" /> Ausgewählt
            </span>
            <a class="text-[14px]">Ein Link</a>
          </div>
        </div>
      </section>

      <!-- Logo & Favicon -->
      <section class="grid gap-6 py-10 grid-cols-1 @2xl:grid-cols-[220px_minmax(0,1fr)]">
        <div>
          <h2>Logo & Favicon</h2>
          <p class="mt-1.5 text-[14px] leading-relaxed text-ink-3">
            Eigenes Logo für Navigation und Anmeldeseite, eigenes Symbol für den Browser-Tab. Ohne Auswahl gilt das Elysium-CMS-Zeichen.
          </p>
        </div>
        <div class="flex flex-col gap-6">
          <FieldWrap label="Logo" :error="errors.logo" hint="Am besten PNG oder WebP mit transparentem Hintergrund.">
            <MediaInput v-model="form.logo" :invalid="!!errors.logo" contain />
          </FieldWrap>
          <FieldWrap label="Favicon" :error="errors.favicon" hint="Quadratisches Bild, mindestens 180 × 180 px. Erscheint im Browser-Tab und in der eingeklappten Navigation.">
            <MediaInput v-model="form.favicon" :invalid="!!errors.favicon" contain />
          </FieldWrap>
        </div>
      </section>

      <!-- Frontends -->
      <section class="grid gap-6 py-10 grid-cols-1 @2xl:grid-cols-[220px_minmax(0,1fr)]">
        <div>
          <h2>Frontends</h2>
          <p class="mt-1.5 text-[14px] leading-relaxed text-ink-3">
            Wo die Inhalte ausgespielt werden – z. B. Live, Staging und Dev. Im Seiten-Editor kannst du jede Seite direkt in der jeweiligen
            Umgebung öffnen.
          </p>
        </div>
        <div class="flex flex-col gap-2.5">
          <div v-for="(f, i) in form.frontends" :key="i" class="flex flex-wrap items-start gap-2 max-sm:mb-2">
            <div class="w-full sm:w-[150px] sm:shrink-0">
              <input v-model="f.name" class="input" list="frontend-presets" placeholder="Name" maxlength="40" :aria-invalid="!!errors[`frontends.${i}.name`]" />
            </div>
            <div class="min-w-0 flex-1">
              <input
                v-model="f.url"
                class="input input-mono"
                placeholder="https://www.example.com"
                :aria-invalid="!!errors[`frontends.${i}.url`]"
              />
              <p v-if="errors[`frontends.${i}.url`] || errors[`frontends.${i}.name`]" class="mt-1 text-xs text-danger">
                {{ errors[`frontends.${i}.url`] || errors[`frontends.${i}.name`] }}
              </p>
            </div>
            <a
              v-if="f.url"
              :href="f.url"
              target="_blank"
              rel="noopener"
              class="icon-btn mt-0.5"
              title="Öffnen"
            ><PhArrowSquareOut :size="17" /></a>
            <button type="button" class="icon-btn icon-btn-danger mt-0.5" title="Entfernen" @click="removeFrontend(i)"><PhX :size="17" /></button>
          </div>
          <datalist id="frontend-presets"><option v-for="p in PRESETS" :key="p" :value="p" /></datalist>

          <button
            type="button"
            class="flex h-11 items-center justify-center gap-2 rounded-sm border border-dashed border-line-strong text-[14.5px] font-medium text-ink-2 transition-colors hover:border-brand hover:bg-brand-softer hover:text-brand"
            :disabled="form.frontends.length >= 20"
            @click="addFrontend"
          >
            <PhPlus :size="16" weight="bold" /> Frontend hinzufügen
          </button>

          <FieldWrap class="mt-4" label="Framework" hint="Womit dein Frontend gebaut ist. Dafür erzeugt Elysium CMS das Gerüst eines Inhaltstyps (Bausteine → Inhaltstypen).">
            <select v-model="form.framework" class="select max-w-[280px]">
              <option v-for="f in FRONTEND_FRAMEWORKS" :key="f.key" :value="f.key">{{ f.label }}</option>
            </select>
          </FieldWrap>
        </div>
      </section>

      <!-- Sprachen -->
      <section class="grid gap-6 py-10 grid-cols-1 @2xl:grid-cols-[220px_minmax(0,1fr)]">
        <div>
          <h2>Sprachen</h2>
          <p class="mt-1.5 text-[14px] leading-relaxed text-ink-3">
            Die erste Sprache ist die Standardsprache (URL ohne Präfix). Weitere Sprachen sind unter <code>/page/en/…</code> erreichbar.
          </p>
        </div>
        <div class="flex flex-col gap-2.5">
          <div v-for="(l, i) in form.languages" :key="i" class="flex items-center gap-2">
            <input v-model="l.code" class="input input-mono w-[64px] shrink-0 sm:w-[110px]" placeholder="en" maxlength="5" :aria-invalid="!!errors[`languages.${i}.code`]" />
            <input v-model="l.name" class="input min-w-0 flex-1" placeholder="English" maxlength="40" />
            <span v-if="i === 0" class="badge badge-brand h-8 shrink-0 px-3"><PhStar :size="12" weight="fill" /> Standard</span>
            <button v-else type="button" class="btn btn-sm shrink-0" title="Zur Standardsprache machen" @click="makeDefault(i)"><PhArrowUp :size="13" /> Standard</button>
            <button type="button" class="icon-btn icon-btn-danger" :disabled="form.languages.length === 1" title="Entfernen" @click="form.languages.splice(i, 1)"><PhX :size="17" /></button>
          </div>
          <p v-if="Object.keys(errors).some((k) => k.startsWith('languages'))" class="text-xs text-danger">
            {{ Object.entries(errors).find(([k]) => k.startsWith('languages'))?.[1] }}
          </p>
          <button
            type="button"
            class="flex h-11 items-center justify-center gap-2 rounded-sm border border-dashed border-line-strong text-[14.5px] font-medium text-ink-2 transition-colors hover:border-brand hover:bg-brand-softer hover:text-brand"
            @click="addLanguage"
          >
            <PhPlus :size="16" weight="bold" /> Sprache hinzufügen
          </button>
          <ToggleSwitch
            v-model="form.languageFallback"
            class="mt-3"
            label="Auf Standardsprache zurückfallen"
            description="Fehlt eine Übersetzung, wird der Inhalt der Standardsprache ausgeliefert. Ausgeschaltet sind unübersetzte Seiten in dieser Sprache nicht erreichbar."
          />
        </div>
      </section>

      <!-- SEO -->
      <section class="grid gap-6 py-10 grid-cols-1 @2xl:grid-cols-[220px_minmax(0,1fr)]">
        <div>
          <h2>Sitemap & robots.txt</h2>
          <p class="mt-1.5 text-[14px] leading-relaxed text-ink-3">Werden automatisch erzeugt – dein Frontend reicht sie einfach durch.</p>
        </div>
        <div class="flex flex-col gap-4">
          <div class="flex flex-wrap gap-2">
            <a :href="`${deliveryOrigin}/sitemap.xml`" target="_blank" rel="noopener" class="btn btn-sm hover:no-underline"><PhArrowSquareOut :size="14" /> sitemap.xml</a>
            <a :href="`${deliveryOrigin}/robots.txt`" target="_blank" rel="noopener" class="btn btn-sm hover:no-underline"><PhArrowSquareOut :size="14" /> robots.txt</a>
          </div>
          <FieldWrap label="Inhalt der robots.txt" hint="{sitemap} wird durch die Sitemap-URL der Live-Domain ersetzt.">
            <textarea v-model="form.robotsTxt" class="textarea input-mono min-h-[130px]" maxlength="5000" />
          </FieldWrap>
        </div>
      </section>

      <!-- Auslieferung -->
      <section class="grid gap-6 py-10 grid-cols-1 @2xl:grid-cols-[220px_minmax(0,1fr)]">
        <div>
          <h2>Auslieferung</h2>
          <p class="mt-1.5 text-[14px] leading-relaxed text-ink-3">Wer die Delivery-API lesen darf.</p>
        </div>
        <div class="flex flex-col gap-6">
          <ToggleSwitch
            v-model="form.deliveryPublic"
            label="Öffentlich abrufbar"
            description="Veröffentlichte Seiten sind ohne Token erreichbar. Ausgeschaltet braucht jeder Request einen API-Token."
          />
          <ToggleSwitch
            v-model="form.includeNavigation"
            label="Navigation mitliefern"
            description="Jede Seitenantwort enthält den Navigationsbaum – spart dem Frontend einen zweiten Request."
          />
          <FieldWrap label="Zwischenspeichern in CDNs" hint="So lange dürfen CDNs und Proxys veröffentlichte Seiten ausliefern, ohne nachzufragen – Änderungen kommen dort entsprechend später an. Browser fragen immer nach (per ETag, ohne die Seite neu zu laden). Wirkt nur, wenn auf dem Server ELYSIUM_PUBLIC_URL gesetzt ist.">
            <select v-model.number="form.deliveryCacheSeconds" class="select max-w-[280px]">
              <option :value="0">Aus – immer nachfragen</option>
              <option :value="60">1 Minute</option>
              <option :value="300">5 Minuten</option>
              <option :value="900">15 Minuten</option>
              <option :value="3600">1 Stunde</option>
            </select>
          </FieldWrap>
          <FieldWrap
            label="Erlaubte Origins (CORS)"
            hint="Eine Adresse pro Zeile. Leer = alle Origins dürfen lesen."
            :error="Object.entries(errors).find(([k]) => k.startsWith('corsOrigins'))?.[1]"
          >
            <template v-if="form.frontends.length" #aside>
              <button type="button" class="inline-flex items-center gap-1 text-[13px] font-medium text-brand hover:underline" @click="originsFromFrontends">
                <PhArrowLineDown :size="13" /> Aus Frontends übernehmen
              </button>
            </template>
            <textarea v-model="origins" class="textarea input-mono min-h-[110px]" placeholder="https://www.example.com" />
          </FieldWrap>
        </div>
      </section>
    </form>

    <!-- Export & Import (eigenständig, nicht Teil des Formulars) -->
    <section v-if="form" class="grid gap-6 border-b border-line py-10 grid-cols-1 @2xl:grid-cols-[220px_minmax(0,1fr)]">
      <div>
        <h2>Export & Import</h2>
        <p class="mt-1.5 text-[14px] leading-relaxed text-ink-3">Alle Seiten, Inhalte, Übersetzungen und Inhaltstypen als eine Datei – z. B. für Sicherungen oder Staging → Live.</p>
      </div>
      <div class="flex flex-col gap-6">
        <div class="flex flex-wrap items-center gap-4">
          <button type="button" class="btn" @click="exportNow"><PhDownloadSimple :size="16" /> Exportieren</button>
          <ToggleSwitch v-model="withFiles" label="Dateien mit exportieren" />
        </div>
        <div class="flex flex-col gap-3 rounded-[12px] border border-line bg-surface p-4">
          <input type="file" accept="application/json,.json" class="text-[14px]" @change="importFile = ($event.target as HTMLInputElement).files?.[0] ?? null" />
          <div class="flex flex-wrap items-center gap-3">
            <select v-model="importMode" class="select h-9 min-h-9 w-auto py-1 text-[14px]">
              <option value="merge">Hinzufügen (als Entwürfe)</option>
              <option value="replace">Alles ersetzen</option>
            </select>
            <PageSelect
              v-if="importMode === 'merge'"
              v-model="importParent"
              class="w-[300px] [&>button]:h-9 [&>button]:min-h-9 [&>button]:py-1 [&>button]:text-[14px]"
              title="Wohin importieren?"
              root-label="auf oberster Ebene"
              allow-folders
            />
            <span class="flex-1" />
            <button type="button" class="btn" :class="importMode === 'replace' ? 'btn-danger' : 'btn-primary'" :disabled="!importFile || importing" @click="runImport">
              <PhUploadSimple :size="16" /> Importieren
            </button>
          </div>
          <div v-if="importWarnings.length" role="alert" class="rounded-sm border border-draft/40 bg-draft-soft px-3 py-2 text-[14px] text-ink">
            <p class="font-medium">Nicht alles kam mit:</p>
            <ul class="mt-1 list-disc pl-5">
              <li v-for="w in importWarnings" :key="w.text">{{ translate(w.text, w.args) }}</li>
            </ul>
          </div>
        </div>
      </div>
    </section>

    <BackupsPanel v-if="form" />
  </ViewFrame>
</template>
