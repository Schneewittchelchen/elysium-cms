<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { PhX } from '@phosphor-icons/vue';
import { endTour, tourState } from '../lib/tours';
import { hasUnsaved } from '../lib/unsaved';
import { confirmState, reloginState, toast } from '../lib/ui';
import { compact, navOpen } from '../lib/viewport';

/**
 * Zeigt die laufende Führung: Die Oberfläche wird abgedunkelt, das Element des Schritts bleibt hell, daneben steht
 * die Erklärung. Solange die Führung läuft, ist die Oberfläche darunter nicht bedienbar – sie wird nur gezeigt.
 * Ein Schritt, dessen Element es gerade nicht gibt, entfällt.
 */
const router = useRouter();
const route = useRoute();

interface Box {
  top: number;
  left: number;
  width: number;
  height: number;
}
/** Rand um das hervorgehobene Element */
const PAD = 6;
/** Abstand der Karte zum Element und zum Fensterrand */
const GAP = 14;
const EDGE = 12;

const box = ref<Box | null>(null);
const shown = ref(false);
const busy = ref(false);
const card = ref<HTMLElement | null>(null);
const primary = ref<HTMLButtonElement | null>(null);
const pos = ref({ top: 0, left: 0 });
/** Kommt nach diesem Schritt noch einer, der sich zeigen lässt? Sonst heißt der Knopf „Fertig“. */
const last = ref(false);
/** Der erste Schritt, der in diesem Durchlauf gezeigt wurde – davor gibt es kein „Zurück“ */
const first = ref(-1);
/** Schritte, die sich nicht zeigen ließen (Element fehlt, Ansicht nicht erreichbar) – sie zählen nicht mit */
const skipped = ref(new Set<number>());
const position = computed(() => tourState.index + 1 - [...skipped.value].filter((i) => i < tourState.index).length);
const total = computed(() => tourState.steps.length - skipped.value.size);

let target: HTMLElement | null = null;
let frame = 0;
/** Zähler: Ein neuerer Schrittwechsel macht einen älteren, noch wartenden ungültig */
let seq = 0;
/** Gerade wechselt die Führung selbst die Ansicht */
let own = false;
let focusBefore: HTMLElement | null = null;

const step = computed(() => tourState.steps[tourState.index]);

const pathOf = (to: string) => to.split(/[?#]/)[0] ?? to;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** In welcher Ansicht dieser Schritt spielt (null: geht nicht, undefined: lässt sich noch nicht sagen) */
function viewFor(index: number): string | null | undefined {
  for (let i = index; i >= 0; i--) {
    const to = tourState.steps[i]?.to;
    if (to) return to(route.path);
  }
  const def = tourState.active!;
  return def.match(route.path) ? route.path : def.start;
}

function find(name: string): HTMLElement | null {
  for (const el of document.querySelectorAll<HTMLElement>(`[data-tour="${CSS.escape(name)}"]`)) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) return el;
  }
  return null;
}
async function waitFor(name: string, ms: number): Promise<HTMLElement | null> {
  const until = performance.now() + ms;
  for (;;) {
    const el = find(name);
    if (el || performance.now() > until) return el;
    await pause(80);
  }
}

function checkLast() {
  // Wo die folgenden Schritte spielen: hier, in einer anderen Ansicht oder in einer, die sich gerade nicht öffnen lässt
  let view: 'here' | 'other' | 'blocked' = 'here';
  for (let i = tourState.index + 1; i < tourState.steps.length; i++) {
    const s = tourState.steps[i]!;
    if (s.to) {
      const to = s.to(route.path);
      view = typeof to === 'string' && pathOf(to) === route.path ? 'here' : hasUnsaved() ? 'blocked' : 'other';
    }
    if (view === 'blocked') continue;
    // In einer anderen Ansicht zeigt es sich erst dort – hier gilt: es geht weiter
    if (view === 'other' || !s.target || find(s.target)) return (last.value = false);
  }
  last.value = true;
}

/** Ansicht und Element eines Schritts bereitstellen – false, wenn er gerade nicht gezeigt werden kann */
async function prepare(index: number, my: number): Promise<boolean> {
  const s = tourState.steps[index];
  if (!s) return false;
  let to = viewFor(index);
  // Die Ansicht lädt noch (z. B. der Seitenbaum): kurz warten, statt den Schritt zu überspringen
  for (let waited = 0; to === undefined && waited < 3000; waited += 100) {
    await pause(100);
    if (my !== seq) return false;
    to = viewFor(index);
  }
  if (!to) return false;
  let moved = false;
  if (pathOf(to) !== route.path) {
    // Ungespeichertes bleibt, wo es ist: Die Führung wechselt dann die Ansicht nicht
    if (hasUnsaved()) return false;
    // Während des Wechsels zeigt nichts auf die alte Stelle
    shown.value = false;
    box.value = null;
    target = null;
    own = true;
    await router.push(to).catch(() => null);
    own = false;
    if (my !== seq || pathOf(to) !== route.path) return false;
    moved = true;
  }
  // Schmal liegt die Navigation in einer Leiste: für ihre Schritte ausklappen, danach wieder zu
  const inNav = !!s.target?.startsWith('nav');
  if (compact.value) navOpen.value = inNav;
  if (!s.target) {
    target = null;
    return true;
  }
  // Nach einem Wechsel lädt die Ansicht erst – dort länger warten
  const el = await waitFor(s.target, moved ? 3000 : 700);
  if (my !== seq || !el) return false;
  // Ins Bild holen, was nicht ganz zu sehen ist – außer es ist höher als das Fenster: Dann bleibt die Ansicht, wie sie ist
  const r = el.getBoundingClientRect();
  const hidden = r.bottom <= 0 || r.top >= innerHeight;
  const cut = r.top < 0 || r.bottom > innerHeight;
  if (compact.value && inNav) el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  else if (hidden || (cut && r.height <= innerHeight)) el.scrollIntoView({ block: 'center', inline: 'nearest' });
  target = el;
  return true;
}

/** Zum nächsten zeigbaren Schritt ab `index` in Richtung `dir` */
async function go(index: number, dir: 1 | -1) {
  const my = ++seq;
  const from = tourState.index;
  busy.value = true;
  for (let i = index; i >= 0 && i < tourState.steps.length; i += dir) {
    const ok = await prepare(i, my);
    if (my !== seq) return;
    if (!ok) {
      skipped.value.add(i);
      continue;
    }
    skipped.value.delete(i);
    tourState.index = i;
    if (first.value < 0) first.value = i;
    busy.value = false;
    shown.value = true;
    checkLast();
    measure();
    await nextTick();
    place();
    primary.value?.focus({ preventScroll: true });
    return;
  }
  busy.value = false;
  if (!tourState.active) return;
  if (dir === -1) return void go(from, 1);
  // Vorwärts ist nichts mehr zu zeigen: fertig. Ließ sich gar nichts zeigen, weil Ungespeichertes die Ansicht hält,
  // bleibt die Führung im Angebot – mit einem Wort dazu, statt kommentarlos zu verschwinden.
  const nothing = first.value < 0;
  if (nothing && hasUnsaved()) toast.error('Die Führung wechselt die Ansicht', 'Speichere erst deine Änderungen. Danach kannst du sie unter „Mein Konto“ ansehen.');
  endTour(!nothing);
}
const next = () => !busy.value && go(tourState.index + 1, 1);
const prev = () => !busy.value && tourState.index > first.value && go(tourState.index - 1, -1);

/** Lage des hervorgehobenen Elements – läuft mit, wenn sich die Ansicht darunter bewegt oder neu aufbaut */
function measure() {
  const name = step.value?.target;
  if (!name) {
    if (box.value) box.value = null;
    return;
  }
  if (!target?.isConnected) target = find(name) ?? target;
  if (!target?.isConnected) return;
  const r = target.getBoundingClientRect();
  const top = Math.max(r.top - PAD, 4);
  const left = Math.max(r.left - PAD, 4);
  const next: Box = {
    top,
    left,
    width: Math.min(r.right + PAD, innerWidth - 4) - left,
    height: Math.min(r.bottom + PAD, innerHeight - 4) - top,
  };
  const b = box.value;
  if (!b || b.top !== next.top || b.left !== next.left || b.width !== next.width || b.height !== next.height) box.value = next;
}

/** Karte neben das Element setzen: rechts, darunter, links, darüber – wo Platz ist; sonst in seine untere rechte Ecke */
function place() {
  const el = card.value;
  if (!el) return;
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  const clampX = (x: number) => Math.min(Math.max(x, EDGE), innerWidth - w - EDGE);
  const clampY = (y: number) => Math.min(Math.max(y, EDGE), innerHeight - h - EDGE);
  const b = box.value;
  if (!b) {
    pos.value = { top: clampY((innerHeight - h) / 2), left: clampX((innerWidth - w) / 2) };
    return;
  }
  const midY = clampY(b.top + b.height / 2 - h / 2);
  const midX = clampX(b.left + b.width / 2 - w / 2);
  if (b.left + b.width + GAP + w <= innerWidth - EDGE) pos.value = { top: midY, left: b.left + b.width + GAP };
  else if (b.top + b.height + GAP + h <= innerHeight - EDGE) pos.value = { top: b.top + b.height + GAP, left: midX };
  else if (b.left - GAP - w >= EDGE) pos.value = { top: midY, left: b.left - GAP - w };
  else if (b.top - GAP - h >= EDGE) pos.value = { top: b.top - GAP - h, left: midX };
  else pos.value = { top: clampY(b.top + b.height - h - 24), left: clampX(b.left + b.width - w - 24) };
}

function loop() {
  if (shown.value) measure();
  frame = requestAnimationFrame(loop);
}
watch(box, () => nextTick(place));

function onKey(e: KeyboardEvent) {
  // Kürzel der Oberfläche (Suche, Navigation einklappen …) ruhen während der Führung
  e.stopPropagation();
  if (e.key === 'Escape') {
    e.preventDefault();
    endTour();
  } else if (e.key === 'ArrowRight') {
    e.preventDefault();
    void next();
  } else if (e.key === 'ArrowLeft') {
    e.preventDefault();
    void prev();
  } else if (e.key === 'Tab') {
    // Der Fokus bleibt in der Karte
    e.preventDefault();
    const items = [...(card.value?.querySelectorAll<HTMLElement>('button:not(:disabled)') ?? [])];
    if (!items.length) return;
    const at = items.indexOf(document.activeElement as HTMLElement);
    items[(at + (e.shiftKey ? -1 : 1) + items.length) % items.length]!.focus();
  }
}

// Verlässt jemand die Ansicht des Schritts auf anderem Weg (Zurück-Taste des Browsers), endet die Führung. Leitet
// die Ansicht nur in sich weiter (Datensätze öffnen ihre erste Sammlung), läuft sie weiter.
const offRoute = router.afterEach((to) => {
  if (!tourState.active || own) return;
  const want = viewFor(tourState.index);
  if (typeof want !== 'string' || pathOf(want) !== to.path) endTour();
});

// Braucht die Oberfläche eine Antwort (neu anmelden, eine Rückfrage), macht die Führung Platz – sie läge sonst darüber
watch(
  () => reloginState.open || confirmState.open,
  (open) => open && tourState.active && endTour(),
);

function stop() {
  if (compact.value) navOpen.value = false;
  seq++;
  cancelAnimationFrame(frame);
  window.removeEventListener('keydown', onKey, true);
  window.removeEventListener('resize', place);
  shown.value = false;
  busy.value = false;
  box.value = null;
  target = null;
  first.value = -1;
  skipped.value = new Set();
}

watch(
  () => tourState.active,
  (def) => {
    stop();
    if (!def) {
      // Zurück dorthin, wo der Fokus war. Gibt es die Stelle nicht mehr (das Angebot ist weg), in die Arbeitsfläche –
      // nicht an den Anfang des Dokuments.
      const back = focusBefore?.isConnected && focusBefore.getClientRects().length ? focusBefore : document.querySelector<HTMLElement>('main');
      back?.focus({ preventScroll: true });
      focusBefore = null;
      return;
    }
    focusBefore = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    focusBefore?.blur();
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', place);
    frame = requestAnimationFrame(loop);
    void go(0, 1);
  },
);

onBeforeUnmount(() => {
  offRoute();
  stop();
  tourState.active = null;
});
</script>

<template>
  <Teleport to="body">
    <div v-if="tourState.active" class="fixed inset-0 z-[180]" data-tour-layer>
      <div
        class="tour-light"
        :class="box && 'has-target'"
        :style="box ? { top: `${box.top}px`, left: `${box.left}px`, width: `${box.width}px`, height: `${box.height}px` } : { top: '50%', left: '50%', width: '0px', height: '0px' }"
      />
      <section
        v-if="shown && step"
        ref="card"
        class="tour-card fixed w-[340px] max-w-[calc(100vw-24px)] rounded-[16px] border border-line bg-paper p-5 shadow-pop"
        :style="{ top: `${pos.top}px`, left: `${pos.left}px` }"
        role="dialog"
        aria-modal="true"
        aria-labelledby="tour-title"
      >
        <div class="flex items-start gap-3">
          <!-- Schritt, Titel und Erklärung werden bei jedem Wechsel vorgelesen -->
          <div class="min-w-0 flex-1" aria-live="polite" aria-atomic="true">
            <p class="text-[12.5px] font-medium text-ink-3">{{ `Schritt ${position} von ${total}` }}</p>
            <h2 id="tour-title" class="mt-1 text-[17px] font-semibold tracking-[-0.01em]">{{ step.title }}</h2>
            <p class="mt-2 text-[14.5px] leading-relaxed text-ink-2">{{ step.text }}</p>
          </div>
          <button type="button" class="icon-btn icon-btn-sm -mt-1 -mr-1.5 shrink-0" title="Führung beenden" aria-label="Führung beenden" @click="endTour()"><PhX :size="15" /></button>
        </div>
        <div class="mt-4 flex items-center justify-end gap-2">
          <button v-if="tourState.index > first" type="button" class="btn btn-ghost btn-sm" :disabled="busy" @click="prev">Zurück</button>
          <button ref="primary" type="button" class="btn btn-primary btn-sm" :disabled="busy" @click="next">{{ last ? 'Fertig' : 'Weiter' }}</button>
        </div>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
/* Das helle Feld: Alles drumherum dunkelt sein Schatten ab */
.tour-light {
  position: absolute;
  border-radius: 12px;
  box-shadow: 0 0 0 200vmax rgb(0 0 0 / 0.5);
  transition:
    top 0.22s ease,
    left 0.22s ease,
    width 0.22s ease,
    height 0.22s ease;
}
.tour-light.has-target {
  box-shadow:
    0 0 0 2px var(--brand),
    0 0 0 200vmax rgb(0 0 0 / 0.5);
}
.tour-card {
  transition:
    top 0.22s ease,
    left 0.22s ease;
}
@media (prefers-reduced-motion: reduce) {
  .tour-light,
  .tour-card {
    transition: none;
  }
}
</style>
