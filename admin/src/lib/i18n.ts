/**
 * Sprache der Oberfläche. Im Quelltext stehen die Texte auf Deutsch; beim Bauen werden sie übersetzbar gemacht
 * (admin/i18n/transform.mjs). Der deutsche Text ist der Schlüssel: Steht er im Wörterbuch der gewählten Sprache
 * (src/locales/<kürzel>.json, dazu <kürzel>.server.json für Texte vom Server und <kürzel>.docs.json für die Dokumentation), erscheint die
 * Übersetzung – sonst der deutsche Text. Eine neue Sprache braucht also nur ihre Wörterbücher und einen Eintrag
 * hier (und in UI_LANGUAGES des Servers).
 *
 * Gewählt wird je Benutzer (unter „Mein Konto“ oder in der Benutzerverwaltung); der Browser merkt sich die Wahl,
 * damit schon die Anmeldeseite passt. Ein Wechsel lädt die Oberfläche neu – so stimmen auch Texte, die beim Start
 * einmal festgelegt wurden. Geladen wird nur das Wörterbuch der gewählten Sprache.
 */
export const UI_LANGUAGES = [
  { code: 'de', name: 'Deutsch', locale: 'de-DE' },
  { code: 'en', name: 'English', locale: 'en-GB' },
  { code: 'fr', name: 'Français', locale: 'fr-FR' },
  { code: 'es', name: 'Español', locale: 'es-ES' },
  { code: 'it', name: 'Italiano', locale: 'it-IT' },
  { code: 'nl', name: 'Nederlands', locale: 'nl-NL' },
  { code: 'zh', name: '中文', locale: 'zh-CN' },
  { code: 'ja', name: '日本語', locale: 'ja-JP' },
] as const;
export type UiLanguage = (typeof UI_LANGUAGES)[number]['code'];

const FILES = import.meta.glob<{ default: Record<string, string> }>('../locales/*.json');
async function loadDictionary(code: UiLanguage): Promise<Record<string, string> | null> {
  // Oberfläche, Texte vom Server und die Dokumentation – je Sprache drei Dateien
  const [ui, server, docs] = await Promise.all(['', '.server', '.docs'].map((part) => FILES[`../locales/${code}${part}.json`]?.()));
  return ui || server || docs ? { ...(docs?.default ?? {}), ...(server?.default ?? {}), ...(ui?.default ?? {}) } : null;
}

const KEY = 'elysium:ui-language';
const known = (code: unknown): code is UiLanguage => UI_LANGUAGES.some((l) => l.code === code);

/** Beim Start gilt, was sich der Browser von der letzten Anmeldung gemerkt hat – maßgeblich ist die Einstellung am Benutzer */
function initial(): UiLanguage {
  try {
    const stored = localStorage.getItem(KEY);
    if (known(stored)) return stored;
  } catch {
    /* ohne Speicher: Deutsch */
  }
  return 'de';
}

export const uiLanguage: UiLanguage = initial();
// Vor allem anderen da: Wer dieses Modul einbindet, wartet, bis das Wörterbuch geladen ist (fehlt es, bleibt es bei Deutsch)
const dictionary = uiLanguage === 'de' ? null : await loadDictionary(uiLanguage).catch(() => null);
document.documentElement.lang = uiLanguage;

/** Übersetzt einen Text der Oberfläche; `{0}`, `{1}` … stehen für eingesetzte Werte */
export function t(key: string, args?: unknown[]): string {
  const text = dictionary?.[key] ?? key;
  return args ? text.replace(/\{(\d+)\}/g, (all, i: string) => (Number(i) < args.length ? String(args[Number(i)] ?? '') : all)) : text;
}
/** Gebietsschema für Datum und Zahlen */
t.locale = UI_LANGUAGES.find((l) => l.code === uiLanguage)!.locale as string;

/** Hat sich der Browser schon eine Sprache gemerkt (von einer Anmeldung oder einer früheren Wahl)? */
export function hasUiLanguageChoice(): boolean {
  try {
    return known(localStorage.getItem(KEY));
  } catch {
    return false;
  }
}

/**
 * Die Wahl des angemeldeten Benutzers übernehmen (null = noch nichts gewählt); lädt neu, wenn sie von der laufenden
 * abweicht. Gibt true zurück, wenn die Seite gleich neu lädt.
 */
export function applyUiLanguage(code: string | null | undefined): boolean {
  if (!known(code)) return false;
  try {
    localStorage.setItem(KEY, code);
  } catch {
    return false;
  }
  if (code === uiLanguage) return false;
  location.reload();
  return true;
}
