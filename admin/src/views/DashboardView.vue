<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import {
  PhArrowRight,
  PhArrowUpRight,
  PhCheck,
  PhCheckCircle,
  PhCopy,
  PhDatabase,
  PhDotsSixVertical,
  PhFilePdf,
  PhFileText,
  PhHandWaving,
  PhHouseLine,
  PhImages,
  PhLinkSimple,
  PhMonitorPlay,
  PhPlus,
  PhShapes,
  PhSlidersHorizontal,
  PhSquaresFour,
  PhTrash,
  PhVideoCamera,
  PhWarning,
  PhX,
} from '@phosphor-icons/vue';
import ViewFrame from '../components/ViewFrame.vue';
import EmptyState from '../components/EmptyState.vue';
import { deliveryOrigin, errorMessage, http } from '../lib/api';
import { can, session } from '../lib/session';
import { formatBytes, formatDate, initials, relativeTime, storage, toast } from '../lib/ui';
import { useUpdateBadge } from '../lib/update';
import { markTourSeen, startTour, tourSeen, tourState, toursOffered } from '../lib/tours';
import type { AuditEntry } from '../lib/types';

/**
 * Übersicht aus Widgets – aufgebaut wie die Widgets auf dem Handy: ein Raster mit sechs Spalten und festen Reihen,
 * drei Formate (klein 2×1, mittel 4×1, groß 4×2), und jedes Format zeigt anders viel. Unter „Anpassen“ zieht man
 * ein Widget an seinen Platz, ändert an der Ecke unten rechts seine Größe oder entfernt es. Lücken nach oben
 * schließen sich von selbst. Die Zusammenstellung gilt je Benutzer; Extensions können eigene Widgets beisteuern.
 */
type Size = 's' | 'm' | 'l';
interface Item {
  key: string;
  size: Size;
  x: number;
  y: number;
}
interface WidgetInfo {
  key: string;
  title: string;
  description: string;
  /** Größe, mit der das Widget hinzugefügt wird */
  size: Size;
  /** Größen, die das Widget darstellen kann */
  sizes: Size[];
  /** Name der Extension, die das Widget mitbringt */
  source: string | null;
}
interface PageRow {
  id: number;
  title: string;
  status: string;
  kind: string;
  isHome: boolean;
  contentChanged: boolean;
  updatedAt: string;
  editor: string | null;
  path: string;
}
type Block =
  | { type: 'stats'; items: { label: string; value: string | number; hint?: string }[] }
  | { type: 'text'; text: string; tone?: 'info' | 'success' | 'warning' }
  | { type: 'table'; title?: string; columns: { key: string; label: string }[]; rows: ({ id: string | number } & Record<string, unknown>)[]; empty?: string };
/** Was die einzelnen Widgets vom Server bekommen */
interface WidgetData {
  stats: { pages: number; published: number; drafts: number; elements: number; media: number };
  recent: { total: number; pages: PageRow[] };
  changes: { total: number; pages: PageRow[] };
  scheduled: { id: number; title: string; path: string; at: string; what: 'online' | 'offline' }[];
  seo: { total: number; pages: { id: number; title: string; path: string; missing: string; lacks?: ('title' | 'description')[] }[] };
  activity: AuditEntry[];
  media: { id: number; url: string; name: string; mime: string; alt: string }[];
  alt: { missing: number; images: number };
  visits: { hasData: boolean; totals: { views: number; visitors: number }; previous: { views: number; visitors: number }; series: { date: string; views: number; visitors: number }[] };
  visitPages: { hasData: boolean; pages: { path: string; pageId: number | null; title: string | null; views: number; visitors: number }[] };
  records: { key: string; name: string; count: number }[];
  trash: { total: number; entries: { id: number; title: string; kind: string; deletedAt: string }[] };
  backups: { auto: boolean; count: number; last: { createdAt: string; kind: string; bytes: number; pages: number } | null };
  webhooks: { id: number; name: string; active: boolean; last: { ok: boolean; at: string; error: string } | null }[];
  team: { id: number; name: string; seenAt: string | null }[];
  note: { text: string };
}
interface ExtensionView {
  blocks: Block[];
  link?: { label: string; to: string };
}
interface Dashboard {
  layout: { key: string; size: Size; x: number | null; y: number | null }[];
  custom: boolean;
  available: WidgetInfo[];
  data: Record<string, unknown>;
}

// ---------------------------------------------------------------- Raster

const COLS = 6;
const ROW = 176;
const GAP = 20;
/** Spalten × Reihen je Format */
const DIMS: Record<Size, { w: number; h: number }> = { s: { w: 2, h: 1 }, m: { w: 4, h: 1 }, l: { w: 4, h: 2 } };
const SIZE_NAME: Record<Size, string> = { s: 'klein', m: 'mittel', l: 'groß' };

const overlap = (a: Item, b: Item) => {
  const A = DIMS[a.size];
  const B = DIMS[b.size];
  return a.key !== b.key && a.x < b.x + B.w && b.x < a.x + A.w && a.y < b.y + B.h && b.y < a.y + A.h;
};
/**
 * Bringt die Anordnung in Form: Kein Widget ragt über den Rand, keins liegt auf einem anderen, und jedes rutscht in
 * seinen Spalten so weit nach oben wie möglich (keine Lücken). `first` behält an seiner Stelle Vorrang – das ist
 * das Widget, das gerade gezogen oder in der Größe geändert wird; die anderen weichen ihm aus.
 */
function settle(items: Item[], first?: string): Item[] {
  const rank = (i: Item) => i.y - (i.key === first ? 0.5 : 0);
  const placed: Item[] = [];
  for (const item of [...items].sort((a, b) => rank(a) - rank(b) || a.x - b.x)) {
    const next = { ...item, x: Math.min(Math.max(item.x, 0), COLS - DIMS[item.size].w), y: 0 };
    while (placed.some((p) => overlap(next, p))) next.y++;
    placed.push(next);
  }
  return placed;
}
/** Der erste freie Platz für ein Widget dieser Größe (von oben links gesucht) */
function firstFit(items: Item[], key: string, size: Size): Item {
  for (let y = 0; ; y++) {
    for (let x = 0; x <= COLS - DIMS[size].w; x++) {
      const candidate = { key, size, x, y };
      if (!items.some((p) => overlap(candidate, p))) return candidate;
    }
  }
}

const dash = ref<Dashboard | null>(null);
const items = ref<Item[]>([]);
const editing = ref(false);
const busy = ref(false);

async function load() {
  try {
    const res = await http.get<Dashboard>('/api/admin/dashboard');
    dash.value = res;
    // Widgets ohne gespeicherten Platz (ältere Auswahl) bekommen den nächsten freien
    const placed: Item[] = [];
    for (const w of res.layout) placed.push(w.x === null || w.y === null ? firstFit(placed, w.key, w.size) : { key: w.key, size: w.size, x: w.x, y: w.y });
    items.value = settle(placed);
    note.value = d('note')?.text ?? '';
  } catch (err) {
    toast.error(errorMessage(err));
  }
}
onMounted(load);

const info = (key: string) => dash.value?.available.find((w) => w.key === key);
const addable = computed(() => (dash.value?.available ?? []).filter((w) => !items.value.some((item) => item.key === w.key)));
/** Daten eines eingebauten Widgets */
const d = <K extends keyof WidgetData>(key: K) => dash.value?.data[key] as WidgetData[K] | undefined;
const extension = (key: string) => (key.startsWith('ext:') ? (dash.value?.data[key] as ExtensionView | undefined) : undefined);

// Unterhalb der Desktop-Breite stehen die Widgets einfach untereinander
const wide = ref(true);
const media = window.matchMedia('(min-width: 1024px)');
const onMedia = () => (wide.value = media.matches);
onMounted(() => {
  onMedia();
  media.addEventListener('change', onMedia);
});
onBeforeUnmount(() => media.removeEventListener('change', onMedia));

// ---------------------------------------------------------------- Anpassen: speichern, hinzufügen, entfernen

/** Anordnung speichern (null = zurück zur Standard-Zusammenstellung). Neu geladen wird nur, wenn Daten fehlen. */
async function save(next: Item[] | null, reload = false) {
  if (next) items.value = next;
  busy.value = true;
  try {
    await http.put('/api/admin/dashboard/layout', { widgets: next });
    if (reload || !next) await load();
    else if (dash.value) dash.value.custom = true;
  } catch (err) {
    toast.error(errorMessage(err));
    await load();
  } finally {
    busy.value = false;
  }
}
function remove(key: string) {
  const gone = items.value.find((item) => item.key === key);
  const next = settle(items.value.filter((item) => item.key !== key));
  if (gone) ripple(next, gone);
  return save(next);
}
/** Neue Widgets kommen an den ersten freien Platz – die vorhandene Anordnung bleibt, wie sie ist */
const add = (w: WidgetInfo) => save([...items.value, firstFit(items.value, w.key, w.size)], true);

// ---------------------------------------------------------------- Anpassen: ziehen und Größe ändern

const grid = ref<HTMLElement | null>(null);
/** Anordnung, wie sie während des Ziehens aussähe – die anderen Widgets weichen schon aus */
const preview = ref<Item[] | null>(null);
/**
 * Breit stehen die Widgets immer in derselben Reihenfolge im Dokument (nach Schlüssel) – ihr Platz kommt allein
 * aus den Maßen. Würde sich die Reihenfolge beim Umordnen ändern, hängte der Browser die Elemente um und bräche
 * dabei ihre laufende Bewegung ab: Sie sprängen, statt zu gleiten. Schmal zählt die Lesereihenfolge.
 */
const shown = computed(() => {
  const list = [...(preview.value ?? items.value)];
  return wide.value ? list.sort((a, b) => a.key.localeCompare(b.key)) : list.sort((a, b) => a.y - b.y || a.x - b.x);
});
const drag = ref<{ key: string; mode: 'move' | 'resize'; offX: number; offY: number; left: number; top: number } | null>(null);

/**
 * Welle: Die Bewegung beginnt am angefassten Widget und läuft mit kleinen Versätzen zu den anderen – je weiter
 * weg, desto später. So wirkt das Umordnen wie eine Bewegung statt wie viele gleichzeitige Sprünge. Wächst ein
 * Widget, starten die Nachbarn einen Hauch früher (sie machen Platz), sonst geht das angefasste voran.
 */
const wave = ref<Record<string, number>>({});
const WAVE_STEP = 45;
function ripple(layout: Item[], origin: Item, growing = false) {
  const center = (i: Item) => ({ x: i.x + DIMS[i.size].w / 2, y: (i.y + DIMS[i.size].h / 2) * 2 });
  const from = center(origin);
  const others = layout
    .filter((i) => i.key !== origin.key)
    .map((i) => ({ key: i.key, far: Math.abs(center(i).x - from.x) + Math.abs(center(i).y - from.y) }))
    .sort((p, q) => p.far - q.far);
  const delays: Record<string, number> = { [origin.key]: growing ? WAVE_STEP * 2 : 0 };
  others.forEach((o, rank) => (delays[o.key] = Math.min((rank + (growing ? 0 : 1)) * WAVE_STEP, 270)));
  wave.value = delays;
}
const area = (size: Size) => DIMS[size].w * DIMS[size].h;

const cellWidth = () => (grid.value!.getBoundingClientRect().width - GAP * (COLS - 1)) / COLS;

function start(e: PointerEvent, key: string, mode: 'move' | 'resize') {
  if (!editing.value || !wide.value || e.button !== 0) return;
  // Knöpfe im Kopf (Entfernen) bleiben Knöpfe
  if (mode === 'move' && (e.target as HTMLElement).closest('button, a')) return;
  const card = (e.currentTarget as HTMLElement).closest('.widget') as HTMLElement;
  const rect = card.getBoundingClientRect();
  drag.value = { key, mode, offX: e.clientX - rect.left, offY: e.clientY - rect.top, left: rect.left, top: rect.top };
  e.preventDefault();
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp, { once: true });
}

function onPointerMove(e: PointerEvent) {
  const state = drag.value;
  const current = items.value.find((item) => item.key === state?.key);
  if (!state || !current || !grid.value) return;
  const colW = cellWidth() + GAP;
  const rowH = ROW + GAP;
  let next: Item;
  if (state.mode === 'move') {
    const box = grid.value.getBoundingClientRect();
    next = { ...current, x: Math.round((e.clientX - state.offX - box.left) / colW), y: Math.max(0, Math.round((e.clientY - state.offY - box.top) / rowH)) };
  } else {
    // Größe: das Format, das der gezogenen Ecke am nächsten kommt (nur Formate, die das Widget kennt)
    const wantW = (e.clientX - state.left + GAP) / colW;
    const wantH = (e.clientY - state.top + GAP) / rowH;
    const distance = (s: Size) => Math.abs(DIMS[s].w - wantW) + Math.abs(DIMS[s].h - wantH) * 2;
    const sizes = info(current.key)?.sizes ?? [current.size];
    next = { ...current, size: sizes.reduce((best, s) => (distance(s) < distance(best) ? s : best), sizes[0]!) };
  }
  const before = preview.value ?? items.value;
  const after = settle(
    items.value.map((item) => (item.key === next.key ? next : item)),
    next.key,
  );
  if (JSON.stringify(after) === JSON.stringify(before)) return;
  const was = before.find((item) => item.key === next.key)?.size ?? current.size;
  ripple(after, after.find((item) => item.key === next.key)!, area(next.size) > area(was));
  preview.value = after;
}

function onPointerUp() {
  window.removeEventListener('pointermove', onPointerMove);
  const next = preview.value;
  drag.value = null;
  preview.value = null;
  if (next && JSON.stringify(next) !== JSON.stringify(items.value)) void save(next);
}
onBeforeUnmount(() => window.removeEventListener('pointermove', onPointerMove));

/**
 * Platz und Größe eines Widgets als Maße (statt Rasterzellen) – nur so lassen sich beide weich überblenden: Ein
 * Widget gleitet an seinen Platz und wächst oder schrumpft dabei, statt umzuspringen.
 */
const COL = `(100% - ${GAP * (COLS - 1)}px) / ${COLS}`;
const place = (item: Item) => {
  if (!wide.value) return undefined;
  const { w, h } = DIMS[item.size];
  return {
    left: `calc(${COL} * ${item.x} + ${GAP * item.x}px)`,
    top: `${item.y * (ROW + GAP)}px`,
    width: `calc(${COL} * ${w} + ${GAP * (w - 1)}px)`,
    height: `${h * ROW + (h - 1) * GAP}px`,
  };
};
/** Höhe der ganzen Fläche: bis zur Unterkante des untersten Widgets */
const gridHeight = computed(() => {
  if (!wide.value) return undefined;
  const rows = Math.max(0, ...shown.value.map((item) => item.y + DIMS[item.size].h));
  return { height: `${Math.max(rows * (ROW + GAP) - GAP, 0)}px` };
});

// ---------------------------------------------------------------- Inhalte: je nach Größe anders viel

/** Wie viele Einträge eine Liste je Format zeigt */
const fit = (size: Size, s: number, m: number, l: number) => ({ s, m, l })[size];
// Besucher: Vergleich zu den 30 Tagen davor – in Worten
const amount = new Intl.NumberFormat('de-DE');
const visitTrend = computed(() => {
  const v = d('visits');
  if (!v || v.previous.visitors === 0) return '';
  const percent = Math.round(((v.totals.visitors - v.previous.visitors) / v.previous.visitors) * 100);
  return percent === 0 ? 'so viele wie in den 30 Tagen davor' : `${Math.abs(percent)} % ${percent > 0 ? 'mehr' : 'weniger'} als in den 30 Tagen davor`;
});
const visitTop = computed(() => Math.max(1, ...(d('visits')?.series ?? []).map((p) => p.visitors)));
const visitDay = (date: string) => new Intl.DateTimeFormat('de-DE', { day: 'numeric', month: 'short' }).format(new Date(`${date}T12:00:00`));
/** Mittel und groß: Listen laufen in zwei Spalten – erst die linke von oben nach unten, dann die rechte */
const columns = (size: Size, perColumn: number) =>
  size !== 's' && wide.value ? { gridTemplateRows: `repeat(${perColumn}, auto)`, gridAutoFlow: 'column', gridAutoColumns: 'minmax(0, 1fr)' } : undefined;

// ---------------------------------------------------------------- Hinweis: neue Version

/** Neue Version von Elysium CMS – wegklicken gilt für genau diese Version */
const update = useUpdateBadge();
const dismissedStore = storage('update-dismissed', '');
const dismissed = ref(dismissedStore.get());
const showUpdate = computed(() => update.available.value && !!update.version.value && dismissed.value !== update.version.value);
function dismissUpdate() {
  dismissed.value = update.version.value ?? '';
  dismissedStore.set(dismissed.value);
}
// ---------------------------------------------------------------- Hinweis: Proxy ohne Vertrauen

/**
 * Der Server sitzt hinter einem Proxy, dem er nicht vertraut (ELYSIUM_TRUST_PROXY fehlt) – dann zählen alle Besucher
 * als einer. Nur für die, die Einstellungen verwalten; wegklicken gilt bis zum nächsten Start des Servers (`since`).
 */
const proxyHint = ref<{ peer: string; since: string } | null>(null);
const proxyDismissedStore = storage('proxy-hint-dismissed', '');
const proxyDismissed = ref(proxyDismissedStore.get());
const showProxyHint = computed(() => !!proxyHint.value && proxyDismissed.value !== proxyHint.value.since);
function dismissProxyHint() {
  proxyDismissed.value = proxyHint.value?.since ?? '';
  proxyDismissedStore.set(proxyDismissed.value);
}
onMounted(async () => {
  if (!can('settings.manage')) return;
  const res = await http.get<{ proxy: { peer: string; since: string } | null }>('/api/admin/notices').catch(() => null);
  proxyHint.value = res?.proxy ?? null;
});

/** Begrüßung mit dem Angebot einer Führung – nur solange sie weder gesehen noch abgelehnt ist */
const showTour = computed(() => !editing.value && toursOffered() && !tourSeen('overview') && !tourState.active);

const today = new Intl.DateTimeFormat('de-DE', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date());
const greeting = computed(() => {
  const h = new Date().getHours();
  const name = session.user?.name.split(' ')[0] ?? '';
  return `${h < 11 ? 'Guten Morgen' : h < 18 ? 'Hallo' : 'Guten Abend'}, ${name}.`;
});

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

/** Wohin der Link oben rechts im Widget führt */
const more = (key: string): { label: string; to: string } | null => {
  if (key === 'recent' || key === 'changes' || key === 'scheduled' || key === 'seo') return { label: 'Seitenbaum', to: '/pages' };
  if (key === 'activity') return { label: 'Alle', to: '/activity' };
  if (key === 'media' || key === 'alt') return { label: 'Medien', to: '/media' };
  if (key === 'records') return { label: 'Datensätze', to: '/records' };
  if (key === 'visits' || key === 'visitPages') return { label: 'Statistiken', to: '/visits' };
  if (key === 'trash') return { label: 'Papierkorb', to: '/trash' };
  if (key === 'backups') return { label: 'Einstellungen', to: '/settings' };
  if (key === 'webhooks' || (key === 'delivery' && can('tokens.manage'))) return { label: 'API-Zugriff', to: '/api' };
  if (key === 'team') return { label: 'Benutzer', to: '/users' };
  return extension(key)?.link ?? null;
};

// Notiz: wird beim Verlassen des Felds gespeichert
const note = ref('');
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

const example = computed(() => `${deliveryOrigin}/page/produkte`);
const copy = (text: string) => navigator.clipboard.writeText(text).then(() => toast.success('Kopiert'));
const cell = (v: unknown) => (v == null ? '' : String(v));
</script>

<template>
  <ViewFrame>
    <header class="mb-8 flex flex-wrap items-end gap-4">
      <div class="min-w-[min(100%,300px)] flex-1">
        <p class="text-[14.5px] text-ink-3 first-letter:uppercase">{{ today }}</p>
        <h1 class="mt-1">{{ greeting }}</h1>
      </div>
      <button v-if="dash && !editing" class="btn" @click="editing = true"><PhSlidersHorizontal :size="16" /> Übersicht anpassen</button>
      <button v-else-if="dash" class="btn btn-primary" @click="editing = false"><PhCheck :size="16" weight="bold" /> Fertig</button>
    </header>

    <!-- Neu hier: persönliche Begrüßung mit dem Angebot, alles kurz zu zeigen – bis es angenommen oder abgelehnt ist -->
    <section v-if="showTour" class="card mb-5 flex flex-wrap items-center gap-x-5 gap-y-4 p-5 sm:p-6" aria-labelledby="welcome-title">
      <span class="grid size-12 shrink-0 place-items-center rounded-md bg-brand-soft text-brand"><PhHandWaving :size="24" weight="duotone" /></span>
      <div class="min-w-[260px] flex-1">
        <h2 id="welcome-title" class="text-[18px] font-semibold tracking-[-0.01em]">Schön, dass du da bist.</h2>
        <p class="mt-1 max-w-[640px] text-[15px] leading-relaxed text-ink-2">Sollen wir dir kurz zeigen, wo du Seiten bearbeitest, Bilder hochlädst und Hilfe findest? Das dauert etwa eine Minute.</p>
      </div>
      <div class="flex items-center gap-2">
        <button class="btn btn-primary" @click="startTour('overview')">Ja, zeig es mir</button>
        <button class="btn btn-ghost" @click="markTourSeen('overview')">Nein danke</button>
      </div>
    </section>

    <!-- Neue Version: schmale Leiste über den Widgets, wegklickbar je Version -->
    <div v-if="showUpdate" class="mb-5 flex items-center gap-3 rounded-sm border border-line bg-surface py-1.5 pr-1.5 pl-4 text-[14.5px] shadow-card">
      <span class="size-2 shrink-0 rounded-full bg-brand" />
      <p class="min-w-0 flex-1 sm:truncate">
        <span class="font-medium">{{ `Version ${update.version.value} ist da.` }}</span>
        <RouterLink to="/settings/update#neu" class="ml-2">Was ist neu?</RouterLink>
        <span class="mx-1.5 text-ink-3">·</span>
        <RouterLink to="/settings/update">Jetzt aktualisieren</RouterLink>
      </p>
      <button class="icon-btn icon-btn-sm" title="Ausblenden" aria-label="Hinweis ausblenden" @click="dismissUpdate"><PhX :size="15" /></button>
    </div>

    <!-- Proxy ohne Vertrauen: gleiche schmale Leiste, mit Warnzeichen -->
    <div v-if="showProxyHint" class="mb-5 flex items-center gap-3 rounded-sm border border-line bg-surface py-1.5 pr-1.5 pl-4 text-[14.5px] shadow-card" role="alert">
      <PhWarning :size="17" class="shrink-0 text-draft" />
      <p class="min-w-0 flex-1">
        <span class="font-medium">Die Anmelde-Bremse gilt gerade für alle Besucher gemeinsam.</span>
        Der Server läuft hinter einem Proxy, dem er nicht vertraut – wer ihn betreut, setzt ELYSIUM_TRUST_PROXY.
        <RouterLink to="/docs/betrieb" class="ml-1">Mehr dazu</RouterLink>
      </p>
      <button class="icon-btn icon-btn-sm" title="Ausblenden" aria-label="Hinweis ausblenden" @click="dismissProxyHint"><PhX :size="15" /></button>
    </div>

    <Transition name="panel">
    <p v-if="dash && editing" class="mb-5 rounded-sm bg-sunk px-4 py-3 text-[14.5px] text-ink-2">
      <template v-if="wide">Zieh ein Widget an seinen Platz – die anderen rücken nach. An der Ecke unten rechts änderst du seine Größe, mit × entfernst du es. Weitere Widgets findest du unten.</template>
      <template v-else>Auf schmalen Bildschirmen stehen die Widgets untereinander. Anordnen und Größe ändern geht an einem breiteren Fenster – hinzufügen und entfernen auch hier.</template>
    </p>
    </Transition>

    <!-- Lädt -->
    <div v-if="!dash" class="grid gap-5 grid-cols-1 lg:grid-cols-3">
      <div class="h-44 animate-pulse rounded-md bg-sunk lg:col-span-2" />
      <div class="h-44 animate-pulse rounded-md bg-sunk" />
      <div class="h-44 animate-pulse rounded-md bg-sunk lg:col-span-3" />
    </div>

    <EmptyState v-else-if="!items.length && !editing" :icon="PhSquaresFour" title="Deine Übersicht ist leer" text="Stell dir zusammen, was du hier sehen möchtest.">
      <button class="btn btn-primary" @click="editing = true"><PhSlidersHorizontal :size="15" /> Übersicht anpassen</button>
    </EmptyState>

    <!-- TransitionGroup: Widgets gleiten an ihren neuen Platz, neue blenden ein, entfernte aus -->
    <div v-else ref="grid">
      <TransitionGroup tag="div" name="widget" class="dash-grid" :class="[wide && 'is-wide', editing && 'select-none', drag?.mode === 'move' && 'is-moving']" :style="gridHeight">
      <section
        v-for="item in shown"
        :key="item.key"
        class="widget card relative flex min-w-0 flex-col overflow-hidden"
        :class="[drag?.key === item.key && 'is-held z-10', editing && 'is-editing']"
        :style="[place(item), { '--delay': `${wave[item.key] ?? 0}ms` }]"
      >
        <header
          class="flex h-12 shrink-0 items-center gap-2 px-5"
          :class="editing && wide && 'cursor-grab touch-none pl-3 active:cursor-grabbing'"
          @pointerdown="start($event, item.key, 'move')"
        >
          <PhDotsSixVertical v-if="editing && wide" :size="17" class="shrink-0 text-ink-3" />
          <h2 class="min-w-0 flex-1 truncate text-[16.5px] font-semibold tracking-[-0.01em]">{{ info(item.key)?.title }}</h2>
          <button v-if="editing" class="icon-btn icon-btn-sm icon-btn-danger" title="Von der Übersicht entfernen" @click="remove(item.key)"><PhX :size="15" /></button>
          <RouterLink v-else-if="more(item.key)" :to="more(item.key)!.to" class="inline-flex shrink-0 items-center gap-1 text-[14px] font-medium">
            {{ more(item.key)!.label }} <PhArrowRight :size="13" />
          </RouterLink>
        </header>

        <div class="min-h-0 flex-1 overflow-hidden" :class="[editing && 'pointer-events-none', !wide && 'pb-4']">
          <!-- Kennzahlen: klein die zwei wichtigsten, mittel alle -->
          <dl v-if="item.key === 'stats'" class="flex flex-wrap gap-x-12 gap-y-4 px-5 pt-2">
            <div v-for="s in figures.slice(0, fit(item.size, 2, 4, 4))" :key="s.label">
              <dd class="text-[34px] leading-none font-semibold tracking-[-0.03em] tabular-nums">
                {{ s.value }}<span v-if="s.of !== undefined" class="text-[17px] font-medium tracking-normal text-ink-3"> / {{ s.of }}</span>
              </dd>
              <dt class="mt-2.5 text-[14px] text-ink-3 first-letter:uppercase">{{ s.label }}</dt>
            </div>
          </dl>

          <!-- Schnellzugriff -->
          <div v-else-if="item.key === 'shortcuts'" class="flex flex-wrap gap-2 px-5">
            <RouterLink v-for="s in shortcuts.slice(0, fit(item.size, 3, 6, 6))" :key="s.to" :to="s.to" class="btn btn-sm hover:no-underline"><component :is="s.icon" :size="15" /> {{ s.label }}</RouterLink>
          </div>

          <!-- Seitenlisten: zuletzt bearbeitet / noch nicht veröffentlicht. Groß mit Pfad, sonst einzeilig. -->
          <template v-else-if="item.key === 'recent' || item.key === 'changes'">
            <ul v-if="d(item.key)?.pages.length" class="grid gap-x-3 px-2" :style="columns(item.size, item.size === 'l' ? 6 : 3)">
              <li v-for="p in d(item.key)!.pages.slice(0, fit(item.size, 3, 6, 12))" :key="p.id" class="min-w-0">
                <RouterLink
                  :to="`/pages/${p.id}`"
                  class="flex items-center gap-3 rounded-sm px-3 text-ink no-underline transition-colors hover:bg-sunk hover:no-underline"
                  :class="item.size === 'l' ? 'h-12' : 'h-9'"
                >
                  <span class="inline-flex shrink-0" :title="pageState(p)"><component :is="pageIcon(p)" :size="17" :class="pageColor(p)" /></span>
                  <span class="min-w-0 flex-1">
                    <span class="block truncate text-[15px] font-medium">{{ p.title }}</span>
                    <span v-if="item.size === 'l'" class="block truncate font-mono text-[12.5px] text-ink-3">{{ p.path }}</span>
                  </span>
                  <span class="shrink-0 text-[13px] text-ink-3" :class="item.size !== 's' && 'lg:max-xl:hidden'">{{ relativeTime(p.updatedAt) }}</span>
                </RouterLink>
              </li>
            </ul>
            <p v-else class="px-5 text-[14.5px] text-ink-3">{{ item.key === 'changes' ? 'Alles ist veröffentlicht – nichts offen.' : 'Noch keine Seiten.' }}</p>
          </template>

          <!-- Geplant -->
          <template v-else-if="item.key === 'scheduled'">
            <ul v-if="d('scheduled')?.length" class="grid gap-x-3 px-2" :style="columns(item.size, item.size === 'l' ? 6 : 3)">
              <li v-for="p in d('scheduled')!.slice(0, fit(item.size, 3, 6, 12))" :key="`${p.id}-${p.what}`" class="min-w-0">
                <RouterLink
                  :to="`/pages/${p.id}`"
                  class="flex items-center gap-3 rounded-sm px-3 text-ink no-underline transition-colors hover:bg-sunk hover:no-underline"
                  :class="item.size === 'l' ? 'h-12' : 'h-9'"
                >
                  <span class="min-w-0 flex-1">
                    <span class="block truncate text-[15px] font-medium">{{ p.title }}</span>
                    <span v-if="item.size === 'l'" class="block truncate font-mono text-[12.5px] text-ink-3">{{ p.path }}</span>
                  </span>
                  <span class="shrink-0 text-[13px] text-ink-3">{{ p.what === 'online' ? 'online' : 'offline' }} ab {{ formatDate(p.at) }}</span>
                </RouterLink>
              </li>
            </ul>
            <p v-else class="px-5 text-[14.5px] leading-snug text-ink-3">Nichts geplant. Einen Zeitpunkt legst du in den Eigenschaften einer Seite fest.</p>
          </template>

          <!-- Ohne SEO-Angaben -->
          <template v-else-if="item.key === 'seo'">
            <ul v-if="d('seo')?.pages.length" class="grid gap-x-3 px-2" :style="columns(item.size, item.size === 'l' ? 6 : 3)">
              <li v-for="p in d('seo')!.pages.slice(0, fit(item.size, 3, 6, 12))" :key="p.id" class="min-w-0">
                <RouterLink
                  :to="`/pages/${p.id}`"
                  class="flex items-center gap-3 rounded-sm px-3 text-ink no-underline transition-colors hover:bg-sunk hover:no-underline"
                  :class="item.size === 'l' ? 'h-12' : 'h-9'"
                >
                  <span class="min-w-0 flex-1">
                    <span class="block truncate text-[15px] font-medium">{{ p.title }}</span>
                    <span v-if="item.size === 'l'" class="block truncate font-mono text-[12.5px] text-ink-3">{{ p.path }}</span>
                  </span>
                  <span class="shrink-0 text-[13px] text-ink-3">{{ seoGap(p) }}</span>
                </RouterLink>
              </li>
            </ul>
            <p v-else class="flex items-center gap-2 px-5 text-[14.5px] leading-snug text-ink-3"><PhCheckCircle :size="17" class="shrink-0 text-published" /> Alle veröffentlichten Seiten haben SEO-Angaben.</p>
          </template>

          <!-- Aktivität -->
          <template v-else-if="item.key === 'activity'">
            <ol v-if="d('activity')?.length" class="grid gap-x-6 gap-y-2.5 px-5" :style="columns(item.size, item.size === 'l' ? 5 : 2)">
              <li v-for="a in d('activity')!.slice(0, fit(item.size, 2, 4, 10))" :key="a.id" class="min-w-0">
                <p class="truncate text-[15px] leading-snug" :title="a.summary">{{ a.summary }}</p>
                <p class="mt-0.5 truncate text-[13px] text-ink-3">{{ a.user ?? 'System' }} · {{ relativeTime(a.createdAt) }}</p>
              </li>
            </ol>
            <p v-else class="px-5 text-[14.5px] text-ink-3">Noch nichts passiert.</p>
          </template>

          <!-- Neueste Dateien -->
          <template v-else-if="item.key === 'media'">
            <ul v-if="d('media')?.length" class="grid gap-2 px-5" :class="{ 'grid-cols-4': item.size === 's', 'grid-cols-8': item.size === 'm', 'grid-cols-6': item.size === 'l' }">
              <li v-for="m in d('media')!.slice(0, fit(item.size, 4, 8, 12))" :key="m.id">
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
          <div v-else-if="item.key === 'alt' && d('alt')" class="px-5 pt-2">
            <p class="text-[34px] leading-none font-semibold tracking-[-0.03em] tabular-nums">
              {{ d('alt')!.missing }}<span class="text-[17px] font-medium tracking-normal text-ink-3"> / {{ d('alt')!.images }}</span>
            </p>
            <p class="mt-2.5 flex items-center gap-1.5 text-[14px] text-ink-3">
              <PhCheckCircle v-if="!d('alt')!.missing" :size="16" class="text-published" />
              {{ d('alt')!.missing ? 'Bilder ohne Beschreibung' : 'Alle Bilder sind beschrieben' }}
            </p>
          </div>

          <!-- Besucher: klein die Zahl, mittel mit Verlauf daneben, groß mit Aufrufen und Verlauf darunter -->
          <template v-else-if="item.key === 'visits' && d('visits')">
            <p v-if="!d('visits')!.hasData" class="px-5 text-[14.5px] text-ink-3">Noch keine Zahlen – die Website muss ihre Aufrufe erst melden. Wie das geht, steht unter „Statistiken“.</p>
            <div v-else class="flex h-full gap-6 px-5 pt-2" :class="item.size === 'l' && 'flex-col gap-5'">
              <div class="flex shrink-0 gap-x-12">
                <div>
                  <p class="text-[34px] leading-none font-semibold tracking-[-0.03em] tabular-nums">{{ amount.format(d('visits')!.totals.visitors) }}</p>
                  <p class="mt-2.5 text-[14px] text-ink-3">Besucher in 30 Tagen</p>
                  <p v-if="visitTrend && item.size !== 'l'" class="mt-0.5 max-w-[190px] text-[13px] text-ink-3">{{ visitTrend }}</p>
                </div>
                <div v-if="item.size === 'l'">
                  <p class="text-[34px] leading-none font-semibold tracking-[-0.03em] tabular-nums">{{ amount.format(d('visits')!.totals.views) }}</p>
                  <p class="mt-2.5 text-[14px] text-ink-3">Aufrufe in 30 Tagen</p>
                </div>
                <p v-if="visitTrend && item.size === 'l'" class="max-w-[200px] self-end text-[13px] text-ink-3">Besucher: {{ visitTrend }}</p>
              </div>
              <div v-if="item.size !== 's'" class="flex min-h-0 min-w-0 flex-1 flex-col" :class="item.size === 'm' && 'pb-5'">
                <div class="flex min-h-0 flex-1 items-end gap-[2px] border-b border-line" role="img" aria-label="Besucher je Tag in den letzten 30 Tagen – die Zahlen stehen unter „Statistiken“">
                  <span
                    v-for="p in d('visits')!.series"
                    :key="p.date"
                    class="min-w-0 flex-1 rounded-t-[3px] bg-brand"
                    :style="{ height: `${(p.visitors / visitTop) * 100}%`, minHeight: p.visitors > 0 ? '2px' : '0' }"
                    :title="`${visitDay(p.date)}: ${amount.format(p.visitors)} Besucher`"
                  />
                </div>
                <div v-if="item.size === 'l'" class="mt-1.5 flex justify-between pb-5 text-[12px] text-ink-3" aria-hidden="true">
                  <span>{{ visitDay(d('visits')!.series[0]!.date) }}</span>
                  <span>heute</span>
                </div>
              </div>
            </div>
          </template>

          <!-- Meistbesuchte Seiten -->
          <template v-else-if="item.key === 'visitPages' && d('visitPages')">
            <ul v-if="d('visitPages')!.pages.length" class="grid gap-x-3 px-2" :style="columns(item.size, 3)">
              <li v-for="p in d('visitPages')!.pages.slice(0, fit(item.size, 3, 6, 6))" :key="`${p.pageId}:${p.path}`" class="min-w-0">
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
          <template v-else-if="item.key === 'records'">
            <ul v-if="d('records')?.length" class="grid gap-x-3 px-2" :style="columns(item.size, 3)">
              <li v-for="r in d('records')!.slice(0, fit(item.size, 3, 6, 6))" :key="r.key" class="min-w-0">
                <RouterLink :to="`/records/${r.key}`" class="flex h-9 items-center gap-3 rounded-sm px-3 text-ink no-underline transition-colors hover:bg-sunk hover:no-underline">
                  <span class="min-w-0 flex-1 truncate text-[15px] font-medium">{{ r.name }}</span>
                  <span class="shrink-0 text-[13px] text-ink-3 tabular-nums">{{ r.count }} {{ r.count === 1 ? 'Eintrag' : 'Einträge' }}</span>
                </RouterLink>
              </li>
            </ul>
            <p v-else class="px-5 text-[14.5px] text-ink-3">Noch keine Sammlungen angelegt.</p>
          </template>

          <!-- Papierkorb -->
          <template v-else-if="item.key === 'trash'">
            <ul v-if="d('trash')?.entries.length" class="grid gap-x-6 gap-y-2.5 px-5" :style="columns(item.size, 2)">
              <li v-for="e in d('trash')!.entries.slice(0, fit(item.size, 2, 4, 4))" :key="e.id" class="min-w-0">
                <p class="truncate text-[15px] font-medium">{{ e.title }}</p>
                <p class="truncate text-[13px] text-ink-3">{{ e.kind === 'record' ? 'Datensatz' : 'Seite' }} · gelöscht {{ relativeTime(e.deletedAt) }}</p>
              </li>
            </ul>
            <p v-else class="px-5 text-[14.5px] text-ink-3">Der Papierkorb ist leer.</p>
          </template>

          <!-- Sicherung -->
          <div v-else-if="item.key === 'backups' && d('backups')" class="px-5">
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
          <template v-else-if="item.key === 'webhooks'">
            <ul v-if="d('webhooks')?.length" class="grid gap-x-6 gap-y-2.5 px-5" :style="columns(item.size, 2)">
              <li v-for="h in d('webhooks')!.slice(0, fit(item.size, 2, 4, 4))" :key="h.id" class="flex min-w-0 items-center gap-3">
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
          <ul v-else-if="item.key === 'team'" class="grid gap-x-6 gap-y-2 px-5" :style="columns(item.size, 3)">
            <li v-for="u in (d('team') ?? []).slice(0, fit(item.size, 3, 6, 6))" :key="u.id" class="flex min-w-0 items-center gap-2.5">
              <span class="grid size-7 shrink-0 place-items-center rounded-full bg-sunk text-[11px] font-semibold text-ink-2">{{ initials(u.name) }}</span>
              <span class="min-w-0 flex-1 truncate text-[15px] font-medium">{{ u.name }}</span>
              <span class="shrink-0 text-[13px] text-ink-3">{{ u.seenAt ? relativeTime(u.seenAt) : 'noch nie' }}</span>
            </li>
          </ul>

          <!-- Notiz -->
          <div v-else-if="item.key === 'note'" class="flex h-full flex-col px-5 pb-4">
            <textarea
              v-model="note"
              class="textarea min-h-[72px] flex-1 resize-none text-[15px]"
              maxlength="5000"
              placeholder="Was du nicht vergessen willst …"
              @input="noteSaved = false"
              @blur="saveNote"
            />
          </div>

          <!-- Inhalte abrufen -->
          <div v-else-if="item.key === 'delivery'" class="px-5">
            <p class="mb-3 text-[14.5px] leading-relaxed text-ink-3">Jede veröffentlichte Seite liegt unter ihrem Pfad als JSON bereit.</p>
            <div class="flex items-center gap-1 rounded-sm bg-sunk p-1.5 pl-3.5">
              <span class="font-mono text-[12.5px] font-semibold text-brand">GET</span>
              <code class="min-w-0 flex-1 truncate px-1.5 text-[13.5px]">{{ example }}</code>
              <button class="icon-btn icon-btn-sm" title="Kopieren" @click="copy(example)"><PhCopy :size="15" /></button>
              <a :href="example" target="_blank" rel="noopener" class="icon-btn icon-btn-sm" title="Öffnen"><PhArrowUpRight :size="15" /></a>
            </div>
          </div>

          <!-- Widget einer Extension: Kennzahlen, Text, Tabelle (läuft bei Bedarf in sich) -->
          <div v-else-if="extension(item.key)" class="flex h-full flex-col gap-3 overflow-y-auto px-5 pb-4">
            <template v-for="(block, i) in extension(item.key)!.blocks" :key="i">
              <dl v-if="block.type === 'stats'" class="flex flex-wrap gap-x-10 gap-y-3">
                <div v-for="s in block.items" :key="s.label" :title="s.hint">
                  <dd class="text-[30px] leading-none font-semibold tracking-[-0.03em] tabular-nums">{{ s.value }}</dd>
                  <dt class="mt-2 text-[14px] text-ink-3">{{ s.label }}</dt>
                </div>
              </dl>
              <p
                v-else-if="block.type === 'text'"
                class="rounded-sm px-3.5 py-2.5 text-[14.5px] leading-relaxed whitespace-pre-line"
                :class="{ 'bg-sunk text-ink-2': !block.tone || block.tone === 'info', 'bg-published/[0.08]': block.tone === 'success', 'bg-draft-soft': block.tone === 'warning' }"
              >
                {{ block.text }}
              </p>
              <div v-else-if="block.type === 'table'">
                <p v-if="block.title" class="mb-1.5 text-[14px] font-medium text-ink-2">{{ block.title }}</p>
                <p v-if="!block.rows.length" class="text-[14.5px] text-ink-3">{{ block.empty || 'Noch nichts vorhanden.' }}</p>
                <table v-else class="w-full table-fixed text-left text-[14.5px]">
                  <tbody>
                    <tr v-for="row in block.rows" :key="row.id" class="border-b border-line last:border-0">
                      <td v-for="(c, ci) in block.columns" :key="c.key" class="truncate py-2 pr-3 last:pr-0" :class="ci > 0 && 'text-ink-3'" :title="cell(row[c.key])">
                        <RouterLink v-if="ci === 0 && typeof row._to === 'string' && row._to.startsWith('/')" :to="row._to" class="font-medium">{{ cell(row[c.key]) }}</RouterLink>
                        <template v-else>{{ cell(row[c.key]) }}</template>
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </template>
          </div>
        </div>

        <!-- Größe ändern: an der Ecke ziehen (nur wenn das Widget mehrere Formate kennt) -->
        <span
          v-if="editing && wide && (info(item.key)?.sizes.length ?? 0) > 1"
          class="resize-handle"
          :title="`Größe ändern (jetzt: ${SIZE_NAME[item.size]}) – an der Ecke ziehen`"
          @pointerdown.stop="start($event, item.key, 'resize')"
        />
      </section>
      </TransitionGroup>
    </div>

    <!-- Anpassen: weitere Widgets -->
    <Transition name="panel">
    <section v-if="dash && editing" class="mt-10">
      <div class="mb-3 flex items-baseline gap-3">
        <h2 class="text-[18px]">Widget hinzufügen</h2>
        <span class="flex-1" />
        <button v-if="dash.custom" class="text-[14px] font-medium text-ink-3 hover:text-ink hover:underline" :disabled="busy" @click="save(null)">Standard wiederherstellen</button>
      </div>
      <p v-if="!addable.length" class="rounded-md border border-dashed border-line-strong px-5 py-6 text-center text-[14.5px] text-ink-3">
        Alle verfügbaren Widgets stehen schon auf deiner Übersicht. Extensions können weitere mitbringen.
      </p>
      <ul v-else class="grid gap-3 grid-cols-1 @2xl:grid-cols-2 @5xl:grid-cols-3">
        <li v-for="w in addable" :key="w.key" class="flex items-center gap-4 rounded-md border border-dashed border-line-strong px-5 py-3.5">
          <div class="min-w-0 flex-1">
            <p class="flex items-center gap-2 text-[15px] font-medium">
              {{ w.title }}
              <span v-if="w.source" class="badge h-[20px] px-2 text-[11.5px]">{{ w.source }}</span>
            </p>
            <p v-if="w.description" class="mt-0.5 text-[13.5px] leading-snug text-ink-3">{{ w.description }}</p>
            <p class="mt-1 text-[12.5px] text-ink-3">{{ w.sizes.map((s) => SIZE_NAME[s]).join(' · ') }}</p>
          </div>
          <button class="btn btn-sm shrink-0" :disabled="busy" @click="add(w)"><PhPlus :size="14" weight="bold" /> Hinzufügen</button>
        </li>
      </ul>
      <p class="mt-4 text-[13.5px] text-ink-3">Neue Widgets kommen an den ersten freien Platz. Die Zusammenstellung gilt nur für dich – andere Benutzer richten sich ihre eigene ein.</p>
    </section>
    </Transition>
  </ViewFrame>
</template>

<style scoped>
/* Schmal: Widgets untereinander, so hoch wie ihr Inhalt */
.dash-grid {
  display: grid;
  gap: 20px;
}
/*
 * Breit: Jedes Widget sitzt mit festen Maßen auf seinem Platz (siehe place()). Platz und Größe sind gewöhnliche
 * Maße, deshalb gleiten und wachsen die Widgets ruhig, statt zu springen – auch die, die nur ausweichen.
 */
.dash-grid.is-wide {
  position: relative;
  display: block;
  transition: height 0.4s cubic-bezier(0.25, 0.8, 0.3, 1);
}
/* Platz und Maße laufen mit dem Versatz der Welle (--delay, siehe ripple()), der Rest sofort */
.is-wide .widget {
  position: absolute;
  transition:
    left 0.4s cubic-bezier(0.25, 0.8, 0.3, 1) var(--delay, 0ms),
    top 0.4s cubic-bezier(0.25, 0.8, 0.3, 1) var(--delay, 0ms),
    width 0.4s cubic-bezier(0.25, 0.8, 0.3, 1) var(--delay, 0ms),
    height 0.4s cubic-bezier(0.25, 0.8, 0.3, 1) var(--delay, 0ms),
    box-shadow 0.25s ease,
    border-color 0.25s ease,
    opacity 0.3s ease,
    scale 0.35s cubic-bezier(0.25, 0.8, 0.3, 1);
}
/* Beim Verschieben folgt das gehaltene Widget dem Zeiger sofort und zügig */
.is-wide.is-moving .widget.is-held {
  transition-duration: 0.2s;
  transition-delay: 0s;
}

/* Neue Widgets wachsen sanft herein, entfernte blenden aus */
.widget-enter-from,
.widget-leave-to {
  opacity: 0;
  scale: 0.94;
}
.widget-leave-active {
  pointer-events: none;
}

/* Beim Anpassen: Widgets sind greifbar – ein feiner Rahmen beim Überfahren, das gehaltene hebt sich ab */
.widget.is-editing:hover {
  border-color: var(--line-strong);
}
.widget.is-held {
  border-color: var(--brand);
  box-shadow: 0 0 0 1px var(--brand);
}

/* Hinweis und Auswahl „Widget hinzufügen“ */
.panel-enter-active,
.panel-leave-active {
  transition:
    opacity 0.4s ease,
    transform 0.4s cubic-bezier(0.3, 0.1, 0.2, 1);
}
.panel-enter-from,
.panel-leave-to {
  opacity: 0;
  transform: translateY(-8px);
}

@media (prefers-reduced-motion: reduce) {
  .dash-grid.is-wide,
  .is-wide .widget,
  .panel-enter-active,
  .panel-leave-active {
    transition: none;
  }
}

/* Griff zum Ändern der Größe: eine kräftige runde Ecke unten rechts, wie bei Widgets auf dem Handy */
.resize-handle {
  position: absolute;
  right: 5px;
  bottom: 5px;
  width: 22px;
  height: 22px;
  border-right: 3px solid var(--line-strong);
  border-bottom: 3px solid var(--line-strong);
  border-bottom-right-radius: 11px;
  cursor: nwse-resize;
  touch-action: none;
  transition: border-color 0.2s;
}
.resize-handle:hover {
  border-color: var(--brand);
}
</style>
