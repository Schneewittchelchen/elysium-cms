import { computed, reactive } from 'vue';
import { deliveryOrigin, http } from './api';
import { session } from './session';
import { storage } from './ui';

/**
 * Miniaturen der Elemente in der Seitenansicht: Jede zeigt das Element so, wie es das Frontend wirklich darstellt
 * (das Frontend läuft dafür klein im Hintergrund und blendet über die Bridge alles andere aus).
 */
const store = storage<boolean>('element-thumbnails', true);
export const thumbs = reactive({
  /** Von der Person ein- oder ausgeschaltet (bleibt gemerkt) */
  enabled: store.get(),
  /** Das Frontend antwortet nicht über die Bridge – dann gibt es keine Miniaturen */
  unavailable: false,
});
export function setThumbnails(on: boolean) {
  thumbs.enabled = on;
  thumbs.unavailable = false;
  store.set(on);
}

/**
 * Immer ein eigenes Frontend des Projekts: das in „Visuell bearbeiten“ gewählte, sonst das erste eingerichtete.
 * Das eingebaute Demo-Frontend kennt nur die mitgelieferten Inhaltstypen und dient nur als Ersatz, solange keins eingerichtet ist.
 */
const chosen = storage<string>('preview-frontend', '');
export const thumbFrontend = computed(() => {
  const own = session.frontends;
  return own.find((f) => f.name === chosen.get()) ?? own[0] ?? { name: 'Demo', url: `${deliveryOrigin}/demo` };
});

/** Arbeitsstand der Seite für die Vorschau – einmal je Seite und Stand geholt, von allen Miniaturen geteilt */
const payloads = new Map<string, Promise<unknown>>();
export function previewPayload(pageId: number, lang: string | null, revision: number): Promise<unknown> {
  const key = `${pageId}:${lang ?? ''}:${revision}:${thumbFrontend.value.name}`;
  if (!payloads.has(key)) {
    if (payloads.size > 8) payloads.clear();
    payloads.set(key, http.post(`/api/admin/pages/${pageId}/preview`, { lang: lang ?? undefined, env: thumbFrontend.value.name, drafts: [] }).catch(() => null));
  }
  return payloads.get(key)!;
}

/**
 * Nur wenige Miniaturen laufen gleichzeitig: die, die gerade zu sehen sind. Jede ist ein ganzes Frontend – und
 * Entwicklungs-Server (z. B. Nuxt) halten je Seite eine Verbindung dauerhaft offen. Der Browser erlaubt nur sechs
 * Verbindungen je Server; mit mehr Miniaturen bliebe alles hängen. Wer aus dem Blick scrollt, gibt seinen Platz frei.
 */
const MAX_LIVE = 3;
let order = 0;
const wanted = new Map<number, number>();
export const liveThumbs = reactive(new Set<number>());
function rebalance() {
  for (const id of [...liveThumbs]) if (!wanted.has(id)) liveThumbs.delete(id);
  for (const [id] of [...wanted].sort((a, b) => a[1] - b[1])) {
    if (liveThumbs.size >= MAX_LIVE) break;
    liveThumbs.add(id);
  }
}
/** Miniatur `id` ist zu sehen (`true`) oder nicht mehr (`false`) */
export function wantThumb(id: number, visible: boolean) {
  if (visible === wanted.has(id)) return;
  if (visible) wanted.set(id, order++);
  else wanted.delete(id);
  rebalance();
}
let nextThumbId = 1;
export const newThumbId = () => nextThumbId++;
