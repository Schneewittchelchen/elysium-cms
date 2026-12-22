<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { PhArrowClockwise, PhDesktop, PhDeviceMobile, PhDeviceTablet, PhX } from '@phosphor-icons/vue';
import { deliveryOrigin, http } from '../../lib/api';
import { session } from '../../lib/session';
import { storage, toast } from '../../lib/ui';
import { compact } from '../../lib/viewport';
import { bridgeAllows, createRefusedSaveNotice, type BridgeMessage } from '../../lib/bridge-gate';
import type { ElementDraft } from './ElementsPanel.vue';

/**
 * Live-Vorschau: Das Frontend läuft im iframe. Über /bridge.js meldet es sich,
 * bekommt die Seite inkl. ungespeicherter Änderungen und meldet Klicks auf Elemente zurück.
 */
const props = defineProps<{
  pageId: number;
  path: string;
  lang: string | null;
  drafts: ElementDraft[];
  selectedId: number | null;
  closable?: boolean;
  /** Elemente direkt in der Vorschau anlegen, verschieben, duplizieren, löschen */
  structure?: boolean;
  /** Am Element einen KI-Knopf anbieten (es gibt eine KI-Aktion für Elemente) */
  ai?: boolean;
}>();
export type StructureAction =
  | { action: 'insert'; beforeId?: number; afterId?: number }
  | { action: 'up' | 'down' | 'duplicate' | 'remove'; id: number };
/** Stelle im Browserfenster, an der das kleine Fenster aufgeht: dort, wo geklickt wurde (ein Punkt hat links = rechts, oben = unten) */
export type Anchor = { left: number; top: number; right: number; bottom: number };
/** Was im Element angeklickt wurde: ein Button/Link, ein Bild – oder das Element an sich */
export type Hit = { kind: 'element' | 'link' | 'image' | 'ai'; field: string | null; exact: boolean; key: string | null; src: string | null };
const emit = defineEmits<{ select: [id: number, anchor: Anchor | null, hit: Hit]; pointer: []; close: []; edit: [id: number, field: string, value: string]; save: []; structure: [action: StructureAction] }>();

const frontends = computed(() => [...session.frontends, { name: 'Demo', url: `${deliveryOrigin}/demo` }]);
// Eigene Frontends haben Vorrang vor dem eingebauten Demo-Frontend
const frontendStore = storage<string>('preview-frontend', '');
const stored = frontendStore.get();
const frontend = ref(frontends.value.some((f) => f.name === stored) ? stored : (frontends.value[0]?.name ?? 'Demo'));
watch(frontend, (v) => frontendStore.set(v));
const current = computed(() => frontends.value.find((f) => f.name === frontend.value) ?? frontends.value[frontends.value.length - 1]!);

/**
 * Das Frontend wird in echter Gerätebreite gerendert und dann ins Panel herunterskaliert –
 * sonst zeigt ein schmales Panel immer die Mobil-Version.
 */
const device = ref<'desktop' | 'tablet' | 'mobile'>(window.innerWidth < 700 ? 'mobile' : compact.value ? 'tablet' : 'desktop');
const DEVICE_WIDTH = { desktop: 1280, tablet: 820, mobile: 390 } as const;
const stage = ref<HTMLElement | null>(null);
const stageSize = ref({ w: 0, h: 0 });
let observer: ResizeObserver | undefined;
onMounted(() => {
  observer = new ResizeObserver(([entry]) => {
    if (entry) stageSize.value = { w: entry.contentRect.width, h: entry.contentRect.height };
  });
  if (stage.value) observer.observe(stage.value);
});
onBeforeUnmount(() => observer?.disconnect());
/** Ecken des Rahmens: wo die Abdeckung sitzt und wo der Mittelpunkt ihrer Rundung liegt */
const CORNERS = [
  { pos: 'top-0 left-0', at: '100% 100%' },
  { pos: 'top-0 right-0', at: '0% 100%' },
  { pos: 'bottom-0 left-0', at: '100% 0%' },
  { pos: 'right-0 bottom-0', at: '0% 0%' },
];
// Am Computer nutzt die Website die ganze Breite, die da ist – erst unter 1280 px wird sie verkleinert gezeigt
const deviceWidth = computed(() => (device.value === 'desktop' ? Math.max(DEVICE_WIDTH.desktop, Math.floor(stageSize.value.w)) : DEVICE_WIDTH[device.value]));
const scale = computed(() => (stageSize.value.w ? Math.min(1, stageSize.value.w / deviceWidth.value) : 1));
const frameHeight = computed(() => Math.max(300, stageSize.value.h / scale.value));

const frame = ref<HTMLIFrameElement | null>(null);
const nonce = ref(0);
const src = computed(() => {
  const path = props.path === '/' ? '/' : props.path;
  return `${current.value.url.replace(/\/+$/, '')}${path}?elysium-preview=1&r=${nonce.value}`;
});
/** Herkunft des Frontends – lässt sie sich nicht bestimmen, wird nichts gesendet und nichts angenommen (nie „*“). */
const origin = computed<string | null>(() => {
  try {
    const o = new URL(current.value.url).origin;
    return o && o !== 'null' ? o : null;
  } catch {
    return null;
  }
});
const connected = ref(false);

let timer: ReturnType<typeof setTimeout> | undefined;
async function push() {
  if (!connected.value || !frame.value?.contentWindow) return;
  const payload = await http
    .post(`/api/admin/pages/${props.pageId}/preview`, { lang: props.lang ?? undefined, env: current.value.name, drafts: props.drafts })
    .catch(() => null);
  if (payload && origin.value) frame.value?.contentWindow?.postMessage({ source: 'elysium-admin', type: 'update', payload }, origin.value);
}
function schedulePush() {
  clearTimeout(timer);
  timer = setTimeout(push, 250);
}
watch(() => [props.drafts, props.lang], schedulePush, { deep: true });

watch(
  () => props.selectedId,
  (id) => {
    if (id != null && origin.value) frame.value?.contentWindow?.postMessage({ source: 'elysium-admin', type: 'highlight', id }, origin.value);
  },
);

/** Die Vorschau ist verkleinert dargestellt: Koordinaten aus dem Frontend auf das Browserfenster umrechnen */
function anchorOf(rect: unknown, point?: unknown): Anchor | null {
  if (!frame.value) return null;
  const box = frame.value.getBoundingClientRect();
  const px = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
  // Der Klickpunkt hat Vorrang: Das Fenster soll dort aufgehen, wo die Maus war
  const p = point && typeof point === 'object' ? (point as Record<string, unknown>) : null;
  if (p && typeof p.x === 'number' && typeof p.y === 'number') {
    const cx = box.left + Math.min(Math.max(p.x, 0), deviceWidth.value) * scale.value;
    const cy = Math.min(Math.max(box.top + p.y * scale.value, box.top), box.bottom);
    return { left: cx, right: cx, top: cy, bottom: cy };
  }
  if (!rect || typeof rect !== 'object') return null;
  const r = rect as Record<string, unknown>;
  // … und auf den sichtbaren Rahmen begrenzen (ein hohes Element ragt oben oder unten hinaus)
  const x = (v: number) => box.left + Math.min(Math.max(v, 0), deviceWidth.value) * scale.value;
  const y = (v: number) => Math.min(Math.max(box.top + v * scale.value, box.top), box.bottom);
  return { left: x(px(r.left, 0)), top: y(px(r.top, 0)), right: x(px(r.right, deviceWidth.value)), bottom: y(px(r.bottom, 0)) };
}

/** Beschriftungen in der Sprache der Oberfläche und die Markenfarbe – damit die Knöpfe in der Vorschau aussehen wie hier */
function bridgeLook() {
  const brand = getComputedStyle(document.documentElement).getPropertyValue('--brand').trim();
  return {
    labels: {
      add: 'Element hinzufügen',
      addTitle: 'Hier ein neues Element einfügen',
      fields: 'Felder',
      fieldsTitle: 'Alles, was sich nicht direkt anklicken lässt: Auswahlen, Listen, leere Felder, Einstellungen',
      ai: 'KI',
      aiTitle: 'Mit KI überarbeiten: beschreiben, was anders werden soll',
      up: 'Nach oben',
      down: 'Nach unten',
      duplicate: 'Duplizieren',
      remove: 'Löschen',
    },
    accent: /^#[0-9a-f]{3,8}$/i.test(brand) ? brand : '#12a150',
  };
}

/** Die Vorschau hat die Tastatur: Die Person hat hineingeklickt und arbeitet dort */
const frameFocused = () => !!frame.value && document.activeElement === frame.value && document.hasFocus();
/** Abgewiesenes Speichern nie still verschlucken – aber höchstens alle paar Sekunden eine Meldung */
const refusedSaveNotice = createRefusedSaveNotice();
const isMac = /Mac|iPhone|iPad/.test(navigator.platform);

function onMessage(e: MessageEvent) {
  if (e.source !== frame.value?.contentWindow || e.data?.source !== 'elysium-bridge') return;
  // Nur das eingestellte Frontend darf steuern – nicht eine fremde Seite, zu der im iframe navigiert wurde
  if (!origin.value || e.origin !== origin.value) return;
  // Speichern, Texte und Aufbau nimmt der Editor aus der Vorschau nur an, solange die Person dort arbeitet (siehe bridge-gate)
  const type = e.data.type as BridgeMessage;
  if (!bridgeAllows(type, frameFocused())) {
    if (type === 'save' && refusedSaveNotice()) {
      toast.error('Nicht gespeichert', isMac ? 'Gespeichert wird mit dem Knopf „Speichern“ – oder mit ⌘S, während du in der Vorschau arbeitest.' : 'Gespeichert wird mit dem Knopf „Speichern“ – oder mit Strg+S, während du in der Vorschau arbeitest.');
    }
    return;
  }
  if (e.data.type === 'ready') {
    connected.value = true;
    // Handschlag: erst danach nimmt die Bridge Klicks/Eingaben an und schickt Daten zurück
    frame.value?.contentWindow?.postMessage({ source: 'elysium-admin', type: 'hello', structure: !!props.structure, ai: !!props.ai, scale: scale.value, ...bridgeLook() }, origin.value);
    push();
  }
  if (e.data.type === 'structure' && props.structure) {
    const num = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : undefined);
    const { action } = e.data;
    if (action === 'insert') emit('structure', { action, beforeId: num(e.data.beforeId), afterId: num(e.data.afterId) });
    else if (['up', 'down', 'duplicate', 'remove'].includes(action) && num(e.data.id)) emit('structure', { action, id: e.data.id });

  }
  if (e.data.type === 'select' && Number.isInteger(e.data.id) && e.data.id > 0) {
    const text = (v: unknown, max: number) => (typeof v === 'string' && v ? v.slice(0, max) : null);
    const kind = e.data.kind === 'link' || e.data.kind === 'image' || e.data.kind === 'ai' ? e.data.kind : 'element';
    emit('select', e.data.id, anchorOf(e.data.rect, e.data.point), { kind, field: text(e.data.field, 200), exact: e.data.exact === true, key: text(e.data.key, 60), src: text(e.data.src, 2000) });
  }
  if (e.data.type === 'pointer') emit('pointer');
  if (e.data.type === 'save') emit('save');
  // Inline-Bearbeitung: Text direkt im Frontend getippt
  if (e.data.type === 'edit' && typeof e.data.id === 'number' && typeof e.data.field === 'string' && typeof e.data.value === 'string') {
    emit('edit', e.data.id, e.data.field, e.data.value);
  }
}

// Ändert sich, was die Person darf (Sprache gewechselt) oder kommt die KI erst nach dem Laden dazu: der Bridge sagen
watch(
  () => [props.structure, props.ai, scale.value],
  () => {
    if (connected.value && origin.value) frame.value?.contentWindow?.postMessage({ source: 'elysium-admin', type: 'mode', structure: !!props.structure, ai: !!props.ai, scale: scale.value, ...bridgeLook() }, origin.value);
  },
);
defineExpose({
  /** Aktuellen Stand sofort senden (z. B. nach Verwerfen) */
  refresh: push,
  /** Element in der Vorschau zeigen; mit `edit` gleich in seinen ersten Text springen (frisch angelegt) */
  focusElement(id: number, edit = false) {
    // Die Tastatur gehört bis eben dem Backend (z. B. der Typ-Auswahl) – zum Weiterschreiben muss sie in die Vorschau
    if (edit) frame.value?.focus();
    if (origin.value) frame.value?.contentWindow?.postMessage({ source: 'elysium-admin', type: 'highlight', id, edit }, origin.value);
  },
});
onMounted(() => window.addEventListener('message', onMessage));
onBeforeUnmount(() => window.removeEventListener('message', onMessage));
watch(src, () => (connected.value = false));
</script>

<template>
  <div class="flex h-full flex-col bg-sunk/60 [--preview-bg:color-mix(in_srgb,var(--color-sunk)_60%,var(--color-paper))]">
    <header class="flex h-14 shrink-0 items-center gap-2 border-b border-line bg-paper px-3">
      <select v-model="frontend" class="select h-9 min-h-9 w-auto min-w-0 py-1 text-[14px]">
        <option v-for="f in frontends" :key="f.name" :value="f.name">{{ f.name }}</option>
      </select>
      <!-- Nur melden, wenn etwas fehlt – „verbunden“ ist der Normalfall -->
      <span
        v-if="!connected"
        class="inline-flex items-center gap-1.5 text-[12.5px] text-ink-3"
        title="Das Frontend lädt /bridge.js nicht – Klicken & Live-Änderungen gehen erst nach dem Einbinden"
      >
        <span class="size-1.5 rounded-full bg-line-strong" /> ohne Bridge
      </span>
      <span class="flex-1" />
      <div class="seg seg-sm">
        <button
          v-for="d in (['desktop', 'tablet', 'mobile'] as const)"
          :key="d"
          type="button"
          class="seg-item w-9 px-0"
          :aria-pressed="device === d"
          :title="{ desktop: 'Desktop', tablet: 'Tablet', mobile: 'Smartphone' }[d]"
          @click="device = d"
        >
          <PhDesktop v-if="d === 'desktop'" :size="16" />
          <PhDeviceTablet v-else-if="d === 'tablet'" :size="16" />
          <PhDeviceMobile v-else :size="16" />
        </button>
      </div>
      <button class="icon-btn" title="Neu laden" @click="nonce++"><PhArrowClockwise :size="17" /></button>
      <slot name="actions" />
      <button v-if="closable" class="icon-btn" title="Vorschau schließen" @click="emit('close')"><PhX :size="17" /></button>
    </header>
    <!-- Rundum derselbe Abstand (1rem); die Website nimmt die ganze übrige Breite -->
    <div class="min-h-0 flex-1 p-2 lg:p-4">
      <div ref="stage" class="relative flex h-full w-full justify-center overflow-hidden">
        <!-- Rahmen in skalierter Größe, darin das iframe in echter Gerätebreite -->
        <div class="relative shrink-0" :style="{ width: `${deviceWidth * scale}px`, height: `${frameHeight * scale}px` }">
          <div class="size-full overflow-hidden rounded-[12px] border border-line bg-white [clip-path:inset(0_round_12px)]">
            <!-- sandbox ohne „allow-top-navigation“: Die eingebettete Seite kann das Backend-Fenster nicht auf eine andere Adresse umleiten -->
            <iframe
              ref="frame"
              :key="src"
              :src="src"
              class="block origin-top-left border-0"
              :style="{ width: `${deviceWidth}px`, height: `${frameHeight}px`, transform: `scale(${scale})`, borderRadius: `${11 / scale}px` }"
              title="Live-Vorschau"
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads"
            />
          </div>
          <!-- Runde Ecken, auf die Verlass ist: Eine eingebettete fremde Seite lässt sich vom Browser nicht zuverlässig rund
               beschneiden (ihr Hintergrund bleibt eckig stehen). Deshalb decken vier kleine Flächen in der Farbe des
               Hintergrunds genau das ab, was außerhalb der Rundung liegt. -->
          <span
            v-for="c in CORNERS"
            :key="c.at"
            class="pointer-events-none absolute size-3"
            :class="c.pos"
            :style="{ background: `radial-gradient(circle at ${c.at}, transparent 12px, var(--preview-bg) 12.5px)` }"
            aria-hidden="true"
          />
        </div>
        <span
          v-if="scale < 1"
          class="pointer-events-none absolute right-2 bottom-2 rounded-full bg-black/70 px-2 py-0.5 font-mono text-[11px] text-white"
        >{{ deviceWidth }} px · {{ Math.round(scale * 100) }} %</span>
      </div>
    </div>
  </div>
</template>
