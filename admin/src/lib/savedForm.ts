import { nextTick, onBeforeUnmount, watch } from 'vue';
import { registerUnsaved } from './unsaved';

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Neuer gespeicherter Stand: übernommen wird nur, woran seit `from` niemand etwas geändert hat – Getipptes bleibt */
export function mergeSaved<T extends object>(form: T, from: T, next: T): void {
  for (const key of Object.keys(next) as (keyof T)[]) if (same(form[key], from[key])) form[key] = next[key];
}

/**
 * Formular über einem gespeicherten Stand (Eigenschaften, SEO, Übersetzung). Ändert sich der Stand von außen (z. B. beim
 * Veröffentlichen), bleibt Getipptes stehen; Ungespeichertes zählt für die Warnung beim Verlassen.
 */
export function useSavedForm<T extends object>(form: T, read: () => T, isDirty: () => boolean) {
  let base = read();
  let sent: T | null = null;
  Object.assign(form, read());
  watch(read, (next) => {
    mergeSaved(form, sent ?? base, next);
    base = read();
  });
  onBeforeUnmount(registerUnsaved(isDirty));
  return {
    reset: () => void Object.assign(form, read()),
    /** Um das Speichern herum: Was dabei abgeschickt wurde, darf die Antwort ersetzen – später Getipptes nicht */
    async saving(work: () => Promise<void>) {
      sent = JSON.parse(JSON.stringify(form)) as T;
      try {
        await work();
        await nextTick();
      } finally {
        sent = null;
      }
    },
  };
}
