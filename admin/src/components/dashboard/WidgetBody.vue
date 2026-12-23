<script setup lang="ts">
import { computed } from 'vue';
import { PhArrowUpRight, PhCheckCircle, PhCopy, PhDatabase, PhFilePdf, PhFileText, PhHouseLine, PhImages, PhLinkSimple, PhMonitorPlay, PhPlus, PhShapes, PhTrash, PhVideoCamera, PhWarning } from '@phosphor-icons/vue';
import ExtensionWidget from './ExtensionWidget.vue';
import NoteWidget from './NoteWidget.vue';
import VisitsWidget from './VisitsWidget.vue';
import { deliveryOrigin } from '../../lib/api';
import { can } from '../../lib/session';
import { formatBytes, formatDate, initials, relativeTime, toast } from '../../lib/ui';
import { fit, amount, type ExtensionView, type PageRow, type Size, type WidgetData } from '../../lib/dashboard';

/** Inhalt eines Widgets – je nach Größe anders viel */
const props = defineProps<{ widget: string; size: Size; data: Record<string, unknown>; wide: boolean }>();

/** Daten eines eingebauten Widgets */
const d = <K extends keyof WidgetData>(key: K) => props.data[key] as WidgetData[K] | undefined;
const extension = computed(() => (props.widget.startsWith('ext:') ? (props.data[props.widget] as ExtensionView | undefined) : undefined));

/** Mittel und groß: Listen laufen in zwei Spalten – erst die linke von oben nach unten, dann die rechte */
const columns = (size: Size, perColumn: number) =>
  size !== 's' && props.wide ? { gridTemplateRows: `repeat(${perColumn}, auto)`, gridAutoFlow: 'column', gridAutoColumns: 'minmax(0, 1fr)' } : undefined;

/** Was einer Seite an SEO-Angaben fehlt – als ganzer Satz, damit er sich übersetzen lässt */
function seoGap(p: { missing: string; lacks?: ('title' | 'description')[] }): string {
  const lacks = p.lacks ?? [...(p.missing.includes('Titel') ? ['title' as const] : []), ...(p.missing.includes('Beschreibung') ? ['description' as const] : [])];
  if (lacks.length === 2) return 'Titel und Beschreibung fehlen';
  return lacks[0] === 'title' ? 'Titel fehlt' : 'Beschreibung fehlt';
}

const figures = computed<{ label: string; value: number; of?: number }[]>(() => {
  const s = d('stats');
  return s
    ? [
        { label: 'Seiten live', value: s.published, of: s.pages },
        { label: 'Entwürfe', value: s.drafts },
        { label: 'Content-Elemente', value: s.elements },
        // ohne Medienrecht kommt keine Zahl mit
        ...(s.media == null ? [] : [{ label: 'Dateien', value: s.media }]),
      ]
    : [];
});

/** Wie im Seitenbaum: Symbol nach Art der Seite, Farbe nach Stand */
const pageIcon = (p: PageRow) => (p.isHome ? PhHouseLine : p.kind === 'link' ? PhLinkSimple : PhFileText);
const pageColor = (p: PageRow) => (p.status !== 'published' ? 'text-ink-3' : p.contentChanged ? 'text-draft' : 'text-published');
const pageState = (p: PageRow) => (p.status !== 'published' ? 'Entwurf' : p.contentChanged ? 'Live – mit Änderungen, die noch nicht veröffentlicht sind' : 'Veröffentlicht');

const shortcuts = computed(() =>
  [
    { label: 'Neue Seite', to: '/pages?new=1', icon: PhPlus, perm: 'pages.create' },
    { label: 'Visuell bearbeiten', to: '/visual', icon: PhMonitorPlay, perm: 'pages.view' },
    { label: 'Dateien hochladen', to: '/media', icon: PhImages, perm: 'media.manage' },
    { label: 'Datensätze', to: '/records', icon: PhDatabase, perm: 'pages.view' },
    { label: 'Neuer Inhaltstyp', to: '/content-types/new', icon: PhShapes, perm: 'contentTypes.manage' },
    { label: 'Papierkorb', to: '/trash', icon: PhTrash, perm: 'pages.view' },
  ].filter((s) => can(s.perm)),
);

const example = computed(() => `${deliveryOrigin}/page/produkte`);
const copy = (text: string) => navigator.clipboard.writeText(text).then(() => toast.success('Kopiert'));
</script>

<template>
  <!-- Kennzahlen: klein die zwei wichtigsten, mittel alle -->
  <dl v-if="widget === 'stats'" class="flex flex-wrap gap-x-12 gap-y-4 px-5 pt-2">
    <div v-for="s in figures.slice(0, fit(size, 2, 4, 4))" :key="s.label">
      <dd class="text-[34px] leading-none font-semibold tracking-[-0.03em] tabular-nums">
        {{ s.value }}<span v-if="s.of !== undefined" class="text-[17px] font-medium tracking-normal text-ink-3"> / {{ s.of }}</span>
      </dd>
      <dt class="mt-2.5 text-[14px] text-ink-3 first-letter:uppercase">{{ s.label }}</dt>
    </div>
  </dl>

  <!-- Schnellzugriff -->
  <div v-else-if="widget === 'shortcuts'" class="flex flex-wrap gap-2 px-5">
    <RouterLink v-for="s in shortcuts.slice(0, fit(size, 3, 6, 6))" :key="s.to" :to="s.to" class="btn btn-sm hover:no-underline"><component :is="s.icon" :size="15" /> {{ s.label }}</RouterLink>
  </div>

  <!-- Seitenlisten: zuletzt bearbeitet / noch nicht veröffentlicht. Groß mit Pfad, sonst einzeilig. -->
  <template v-else-if="widget === 'recent' || widget === 'changes'">
    <ul v-if="d(widget)?.pages.length" class="grid gap-x-3 px-2" :style="columns(size, size === 'l' ? 6 : 3)">
      <li v-for="p in d(widget)!.pages.slice(0, fit(size, 3, 6, 12))" :key="p.id" class="min-w-0">
        <RouterLink
          :to="`/pages/${p.id}`"
          class="flex items-center gap-3 rounded-sm px-3 text-ink no-underline transition-colors hover:bg-sunk hover:no-underline"
          :class="size === 'l' ? 'h-12' : 'h-9'"
        >
          <span class="inline-flex shrink-0" :title="pageState(p)"><component :is="pageIcon(p)" :size="17" :class="pageColor(p)" /></span>
          <span class="min-w-0 flex-1">
            <span class="block truncate text-[15px] font-medium">{{ p.title }}</span>
            <span v-if="size === 'l'" class="block truncate font-mono text-[12.5px] text-ink-3">{{ p.path }}</span>
          </span>
          <span class="shrink-0 text-[13px] text-ink-3" :class="size !== 's' && 'lg:max-xl:hidden'">{{ relativeTime(p.updatedAt) }}</span>
        </RouterLink>
      </li>
    </ul>
    <p v-else class="px-5 text-[14.5px] text-ink-3">{{ widget === 'changes' ? 'Alles ist veröffentlicht – nichts offen.' : 'Noch keine Seiten.' }}</p>
  </template>

  <!-- Geplant -->
  <template v-else-if="widget === 'scheduled'">
    <ul v-if="d('scheduled')?.length" class="grid gap-x-3 px-2" :style="columns(size, size === 'l' ? 6 : 3)">
      <li v-for="p in d('scheduled')!.slice(0, fit(size, 3, 6, 12))" :key="`${p.id}-${p.what}`" class="min-w-0">
        <RouterLink
          :to="`/pages/${p.id}`"
          class="flex items-center gap-3 rounded-sm px-3 text-ink no-underline transition-colors hover:bg-sunk hover:no-underline"
          :class="size === 'l' ? 'h-12' : 'h-9'"
        >
          <span class="min-w-0 flex-1">
            <span class="block truncate text-[15px] font-medium">{{ p.title }}</span>
            <span v-if="size === 'l'" class="block truncate font-mono text-[12.5px] text-ink-3">{{ p.path }}</span>
          </span>
          <span class="shrink-0 text-[13px] text-ink-3">{{ p.what === 'online' ? 'online' : 'offline' }} ab {{ formatDate(p.at) }}</span>
        </RouterLink>
      </li>
    </ul>
    <p v-else class="px-5 text-[14.5px] leading-snug text-ink-3">Nichts geplant. Einen Zeitpunkt legst du in den Eigenschaften einer Seite fest.</p>
  </template>

  <!-- Ohne SEO-Angaben -->
  <template v-else-if="widget === 'seo'">
    <ul v-if="d('seo')?.pages.length" class="grid gap-x-3 px-2" :style="columns(size, size === 'l' ? 6 : 3)">
      <li v-for="p in d('seo')!.pages.slice(0, fit(size, 3, 6, 12))" :key="p.id" class="min-w-0">
        <RouterLink
          :to="`/pages/${p.id}`"
          class="flex items-center gap-3 rounded-sm px-3 text-ink no-underline transition-colors hover:bg-sunk hover:no-underline"
          :class="size === 'l' ? 'h-12' : 'h-9'"
        >
          <span class="min-w-0 flex-1">
            <span class="block truncate text-[15px] font-medium">{{ p.title }}</span>
            <span v-if="size === 'l'" class="block truncate font-mono text-[12.5px] text-ink-3">{{ p.path }}</span>
          </span>
          <span class="shrink-0 text-[13px] text-ink-3">{{ seoGap(p) }}</span>
        </RouterLink>
      </li>
    </ul>
    <p v-else class="flex items-center gap-2 px-5 text-[14.5px] leading-snug text-ink-3"><PhCheckCircle :size="17" class="shrink-0 text-published" /> Alle veröffentlichten Seiten haben SEO-Angaben.</p>
  </template>

  <!-- Aktivität -->
  <template v-else-if="widget === 'activity'">
    <ol v-if="d('activity')?.length" class="grid gap-x-6 gap-y-2.5 px-5" :style="columns(size, size === 'l' ? 5 : 2)">
      <li v-for="a in d('activity')!.slice(0, fit(size, 2, 4, 10))" :key="a.id" class="min-w-0">
        <p class="truncate text-[15px] leading-snug" :title="a.summary">{{ a.summary }}</p>
        <p class="mt-0.5 truncate text-[13px] text-ink-3">{{ a.user ?? 'System' }} · {{ relativeTime(a.createdAt) }}</p>
      </li>
    </ol>
    <p v-else class="px-5 text-[14.5px] text-ink-3">Noch nichts passiert.</p>
  </template>

  <!-- Neueste Dateien -->
  <template v-else-if="widget === 'media'">
    <ul v-if="d('media')?.length" class="grid gap-2 px-5" :class="{ 'grid-cols-4': size === 's', 'grid-cols-8': size === 'm', 'grid-cols-6': size === 'l' }">
      <li v-for="m in d('media')!.slice(0, fit(size, 4, 8, 12))" :key="m.id">
        <RouterLink to="/media" class="grid aspect-square place-items-center overflow-hidden rounded-sm bg-sunk text-ink-3" :title="m.name">
          <img v-if="m.mime.startsWith('image/')" :src="`${m.url}?w=240&h=240`" :alt="m.alt" loading="lazy" class="size-full object-cover" />
          <PhFilePdf v-else-if="m.mime === 'application/pdf'" :size="24" weight="duotone" />
          <PhVideoCamera v-else :size="24" weight="duotone" />
        </RouterLink>
      </li>
    </ul>
    <p v-else class="px-5 text-[14.5px] text-ink-3">Noch keine Dateien hochgeladen.</p>
  </template>

  <!-- Bilder ohne Alt-Text -->
  <div v-else-if="widget === 'alt' && d('alt')" class="px-5 pt-2">
    <p class="text-[34px] leading-none font-semibold tracking-[-0.03em] tabular-nums">
      {{ d('alt')!.missing }}<span class="text-[17px] font-medium tracking-normal text-ink-3"> / {{ d('alt')!.images }}</span>
    </p>
    <p class="mt-2.5 flex items-center gap-1.5 text-[14px] text-ink-3">
      <PhCheckCircle v-if="!d('alt')!.missing" :size="16" class="text-published" />
      {{ d('alt')!.missing ? 'Bilder ohne Beschreibung' : 'Alle Bilder sind beschrieben' }}
    </p>
  </div>

  <!-- Besucher -->
  <VisitsWidget v-else-if="widget === 'visits' && d('visits')" :visits="d('visits')!" :size="size" />

  <!-- Meistbesuchte Seiten -->
  <template v-else-if="widget === 'visitPages' && d('visitPages')">
    <ul v-if="d('visitPages')!.pages.length" class="grid gap-x-3 px-2" :style="columns(size, 3)">
      <li v-for="p in d('visitPages')!.pages.slice(0, fit(size, 3, 6, 6))" :key="`${p.pageId}:${p.path}`" class="min-w-0">
        <component
          :is="p.pageId ? 'RouterLink' : 'div'"
          :to="p.pageId ? `/pages/${p.pageId}` : undefined"
          class="flex h-9 items-center gap-3 rounded-sm px-3 text-ink no-underline transition-colors hover:no-underline"
          :class="p.pageId && 'hover:bg-sunk'"
        >
          <span class="min-w-0 flex-1 truncate text-[15px] font-medium" :title="p.path">{{ p.title ?? p.path }}</span>
          <span class="shrink-0 text-[13px] text-ink-3 tabular-nums">{{ amount.format(p.visitors) }} Besucher</span>
        </component>
      </li>
    </ul>
    <p v-else class="px-5 text-[14.5px] text-ink-3">{{ d('visitPages')!.hasData ? 'In den letzten 30 Tagen wurde nichts aufgerufen.' : 'Noch keine Zahlen – die Website muss ihre Aufrufe erst melden.' }}</p>
  </template>

  <!-- Sammlungen -->
  <template v-else-if="widget === 'records'">
    <ul v-if="d('records')?.length" class="grid gap-x-3 px-2" :style="columns(size, 3)">
      <li v-for="r in d('records')!.slice(0, fit(size, 3, 6, 6))" :key="r.key" class="min-w-0">
        <RouterLink :to="`/records/${r.key}`" class="flex h-9 items-center gap-3 rounded-sm px-3 text-ink no-underline transition-colors hover:bg-sunk hover:no-underline">
          <span class="min-w-0 flex-1 truncate text-[15px] font-medium">{{ r.name }}</span>
          <span class="shrink-0 text-[13px] text-ink-3 tabular-nums">{{ r.count }} {{ r.count === 1 ? 'Eintrag' : 'Einträge' }}</span>
        </RouterLink>
      </li>
    </ul>
    <p v-else class="px-5 text-[14.5px] text-ink-3">Noch keine Sammlungen angelegt.</p>
  </template>

  <!-- Papierkorb -->
  <template v-else-if="widget === 'trash'">
    <ul v-if="d('trash')?.entries.length" class="grid gap-x-6 gap-y-2.5 px-5" :style="columns(size, 2)">
      <li v-for="e in d('trash')!.entries.slice(0, fit(size, 2, 4, 4))" :key="e.id" class="min-w-0">
        <p class="truncate text-[15px] font-medium">{{ e.title }}</p>
        <p class="truncate text-[13px] text-ink-3">{{ e.kind === 'record' ? 'Datensatz' : 'Seite' }} · gelöscht {{ relativeTime(e.deletedAt) }}</p>
      </li>
    </ul>
    <p v-else class="px-5 text-[14.5px] text-ink-3">Der Papierkorb ist leer.</p>
  </template>

  <!-- Sicherung -->
  <div v-else-if="widget === 'backups' && d('backups')" class="px-5">
    <template v-if="d('backups')!.last">
      <p class="flex items-center gap-2 text-[16px] font-medium"><PhCheckCircle :size="18" class="text-published" /> {{ relativeTime(d('backups')!.last!.createdAt) }}</p>
      <p class="mt-1 truncate text-[13px] text-ink-3">
        {{ d('backups')!.last!.kind === 'auto' ? 'automatisch' : 'von Hand' }} · {{ d('backups')!.last!.pages }} Seiten · {{ formatBytes(d('backups')!.last!.bytes) }}
      </p>
    </template>
    <p v-else class="flex items-center gap-2 text-[15px] text-ink-2"><PhWarning :size="18" class="text-draft" /> Noch keine Sicherung</p>
    <p class="mt-2 text-[13px] text-ink-3">{{ d('backups')!.auto ? 'Tägliche Sicherung ist an.' : 'Tägliche Sicherung ist ausgeschaltet.' }}</p>
  </div>

  <!-- Webhooks -->
  <template v-else-if="widget === 'webhooks'">
    <ul v-if="d('webhooks')?.length" class="grid gap-x-6 gap-y-2.5 px-5" :style="columns(size, 2)">
      <li v-for="h in d('webhooks')!.slice(0, fit(size, 2, 4, 4))" :key="h.id" class="flex min-w-0 items-center gap-3">
        <span class="min-w-0 flex-1">
          <span class="block truncate text-[15px] font-medium">{{ h.name }}</span>
          <span class="block truncate text-[13px] text-ink-3">
            {{ !h.active ? 'ausgeschaltet' : h.last ? (h.last.ok ? `zugestellt ${relativeTime(h.last.at)}` : h.last.error || 'fehlgeschlagen') : 'noch nichts gesendet' }}
          </span>
        </span>
        <span v-if="h.last" class="badge shrink-0" :class="h.last.ok ? 'badge-live' : 'badge-draft'">{{ h.last.ok ? 'ok' : 'Fehler' }}</span>
      </li>
    </ul>
    <p v-else class="px-5 text-[14.5px] text-ink-3">Noch keine Webhooks eingerichtet.</p>
  </template>

  <!-- Team -->
  <ul v-else-if="widget === 'team'" class="grid gap-x-6 gap-y-2 px-5" :style="columns(size, 3)">
    <li v-for="u in (d('team') ?? []).slice(0, fit(size, 3, 6, 6))" :key="u.id" class="flex min-w-0 items-center gap-2.5">
      <span class="grid size-7 shrink-0 place-items-center rounded-full bg-sunk text-[11px] font-semibold text-ink-2">{{ initials(u.name) }}</span>
      <span class="min-w-0 flex-1 truncate text-[15px] font-medium">{{ u.name }}</span>
      <span class="shrink-0 text-[13px] text-ink-3">{{ u.seenAt ? relativeTime(u.seenAt) : 'noch nie' }}</span>
    </li>
  </ul>

  <!-- Notiz -->
  <NoteWidget v-else-if="widget === 'note'" :text="d('note')?.text ?? ''" />

  <!-- Inhalte abrufen -->
  <div v-else-if="widget === 'delivery'" class="px-5">
    <p class="mb-3 text-[14.5px] leading-relaxed text-ink-3">Jede veröffentlichte Seite liegt unter ihrem Pfad als JSON bereit.</p>
    <div class="flex items-center gap-1 rounded-sm bg-sunk p-1.5 pl-3.5">
      <span class="font-mono text-[12.5px] font-semibold text-brand">GET</span>
      <code class="min-w-0 flex-1 truncate px-1.5 text-[13.5px]">{{ example }}</code>
      <button class="icon-btn icon-btn-sm" title="Kopieren" @click="copy(example)"><PhCopy :size="15" /></button>
      <a :href="example" target="_blank" rel="noopener" class="icon-btn icon-btn-sm" title="Öffnen"><PhArrowUpRight :size="15" /></a>
    </div>
  </div>

  <!-- Widget einer Extension -->
  <ExtensionWidget v-else-if="extension" :view="extension" />
</template>
