/**
 * Baukasten für eigene Extensions: aus ein paar Angaben entsteht eine fertige `index.ts`.
 *
 * Eine Quelle für beide Seiten: Das Backend zeigt damit die Vorschau, der Server erzeugt damit die Datei
 * („Auf dem Server anlegen“). Deshalb ohne jede Abhängigkeit – reine Funktionen, keine Importe.
 *
 * Sicherheit: Alles, was der Benutzer angibt, landet ausschließlich als Zeichenketten-Literal (maskiert) oder
 * als per Muster geprüfter Bezeichner im Code. Es gibt keinen Weg, eigenen Code in die Vorlage zu schreiben.
 */

/** Felddefinition, so weit die Vorlage sie braucht (passt strukturell zu FieldDef in Server und Backend) */
export interface FieldDef {
  key: string;
  label: string;
  type: 'text' | 'textarea' | 'richtext' | 'number' | 'boolean' | 'select' | 'date' | 'link' | 'media' | 'repeater' | 'blocks' | 'record';
  required?: boolean;
  help?: string;
  placeholder?: string;
  maxLength?: number;
  min?: number;
  max?: number;
  options?: { value: string; label: string }[];
  multiple?: boolean;
  secret?: boolean;
  fields?: FieldDef[];
  maxItems?: number;
  allowedTypes?: string[];
  recordType?: string;
}

export const EXTENSION_EVENTS = [
  { key: 'page:afterPublish', label: 'Seite veröffentlicht', hint: 'z. B. Deploy anstoßen, Cache leeren' },
  { key: 'page:afterUnpublish', label: 'Seite zurückgezogen', hint: '' },
  { key: 'page:afterCreate', label: 'Seite angelegt', hint: '' },
  { key: 'page:afterUpdate', label: 'Seite geändert', hint: 'Titel, Slug, Eigenschaften' },
  { key: 'page:afterMove', label: 'Seite verschoben', hint: '' },
  { key: 'page:afterDelete', label: 'Seite gelöscht', hint: '' },
  { key: 'element:afterSave', label: 'Element gespeichert', hint: 'Inhalt einer Seite geändert' },
  { key: 'element:afterDelete', label: 'Element gelöscht', hint: '' },
  { key: 'media:afterUpload', label: 'Datei hochgeladen', hint: '' },
] as const;

export type ExtensionEvent = (typeof EXTENSION_EVENTS)[number]['key'];

export interface ExtensionDraft {
  name: string;
  title: string;
  description: string;
  author: string;
  version: string;
  /** Auf diese Ereignisse reagieren */
  events: ExtensionEvent[];
  /** Jede ausgelieferte Seite um ein eigenes Feld ergänzen */
  transform: { enabled: boolean; key: string };
  /** Eigener Inhaltstyp (im Backend schreibgeschützt) */
  contentType: { enabled: boolean; key: string; name: string; group: string; fields: FieldDef[] };
  /** Einstellungen, die das Backend als Formular anzeigt */
  settings: { enabled: boolean; fields: FieldDef[] };
  /** Eigene API-Route unter /api/ext/<name>/… */
  route: { enabled: boolean; path: string; protected: boolean; permissionLabel: string };
  /** Eigene Datensätze (Sammlung) – die Datenablage der Extension, erscheint unter „Datensätze“ */
  records: { enabled: boolean; key: string; name: string; fields: FieldDef[] };
  /** Eigener Bereich im Backend (Menüpunkt mit Ansicht aus Bausteinen) */
  module: { enabled: boolean; key: string; label: string };
  /** Vor dem Speichern eingreifen (prüfen, ablehnen, verändern) */
  guard: { enabled: boolean };
  /** Regelmäßige Aufgabe */
  task: { enabled: boolean; everyMinutes: number };
}

export const emptyDraft = (): ExtensionDraft => ({
  name: '',
  title: '',
  description: '',
  author: '',
  version: '1.0.0',
  events: [],
  transform: { enabled: false, key: '' },
  contentType: { enabled: false, key: '', name: '', group: 'Extensions', fields: [{ key: 'headline', label: 'Überschrift', type: 'text', required: true }] },
  settings: { enabled: false, fields: [{ key: 'apiKey', label: 'API-Schlüssel', type: 'text', secret: true }] },
  route: { enabled: false, path: '/status', protected: true, permissionLabel: '' },
  records: {
    enabled: false,
    key: '',
    name: '',
    fields: [
      { key: 'titel', label: 'Titel', type: 'text', required: true },
      { key: 'text', label: 'Text', type: 'textarea' },
    ],
  },
  module: { enabled: false, key: 'uebersicht', label: '' },
  guard: { enabled: false },
  task: { enabled: false, everyMinutes: 60 },
});

const NAME = /^[a-z][a-z0-9-]{1,40}$/;
const TYPE_KEY = /^[a-z][a-z0-9-]{1,49}$/;
const FIELD_KEY = /^[a-zA-Z][a-zA-Z0-9_]{0,49}$/;
const IDENT = /^[a-zA-Z_$][a-zA-Z0-9_$]{0,49}$/;
const ROUTE = /^\/[a-z0-9][a-z0-9/_-]{0,59}$/;
const MODULE = /^[a-z][a-z0-9-]{0,39}$/;

/** Prüft die Angaben; Schlüssel = Feld im Formular, Wert = Hinweis. Leer = alles in Ordnung. */
export function validateDraft(d: ExtensionDraft): Record<string, string> {
  const e: Record<string, string> = {};
  if (!NAME.test(d.name)) e.name = 'Kleinbuchstaben, Ziffern und Bindestriche, 2–41 Zeichen, Buchstabe am Anfang (z. B. „newsletter-sync“)';
  if (!d.title.trim()) e.title = 'Titel fehlt';
  if (!/^\d+\.\d+\.\d+$/.test(d.version)) e.version = 'Version wie 1.0.0';
  if (d.transform.enabled && !IDENT.test(d.transform.key)) e.transformKey = 'Name des Feldes im JSON, z. B. „readingTime“ (Buchstaben, Ziffern, _)';
  if (d.contentType.enabled) {
    if (!TYPE_KEY.test(d.contentType.key)) e.contentTypeKey = 'Schlüssel: Kleinbuchstaben, Ziffern und Bindestriche (z. B. „zitat“)';
    if (!d.contentType.name.trim()) e.contentTypeName = 'Name fehlt';
    const err = fieldProblems(d.contentType.fields);
    if (err) e.contentTypeFields = err;
  }
  if (d.settings.enabled) {
    const err = fieldProblems(d.settings.fields);
    if (err) e.settingsFields = err;
    else if (d.settings.fields.some((f) => f.fields?.some((s) => s.secret))) e.settingsFields = '„Geheim“ geht nur bei Feldern der obersten Ebene';
  }
  if (d.records.enabled) {
    if (!TYPE_KEY.test(d.records.key)) e.recordsKey = 'Schlüssel: Kleinbuchstaben, Ziffern und Bindestriche (z. B. „news“)';
    if (!d.records.name.trim()) e.recordsName = 'Name fehlt';
    const err = fieldProblems(d.records.fields);
    if (err) e.recordsFields = err;
    if (d.contentType.enabled && d.contentType.key === d.records.key) e.recordsKey = 'Datensatz-Typ und Content-Element brauchen verschiedene Schlüssel';
  }
  if (d.module.enabled) {
    if (!MODULE.test(d.module.key)) e.moduleKey = 'Schlüssel: Kleinbuchstaben, Ziffern und Bindestriche';
    if (!d.module.label.trim()) e.moduleLabel = 'Wie soll der Menüpunkt heißen?';
  }
  if (d.task.enabled && !(Number.isInteger(d.task.everyMinutes) && d.task.everyMinutes >= 1 && d.task.everyMinutes <= 10080)) {
    e.taskEvery = 'Abstand in Minuten zwischen 1 und 10080 (eine Woche)';
  }
  if (d.route.enabled) {
    if (!ROUTE.test(d.route.path)) e.routePath = 'Pfad wie „/status“ (Kleinbuchstaben, Ziffern, / _ -)';
    if (d.route.protected && !d.route.permissionLabel.trim()) e.routePermission = 'Wie soll das Recht im Rollen-Editor heißen?';
  }
  return e;
}

function fieldProblems(fields: FieldDef[]): string | null {
  if (fields.length === 0) return 'Mindestens ein Feld';
  const seen = new Set<string>();
  for (const f of fields) {
    if (!FIELD_KEY.test(f.key)) return `Ungültiger Schlüssel „${f.key}“`;
    if (seen.has(f.key)) return `Schlüssel „${f.key}“ ist doppelt`;
    seen.add(f.key);
    if (!f.label.trim()) return `Feld „${f.key}“ braucht eine Bezeichnung`;
    if (f.type === 'select' && !f.options?.length) return `Auswahlfeld „${f.key}“ braucht Optionen`;
    if (f.type === 'repeater' && !f.fields?.length) return `Repeater „${f.key}“ braucht Unterfelder`;
  }
  return null;
}

// ---------------------------------------------------------------- Code erzeugen

/** Zeichenkette als TypeScript-Literal (einfache Anführungszeichen wie im restlichen Projekt) */
/** Zeilentrenner, die in JavaScript-Zeichenketten nicht roh stehen dürfen (U+2028/U+2029) */
const LINE_SEPARATORS = new RegExp(`[${String.fromCharCode(0x2028)}${String.fromCharCode(0x2029)}]`, 'g');
const str = (v: string) =>
  `'${v.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\r?\n/g, '\\n').replace(/\r/g, '\\r').replace(LINE_SEPARATORS, ' ')}'`;

/** Wert als gut lesbares TypeScript-Literal: Objekte mit einfachen Feldern einzeilig, Listen untereinander */
function literal(value: unknown, indent: string): string {
  if (typeof value === 'string') return str(value);
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return String(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    if (value.every((v) => typeof v !== 'object' || v === null)) return `[${value.map((v) => literal(v, indent)).join(', ')}]`;
    return `[\n${value.map((v) => `${indent}  ${literal(v, `${indent}  `)},`).join('\n')}\n${indent}]`;
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined && v !== '' && !(Array.isArray(v) && v.length === 0) && v !== false);
    const key = (k: string) => (IDENT.test(k) ? k : str(k));
    const flat = entries.every(([, v]) => typeof v !== 'object' || v === null || (Array.isArray(v) && v.every((x) => typeof x !== 'object')));
    if (flat) return `{ ${entries.map(([k, v]) => `${key(k)}: ${literal(v, indent)}`).join(', ')} }`;
    return `{\n${entries.map(([k, v]) => `${indent}  ${key(k)}: ${literal(v, `${indent}  `)},`).join('\n')}\n${indent}}`;
  }
  return 'undefined';
}

/** Nur die Angaben eines Feldes, die das Backend kennt – in fester Reihenfolge */
function cleanField(f: FieldDef): Record<string, unknown> {
  return {
    key: f.key,
    label: f.label,
    type: f.type,
    required: f.required,
    secret: f.secret,
    help: f.help,
    placeholder: f.placeholder,
    maxLength: f.maxLength,
    min: f.min,
    max: f.max,
    multiple: f.multiple,
    maxItems: f.maxItems,
    options: f.options,
    allowedTypes: f.allowedTypes,
    recordType: f.recordType,
    fields: f.fields?.map(cleanField),
  };
}

/** TypeScript-Typ des Werts, den ein Einstellungsfeld liefert */
function settingType(f: FieldDef): string {
  switch (f.type) {
    case 'number':
    case 'media':
      return 'number | null';
    case 'boolean':
      return 'boolean';
    case 'select':
      return f.multiple ? 'string[]' : 'string | null';
    case 'record':
      return f.multiple ? 'number[]' : 'number | null';
    case 'text':
    case 'textarea':
    case 'date':
      return 'string';
    default:
      return 'unknown';
  }
}

const HANDLERS: Record<ExtensionEvent, { args: string; message: string }> = {
  'page:afterPublish': { args: '{ page, path }', message: '`Seite „${page.title}“ veröffentlicht (${path})`' },
  'page:afterUnpublish': { args: '{ page, path }', message: '`Seite „${page.title}“ zurückgezogen (${path})`' },
  'page:afterCreate': { args: '{ page }', message: '`Seite „${page.title}“ angelegt`' },
  'page:afterUpdate': { args: '{ page }', message: '`Seite „${page.title}“ geändert`' },
  'page:afterMove': { args: '{ page }', message: '`Seite „${page.title}“ verschoben`' },
  'page:afterDelete': { args: '{ page }', message: '`Seite „${page.title}“ gelöscht`' },
  'element:afterSave': { args: '{ element }', message: '`Element #${element.id} (${element.type}) auf Seite #${element.pageId} gespeichert`' },
  'element:afterDelete': { args: '{ element }', message: '`Element #${element.id} auf Seite #${element.pageId} gelöscht`' },
  'media:afterUpload': { args: '{ media }', message: '`Datei „${media.originalName}“ hochgeladen`' },
};

/** Erzeugt den Inhalt von `extensions/<name>/index.ts`. Vorher mit `validateDraft` prüfen. */
export function generateExtension(d: ExtensionDraft): string {
  const out: string[] = [];
  const hasSettings = d.settings.enabled && d.settings.fields.length > 0;
  const title = d.title.trim() || d.name;

  const hasRecords = d.records.enabled;
  out.push(`import { defineExtension${hasRecords ? ', type FieldDef' : ''} } from '@elysium/server/extension';`, '');
  out.push('/**');
  // Titel und Beschreibung stehen in einem Kommentar: Ein „*/“ darin würde ihn beenden – alles danach wäre Code,
  // der beim nächsten Serverstart läuft. Deshalb entschärfen (und Zeilenumbrüche entfernen).
  const inComment = (s: string) => s.replace(/\*\//g, '* /').replace(/[\r\n\u2028\u2029]+/g, ' ');
  out.push(` * ${inComment(title)}${d.description.trim() ? ` – ${inComment(d.description.trim())}` : ''}`);
  out.push(' *');
  out.push(` * Ablegen als: extensions/${d.name || '<name>'}/index.ts`);
  out.push(' * Danach den Server neu starten und die Extension im Backend unter „Extensions“ einschalten.');
  out.push(' * setup() läuft bei jedem Serverstart – auch wenn die Extension ausgeschaltet ist. Hooks, Routen und');
  out.push(' * Inhaltstypen wirken aber nur, solange sie eingeschaltet ist.');
  out.push(' */');
  out.push('export default defineExtension({');
  out.push(`  name: ${str(d.name)},`);
  out.push(`  title: ${str(title)},`);
  out.push(`  version: ${str(d.version)},`);
  if (d.description.trim()) out.push(`  description: ${str(d.description.trim())},`);
  if (d.author.trim()) out.push(`  author: ${str(d.author.trim())},`);
  if (hasSettings) {
    out.push('  // Diese Felder zeigt das Backend unter „Extensions → Einstellungen“ als Formular an.');
    out.push(`  settings: ${literal(d.settings.fields.map(cleanField), '  ')},`);
  }
  out.push('  setup(ctx) {');

  const body: string[] = [];
  if (hasSettings) {
    body.push(
      [
        '    interface Settings {',
        ...d.settings.fields.map((f) => `      ${IDENT.test(f.key) ? f.key : str(f.key)}?: ${settingType(f)};`),
        '    }',
        '    // Immer frisch lesen (nicht einmalig merken) – so greifen Änderungen im Backend sofort.',
        '    const settings = () => ctx.settings<Settings>();',
      ].join('\n'),
    );
  }

  if (hasRecords) {
    body.push(
      [
        '    // Eigene Datensätze: die Datenablage dieser Extension. Sie erscheinen im Backend unter „Datensätze“ und sind',
        `    // (veröffentlicht) über die Delivery-API abrufbar: GET /api/delivery/records/${d.records.key}`,
        `    const entryFields: FieldDef[] = ${literal(d.records.fields.map(cleanField), '    ')};`,
        `    ctx.registerRecordType({ key: ${str(d.records.key)}, name: ${str(d.records.name.trim())}, fields: entryFields });`,
      ].join('\n'),
    );
  }

  if (d.module.enabled) {
    const label = d.module.label.trim();
    const lines: string[] = [
      '    // Eigener Bereich im Backend: erscheint als Menüpunkt unter „Erweiterungen“. Die Ansicht besteht aus',
      '    // Bausteinen (Kennzahlen, Tabellen, Formulare, Knöpfe) – das Backend stellt sie dar, ganz ohne Frontend-Code.',
      `    const moduleAccess = ctx.registerPermission('bereich', ${str(`${label} nutzen`)});`,
      '    ctx.registerBackendModule({',
      `      key: ${str(d.module.key)},`,
      `      label: ${str(label)},`,
      "      icon: 'PuzzlePiece', // Name eines Phosphor-Icons ohne „Ph“",
      '      permission: moduleAccess,',
    ];
    if (hasRecords) {
      const cols = d.records.fields.filter((f) => ['text', 'textarea', 'number', 'date', 'select', 'boolean'].includes(f.type) && IDENT.test(f.key)).slice(0, 3);
      lines.push(
        '      view: () => {',
        `        const entries = ctx.content.records.list(${str(d.records.key)});`,
        '        return {',
        `          title: ${str(label)},`,
        '          blocks: [',
        "            { type: 'stats', items: [{ label: 'Einträge', value: entries.length }] },",
        '            {',
        "              type: 'table',",
        `              columns: ${literal(cols.map((f) => ({ key: f.key, label: f.label })), '              ')},`,
        `              rows: entries.map((e) => ({ id: e.id${cols.map((f) => `, ${f.key}: String(e.data.${f.key} ?? '')`).join('')} })),`,
        "              rowActions: [{ action: 'loeschen', label: 'Löschen', danger: true, confirm: 'Diesen Eintrag löschen?' }],",
        "              empty: 'Noch keine Einträge.',",
        '            },',
        "            { type: 'form', title: 'Neuer Eintrag', action: 'anlegen', submitLabel: 'Anlegen', fields: entryFields },",
        '          ],',
        '        };',
        '      },',
        '      // Was Formulare und Knöpfe auslösen. Mit `throw ctx.reject(\'Grund\')` lässt sich eine Eingabe ablehnen.',
        '      actions: {',
        '        anlegen: ({ values, user }) => {',
        `          ctx.content.records.create(${str(d.records.key)}, values, { publish: true, userId: user.id });`,
        "          return { message: 'Angelegt' };",
        '        },',
        '        loeschen: ({ row }) => {',
        '          // `row` kommt vom Browser – nur löschen, was zu diesem Bereich gehört',
        '          const entry = ctx.content.records.get(Number(row));',
        `          if (!entry || entry.type !== ${str(d.records.key)}) throw ctx.reject('Diesen Eintrag gibt es nicht (mehr).');`,
        '          ctx.content.records.delete(entry.id);',
        "          return { message: 'Gelöscht' };",
        '        },',
        '      },',
      );
    } else {
      lines.push(
        '      view: () => {',
        '        const pages = ctx.content.pages.list();',
        '        return {',
        `          title: ${str(label)},`,
        '          blocks: [',
        '            {',
        "              type: 'stats',",
        '              items: [',
        "                { label: 'Seiten', value: pages.length },",
        "                { label: 'Veröffentlicht', value: pages.filter((p) => p.status === 'published').length },",
        '              ],',
        '            },',
        "            { type: 'text', text: 'TODO: Hier entsteht dein Bereich – Kennzahlen, Tabellen, Formulare und Knöpfe.' },",
        "            { type: 'actions', items: [{ action: 'hallo', label: 'Ausprobieren', primary: true }] },",
        '          ],',
        '        };',
        '      },',
        '      // Was Formulare und Knöpfe auslösen. Mit `throw ctx.reject(\'Grund\')` lässt sich eine Eingabe ablehnen.',
        '      actions: {',
        '        hallo: ({ user }) => ({ message: `Hallo ${user.name}!` }),',
        '      },',
      );
    }
    lines.push('    });');
    body.push(lines.join('\n'));
  }

  if (d.guard.enabled) {
    body.push(
      [
        '    // Vor dem Speichern eines Elements eingreifen: prüfen, ablehnen oder die Daten verändern.',
        '    // Weitere Vorher-Ereignisse: record:beforeSave, record:beforeDelete, record:beforeUnpublish, page:beforePublish, page:beforeDelete.',
        "    ctx.before('element:beforeSave', ({ type, data }) => {",
        "      // Ablehnen (der Redakteur sieht die Meldung):  throw ctx.reject('Bitte eine Überschrift eintragen.');",
        "      // Verändern (wird danach erneut geprüft):       return { ...data, headline: String(data.headline ?? '').trim() };",
        '      void type;',
        '      void data;',
        '    });',
      ].join('\n'),
    );
  }

  if (d.task.enabled) {
    body.push(
      [
        '    // Regelmäßige Aufgabe: läuft nur, solange die Extension eingeschaltet ist. Unter „Extensions → Installiert“',
        '    // steht, wann sie zuletzt lief – dort lässt sie sich auch sofort starten.',
        '    ctx.schedule({',
        "      key: 'aufgabe',",
        `      label: ${str(`${title}: regelmäßige Aufgabe`)},`,
        `      everyMinutes: ${d.task.everyMinutes},`,
        '      run: async () => {',
        `        ctx.log.info('Regelmäßige Aufgabe läuft');`,
        '        // TODO: z. B. Daten abgleichen, aufräumen, etwas versenden. Fehler werden protokolliert und angezeigt.',
        '      },',
        '    });',
      ].join('\n'),
    );
  }

  if (d.contentType.enabled) {
    body.push(
      [
        '    // Eigener Inhaltstyp: erscheint im Dialog „Element hinzufügen“ und ist im Backend schreibgeschützt.',
        '    ctx.registerContentType({',
        `      key: ${str(d.contentType.key)},`,
        `      name: ${str(d.contentType.name.trim())},`,
        ...(d.contentType.group.trim() ? [`      group: ${str(d.contentType.group.trim())},`] : []),
        "      icon: 'PuzzlePiece',",
        `      fields: ${literal(d.contentType.fields.map(cleanField), '      ')},`,
        '    });',
      ].join('\n'),
    );
  }

  for (const [i, event] of d.events.entries()) {
    const h = HANDLERS[event];
    if (!h) continue;
    body.push(
      [
        `    ctx.on(${str(event)}, async (${h.args}) => {`,
        `      ctx.log.info(${h.message});`,
        ...(hasSettings && i === 0 ? [`      const config = settings(); // z. B. config.${d.settings.fields[0]!.key}`, '      void config;'] : []),
        '      // TODO: hier reagieren. Fehler werden protokolliert und brechen das Speichern nie ab.',
        '    });',
      ].join('\n'),
    );
  }

  if (d.transform.enabled) {
    body.push(
      [
        '    // Wird auf jede ausgelieferte Seite angewendet, bevor sie als JSON an das Frontend geht.',
        "    ctx.transform('delivery:page', (page, { preview }) => ({",
        '      ...page,',
        `      ${d.transform.key}: { elements: page.elements.length, preview }, // TODO: eigene Daten`,
        '    }));',
      ].join('\n'),
    );
  }

  if (d.route.enabled) {
    const lines: string[] = [];
    if (d.route.protected) {
      lines.push('    // Eigenes Recht – lässt sich im Rollen-Editor vergeben.');
      lines.push(`    const permission = ctx.registerPermission('use', ${str(d.route.permissionLabel.trim())});`);
      lines.push('');
    }
    lines.push(`    // Erreichbar unter /api/ext/${d.name}${d.route.path}`);
    lines.push(`    ctx.routes((app${d.route.protected ? ', { guard }' : ''}) => {`);
    if (d.route.protected) {
      lines.push(`      app.get(${str(d.route.path)}, { preHandler: guard(permission) }, async () => {`);
    } else {
      lines.push('      // ACHTUNG: ohne guard(...) ist diese Route öffentlich – gib hier nichts Vertrauliches zurück.');
      lines.push(`      app.get(${str(d.route.path)}, async () => {`);
    }
    lines.push(`        return { ok: true, extension: ${str(d.name)} }; // TODO: eigene Antwort`);
    lines.push('      });');
    lines.push('    });');
    body.push(lines.join('\n'));
  }

  // Spickzettel: was per Code noch alles geht (nur was oben nicht schon vorkommt)
  const more: string[] = [];
  if (!d.module.enabled) more.push("ctx.registerBackendModule({ key, label, view, actions })   eigener Bereich im Backend (Kennzahlen, Tabellen, Formulare)");
  more.push("ctx.registerBackendModule({ key, label, page: '/ui/index.html' }) + ctx.serveFiles('ui')   komplett eigene Backend-Seite");
  if (!hasRecords) more.push('ctx.registerRecordType({ key, name, fields })   eigene Datensätze als Datenablage');
  if (!d.contentType.enabled) more.push('ctx.registerContentType({ key, name, fields })   eigenes Content-Element');
  more.push('ctx.content.pages / .elements / .records / .media   Inhalte lesen, anlegen und schreiben (mit denselben Prüfungen wie das Backend)');
  if (d.events.length === 0) more.push("ctx.on('page:afterPublish', ({ page, path }) => …)   auf Ereignisse reagieren (auch …afterCreate/Update/Move/Delete, element:afterSave, media:afterUpload)");
  if (!d.guard.enabled) more.push("ctx.before('element:beforeSave', ({ data }) => …)   vor dem Speichern prüfen, ablehnen (throw ctx.reject('…')) oder verändern; auch record:beforeSave, record:beforeDelete, record:beforeUnpublish, page:beforePublish, page:beforeDelete");
  if (!d.transform.enabled) more.push("ctx.transform('delivery:page', (page) => ({ ...page, … }))   ausgeliefertes JSON erweitern; auch 'delivery:navigation'");
  if (!d.route.enabled) more.push("ctx.routes((app, { guard }) => app.get('/status', { preHandler: guard(recht) }, async () => …))   eigene API unter /api/ext/" + (d.name || '<name>') + '/…');
  if (!d.task.enabled) more.push("ctx.schedule({ key, label, everyMinutes: 60, run })   regelmäßige Aufgabe");
  if (!hasSettings) more.push("settings: [{ key: 'apiKey', label: 'API-Schlüssel', type: 'text', secret: true }]   Formular unter „Installiert“, lesen mit ctx.settings()");
  more.push("ctx.registerPermission('name', 'Bezeichnung')   eigenes Recht für Rollen");
  more.push('ctx.db / ctx.log   direkter Datenbankzugriff (better-sqlite3) und Protokoll');
  body.push(['    // ── Was noch geht (Details: README, Abschnitt „Extensions“) ─────────────────────────────', ...more.map((m) => `    //   ${m}`)].join('\n'));
  out.push(body.join('\n\n'));
  out.push('  },');
  out.push('});', '');
  return out.join('\n');
}
