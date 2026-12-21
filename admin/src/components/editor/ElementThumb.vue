<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { liveThumbs, newThumbId, previewPayload, thumbFrontend, thumbs, wantThumb } from '../../lib/elementThumbs';

/**
 * Miniatur eines Elements: das echte Frontend, auf dieses eine Element zugeschnitten und verkleinert.
 * Lädt erst, wenn die Zeile in Sichtweite kommt. Nicht bedienbar – ein Klick öffnet wie überall die Felder.
 */
const props = defineProps<{ pageId: number; elementId: number; path: string; lang: string | null; revision: number }>();

const WIDTH = 1280; // gerendert in Desktop-Breite, dann verkleinert
const MAX_HEIGHT = 560; // höhere Elemente werden als Ganzes kleiner gezeigt – abgeschnitten wird nie
const PAD = 28; // etwas Luft über und unter dem Element (in Pixeln des Frontends)

const box = ref<HTMLElement | null>(null);
const frame = ref<HTMLIFrameElement | null>(null);
const id = newThumbId();
/** Läuft das Frontend dieser Miniatur gerade? Nur für sichtbare – siehe wantThumb */
const live = computed(() => liveThumbs.has(id));
/** Das Element ist ausgeschnitten und zu sehen (bis dahin zeigt die Zeile einen Platzhalter) */
const shown = ref(false);
const boxWidth = ref(0);
const rect = ref<{ top: number; height: number } | null>(null);
const pageColor = ref('#ffffff');

const src = computed(() => `${thumbFrontend.value.url.replace(/\/+$/, '')}${props.path === '/' ? '/' : props.path}?elysium-preview=1&thumb=${props.elementId}`);
const origin = computed<string | null>(() => {
  try {
    const o = new URL(thumbFrontend.value.url).origin;
    return o && o !== 'null' ? o : null;
  } catch {
    return null;
  }
});
/** So breit wie die Zeile; passt das Element dann nicht in die Höhe, wird es kleiner und mittig gezeigt */
const fit = computed(() => {
  const wide = boxWidth.value ? boxWidth.value / WIDTH : 0.4;
  if (!rect.value) return { scale: wide, x: 0, height: 96, boxed: false };
  const height = rect.value.height * wide;
  if (height <= MAX_HEIGHT) return { scale: wide, x: 0, height: Math.max(24, height), boxed: false };
  const small = MAX_HEIGHT / rect.value.height;
  return { scale: small, x: (boxWidth.value - WIDTH * small) / 2, height: MAX_HEIGHT, boxed: true };
});

const send = (msg: Record<string, unknown>) => {
  if (origin.value) frame.value?.contentWindow?.postMessage({ source: 'elysium-admin', ...msg }, origin.value);
};
let connected = false;
async function push() {
  if (!connected) return;
  const payload = await previewPayload(props.pageId, props.lang, props.revision);
  if (payload) send({ type: 'update', payload });
  send({ type: 'isolate', id: props.elementId });
}
function onMessage(e: MessageEvent) {
  if (e.source !== frame.value?.contentWindow || e.data?.source !== 'elysium-bridge') return;
  if (!origin.value || e.origin !== origin.value) return;
  if (e.data.type === 'ready') {
    connected = true;
    clearTimeout(giveUp);
    send({ type: 'hello', structure: false, thumbnail: true });
    void push();
  }
  if (e.data.type === 'isolated' && e.data.id === props.elementId && typeof e.data.top === 'number' && typeof e.data.height === 'number') {
    if (e.data.height > 0) {
      const pad = e.data.pad === false ? 0 : PAD;
      const top = Math.max(0, e.data.top - pad);
      rect.value = { top, height: Math.min(e.data.height, 6000) + (e.data.top - top) + pad };
      // Hintergrund der Seite (nur eine schlichte Farbangabe wird übernommen)
      if (typeof e.data.bg === 'string' && /^rgba?\([\d\s.,%/]+\)$/.test(e.data.bg)) pageColor.value = e.data.bg;
      shown.value = true;
    } else rect.value = null;
  }
}
// Gespeichert: neuen Stand hineinreichen, ohne neu zu laden
watch(() => props.revision, push);

let observer: IntersectionObserver | undefined;
let resize: ResizeObserver | undefined;
let giveUp: ReturnType<typeof setTimeout> | undefined;
watch(live, (now) => {
  clearTimeout(giveUp);
  // Platz abgegeben: Das Frontend ist weg, die Zeile behält ihre Höhe und zeigt den Platzhalter
  if (!now) {
    connected = false;
    shown.value = false;
    return;
  }
  // Meldet sich das Frontend nicht (keine Bridge eingebunden, nicht erreichbar), gibt es keine Miniaturen
  giveUp = setTimeout(() => {
    if (!connected) thumbs.unavailable = true;
  }, 8000);
});
onMounted(() => {
  window.addEventListener('message', onMessage);
  if (!box.value) return;
  observer = new IntersectionObserver((entries) => wantThumb(id, entries.some((en) => en.isIntersecting)), { rootMargin: '150px' });
  observer.observe(box.value);
  resize = new ResizeObserver(([entry]) => entry && (boxWidth.value = entry.contentRect.width));
  resize.observe(box.value);
});
onBeforeUnmount(() => {
  wantThumb(id, false);
  window.removeEventListener('message', onMessage);
  observer?.disconnect();
  resize?.disconnect();
  clearTimeout(giveUp);
});
</script>

<template>
  <div ref="box" class="pointer-events-none relative overflow-hidden transition-[height] duration-200" :style="{ height: `${fit.height}px`, backgroundColor: pageColor }" aria-hidden="true">
    <div v-if="!shown" class="absolute inset-0 animate-pulse bg-sunk" />
    <!-- Das Frontend in echter Breite; verschoben, sodass genau das Element im Ausschnitt liegt -->
    <iframe
      v-if="live"
      ref="frame"
      :src="src"
      tabindex="-1"
      title=""
      class="absolute top-0 left-0 origin-top-left border-0"
      :class="!shown && 'opacity-0'"
      :style="{ width: `${WIDTH}px`, height: `${(rect?.top ?? 0) + (rect?.height ?? 600)}px`, transform: `translateX(${fit.x}px) scale(${fit.scale}) translateY(-${rect?.top ?? 0}px)` }"
      sandbox="allow-scripts allow-same-origin"
    />
  </div>
</template>
