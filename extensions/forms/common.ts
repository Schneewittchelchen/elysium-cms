import type { ExtensionContext, FieldDef } from '@elysium/server/extension';

/** Was alle Teile der Formulare brauchen: Feldarten, Grenzen, Typen und kleine Helfer */

export const FIELD_KINDS = [
  { value: 'text', label: 'Einzeilig' },
  { value: 'email', label: 'E-Mail-Adresse' },
  { value: 'tel', label: 'Telefonnummer' },
  { value: 'textarea', label: 'Mehrzeilig' },
  { value: 'checkbox', label: 'Kästchen zum Ankreuzen (z. B. Einwilligung)' },
];
export const MAX = { text: 300, email: 200, tel: 60, textarea: 5000 } as const;
export const DEFAULT_KEEP_DAYS = 180;
/** Höchstens so viele Adressen bekommen eine Mail je Einsendung */
export const MAX_RECIPIENTS = 5;
/** Wie die Prüfung von `ctx.mail` im Kern: Was hier durchgeht, nimmt `ctx.mail.send` als Adresse an */
export const MAIL_ADDRESS = /^(?:[A-Za-z0-9_'+\-]+\.)*[A-Za-z0-9_'+\-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$/;
export const isMailAddress = (s: string) => s.length <= 200 && MAIL_ADDRESS.test(s);
/** Hierhin führen Mails und das Widget: gleich zu den Einsendungen */
export const SUBMISSIONS = '/ext/forms/einsendungen?tab=einsendungen';
/** So viele Formulare passen in den Baustein „Benachrichtigung per Mail“ (Grenze für Felder eines Bausteins) */
export const MAX_RECIPIENT_FIELDS = 100;
/**
 * Schutz vor einer Flut, ohne dass jemand etwas einstellen muss. 100 je Formular und Stunde lassen auch einen echten
 * Ansturm durch (Anmeldungen zu einer Veranstaltung, ein Newsletter), 500 für alle Formulare zusammen begrenzen das
 * Wachstum. Einsendungen mit Spamverdacht zählen dafür nicht – Werbung soll echte Nachrichten nicht aussperren.
 * Gespeichert bleiben höchstens 5000 Einsendungen. Darüber gibt zuerst ein Tag mit auffällig vielen (über 200) welche ab –
 * so verdrängt eine Flut sich selbst. Gibt es keinen solchen Tag, fallen die ältesten weg (sie sind längst gemailt bzw.
 * gelesen; die neuen sind die, auf die jemand wartet).
 * Je Absender: 6 Versuche in der Minute (auch fehlerhafte) und 20 angenommene Einsendungen in der Stunde – genug für
 * viele Besucher hinter einer Adresse (Büro, WLAN einer Veranstaltung), aber weit unter dem Limit je Formular, damit
 * ein einzelner Absender kein Formular für alle anderen sperren kann.
 */
export const LIMITS = { perFormHour: 100, allHour: 500, keep: 5000, floodDay: 200, keepSpam: 500, perVisitorMinute: 6, perVisitorHour: 20, perLineHour: 60 } as const;
/** So viele Einsendungen zeigt eine Seite der Liste */
export const PAGE_SIZE = 50;
/** Sieht nach Werbung aus: Links als HTML oder BBCode – oder drei und mehr Links in einer Einsendung */
export const LINK = /\bhttps?:\/\/|\bwww\./gi;
export const LINK_MARKUP = /<a\s|\[url[=\]]|\[link[=\]]/i;

/** Aufbau eines Formulars (Datensatz-Typ – steht nicht unter „Datensätze“, sondern im eigenen Bereich) */
export const FORM_FIELDS: FieldDef[] = [
  {
    key: 'name',
    label: 'Name',
    type: 'text',
    required: true,
    maxLength: 120,
    placeholder: 'z. B. Kontakt',
    help: 'So heißt das Formular in der Auswahl auf den Seiten und bei den Einsendungen.',
  },
  {
    key: 'fields',
    label: 'Felder',
    type: 'repeater',
    required: true,
    maxItems: 20,
    fields: [
      { key: 'label', label: 'Bezeichnung', type: 'text', required: true, maxLength: 120, placeholder: 'z. B. Name' },
      { key: 'type', label: 'Art', type: 'select', required: true, options: FIELD_KINDS },
      { key: 'required', label: 'Pflichtfeld', type: 'boolean' },
    ],
  },
  { key: 'submitLabel', label: 'Text des Knopfs', type: 'text', maxLength: 40, placeholder: 'Absenden' },
  { key: 'success', label: 'Meldung nach dem Absenden', type: 'textarea', maxLength: 400, placeholder: 'Vielen Dank! Deine Nachricht ist angekommen.' },
  // Empfänger stehen bewusst NICHT hier: Wer Formulare bearbeiten darf, soll Einsendungen nicht an sich umleiten
  // können. Sie stehen in einer eigenen Tabelle und werden im Bereich „Formulare“ gepflegt (siehe „empfaenger“).
];

export interface FormField {
  label: string;
  type: string;
  required: boolean;
}
/** Was beim Absenden zählt: das veröffentlichte Formular (oder die Felder eines alten Elements) */
export interface Form {
  id: number | null;
  name: string;
  fields: FormField[];
  success: string;
}
export interface Entry {
  label: string;
  value: string;
}
/** Für die Mail: mit der Art des Felds, damit Kästchen in der Sprache der Mail „Ja“/„Nein“ heißen */
export interface MailEntry extends Entry {
  type: string;
}

export const shorten = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
export const str = (v: unknown) => (typeof v === 'string' ? v : '');
export const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
export const parse = (json: string | null | undefined): Record<string, unknown> => {
  try {
    const v: unknown = json ? JSON.parse(json) : {};
    return isObject(v) ? v : {};
  } catch {
    return {};
  }
};
/** Felder aus gespeicherten Daten – nur, was die Prüfung beim Absenden kennt (`withUid`: mit der ID des Eintrags) */
export const cleanFields = (raw: unknown, withUid = false): (FormField & { _uid?: string })[] =>
  (Array.isArray(raw) ? raw : [])
    .filter(isObject)
    .map((f) => ({
      ...(withUid && typeof f._uid === 'string' ? { _uid: f._uid } : {}),
      label: String(f.label ?? '').slice(0, 120),
      type: FIELD_KINDS.some((k) => k.value === f.type) ? String(f.type) : 'text',
      required: f.required === true,
    }));

export const readObject = (json: string | null | undefined): Record<string, unknown> => {
  try {
    const value: unknown = JSON.parse(json ?? '');
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

export type FormSettings = { notifyUrl?: string; notifyEmail?: string; keepDays?: number; acceptWithoutToken?: boolean };
/** Der Teil des Benutzers, den die Prüfungen hier brauchen */
export type PageUser = { pageAllowed(pageId: number | null): boolean };
export type FormUser = PageUser & { can(p: string): boolean };

/** Ist die Auslieferung nicht öffentlich? */
export const deliveryPrivate = (ctx: ExtensionContext) => {
  const row = ctx.db.prepare("SELECT value FROM settings WHERE key = 'site'").get() as { value: string } | undefined;
  return readObject(row?.value).deliveryPublic === false;
};
