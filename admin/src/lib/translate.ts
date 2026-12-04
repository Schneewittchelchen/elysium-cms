import { computed } from 'vue';
import { http } from './api';
import { editorActionBusy, editorActions } from './stores';
import { session } from './session';
import { storage } from './ui';

/**
 * Die Sprache, in der zuletzt bearbeitet wurde: Wer gerade Englisch pflegt, bleibt beim Wechsel der Seite in Englisch
 * (gibt es die Sprache nicht mehr, gilt die Standardsprache).
 */
const lastLanguage = storage<string>('editor-language', '');
export function rememberedLanguage(fallback: string): string {
  const code = lastLanguage.get();
  return session.languages.some((l) => l.code === code) ? code : fallback;
}
export const rememberLanguage = (code: string) => lastLanguage.set(code);

/**
 * Seiten übersetzen lassen: Bietet eine Extension eine Aktion mit dem Zweck „translate“ an (z. B. der Seiten-Assistent
 * mit KI), steht sie direkt am Sprachumschalter – ohne sie wird von Hand übersetzt.
 */
export const translateAction = computed(() => editorActions.value.find((a) => a.target === 'page' && a.purpose === 'translate') ?? null);

/** Dasselbe für ein einzelnes Element */
export const elementTranslateAction = computed(() => editorActions.value.find((a) => a.target === 'element' && a.purpose === 'translate') ?? null);
export const canAutoTranslateElement = (code: string) => !!elementTranslateAction.value?.input?.options?.some((o) => o.value === code);

/** Lässt sich die Seite in diese Sprache übersetzen lassen? */
export const canAutoTranslate = (code: string) => !!translateAction.value?.input?.options?.some((o) => o.value === code);

/** Übersetzt den gespeicherten Stand der Seite – oder nur eines Elements – in die Sprache; gibt die Meldung der Aktion zurück */
export async function autoTranslate(pageId: number, code: string, elementId: number | null = null): Promise<string> {
  const action = elementId ? elementTranslateAction.value : translateAction.value;
  if (!action) throw new Error('Das Übersetzen ist gerade nicht verfügbar.');
  editorActionBusy.value = `${action.extension}/${action.key}`;
  try {
    const res = await http.post<{ message: string | null }>(`/api/admin/editor-actions/${action.extension}/${action.key}`, { pageId, elementId, input: code });
    return res.message ?? 'Übersetzt';
  } finally {
    editorActionBusy.value = null;
  }
}
