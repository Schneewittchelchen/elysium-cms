import { computed, onBeforeUnmount, ref, type Ref } from 'vue';
import { COLS, ROW, GAP, DIMS, settle, type Item, type Size, type WidgetInfo } from './dashboard';

/** Widgets ziehen und in der Größe ändern – die anderen weichen aus und gleiten an ihren Platz */
export function useDashboardDrag({ items, editing, wide, info, save }: { items: Ref<Item[]>; editing: Ref<boolean>; wide: Ref<boolean>; info: (key: string) => WidgetInfo | undefined; save: (next: Item[]) => Promise<void> }) {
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

  return { grid, shown, drag, wave, ripple, start, place, gridHeight };
}
