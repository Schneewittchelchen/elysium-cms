import { defineExtension, type FieldDef, type MailLang, type ModuleBlock, type ModuleTab } from '@elysium/server/extension';
import { formMailText } from './mail-texts';
import { visitorLang, visitorText } from './visitor-texts';
import { ELEMENT_TYPE, FORM_TYPE, convertBundle, convertForms, isLegacy } from './convert';
import { convertElementData, convertIntroBundle, convertIntroData, convertIntros, introPlain, nestedForms } from './intro';

/**
 * Formulare: Formulare (Kontakt, Anfrage, Rückruf …) entstehen im Backend unter „Formulare“ – mit Feldern, Text des
 * Knopfs, Meldung nach dem Absenden und auf Wunsch eigenen Empfängern. Auf einer Seite wählt das Element „Formular“
 * eines davon aus; ein Formular kann auf mehreren Seiten stehen. Das Frontend schickt die Eingaben an
 *
 *   POST /api/ext/forms/submit/<ID des Elements>
 *   { "values": ["Max", "max@example.com", "Hallo!"], "website": "", "elapsedMs": 8200 }
 *
 * („website“ ist das unsichtbare Feld und bleibt leer; „elapsedMs“ ist die Zeit vom Anzeigen bis zum Absenden und
 * muss mitkommen – unter 1,5 Sekunden gilt als Automat)
 *
 * und die Einsendungen landen im Backend unter „Formulare“ → „Einsendungen“ – auf Wunsch zusätzlich per Mail an bis zu
 * 5 Adressen. Geprüft wird hier auf dem Server (Pflichtfelder, E-Mail-Form, Längen) – was das Frontend prüft, ist nur
 * Komfort. Gegen Spam: ein unsichtbares Feld, das Menschen leer lassen („website“), eine Mindestzeit zum Ausfüllen und
 * Limits je Absender (je Minute und je Stunde). Gegen eine Flut (auch von vielen Absendern): Limits je Formular und
 * insgesamt je Stunde und höchstens 5000 gespeicherte Einsendungen. Was nach Werbung aussieht (viele Links), wird
 * gespeichert, aber nicht gemailt – und zählt nicht für die Limits je Formular und insgesamt. Dafür hat es einen eigenen,
 * kleinen Vorrat (500): Werbung verdrängt nie echte Einsendungen.
 * Antworten an Besucher: Deutsch, wenn `lang` Deutsch ist (ohne `lang`: die Standardsprache), sonst Englisch.
 *
 * Ausgeliefert wird das Element wie bis Version 1.x: `fields`, `submitLabel` und `success` stehen oben in den Daten des
 * Elements (übernommen aus dem gewählten, veröffentlichten Formular) – Frontends müssen nichts ändern. Daneben steht
 * `form`, das Formular selbst.
 */
const FIELD_KINDS = [
  { value: 'text', label: 'Einzeilig' },
  { value: 'email', label: 'E-Mail-Adresse' },
  { value: 'tel', label: 'Telefonnummer' },
  { value: 'textarea', label: 'Mehrzeilig' },
  { value: 'checkbox', label: 'Kästchen zum Ankreuzen (z. B. Einwilligung)' },
];
const MAX = { text: 300, email: 200, tel: 60, textarea: 5000 } as const;
const DEFAULT_KEEP_DAYS = 180;
/** Höchstens so viele Adressen bekommen eine Mail je Einsendung */
const MAX_RECIPIENTS = 5;
/** Wie die Prüfung von `ctx.mail` im Kern: Was hier durchgeht, nimmt `ctx.mail.send` als Adresse an */
const MAIL_ADDRESS = /^(?:[A-Za-z0-9_'+\-]+\.)*[A-Za-z0-9_'+\-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$/;
const isMailAddress = (s: string) => s.length <= 200 && MAIL_ADDRESS.test(s);
/** Hierhin führen Mails und das Widget: gleich zu den Einsendungen */
const SUBMISSIONS = '/ext/forms/einsendungen?tab=einsendungen';
/** So viele Formulare passen in den Baustein „Benachrichtigung per Mail“ (Grenze für Felder eines Bausteins) */
const MAX_RECIPIENT_FIELDS = 100;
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
const LIMITS = { perFormHour: 100, allHour: 500, keep: 5000, floodDay: 200, keepSpam: 500, perVisitorMinute: 6, perVisitorHour: 20 } as const;
/** So viele Einsendungen zeigt eine Seite der Liste */
const PAGE_SIZE = 50;
/** Sieht nach Werbung aus: Links als HTML oder BBCode – oder drei und mehr Links in einer Einsendung */
const LINK = /\bhttps?:\/\/|\bwww\./gi;
const LINK_MARKUP = /<a\s|\[url[=\]]|\[link[=\]]/i;

/** Aufbau eines Formulars (Datensatz-Typ – steht nicht unter „Datensätze“, sondern im eigenen Bereich) */
const FORM_FIELDS: FieldDef[] = [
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

interface FormField {
  label: string;
  type: string;
  required: boolean;
}
/** Was beim Absenden zählt: das veröffentlichte Formular (oder die Felder eines alten Elements) */
interface Form {
  id: number | null;
  name: string;
  fields: FormField[];
  success: string;
}
interface Entry {
  label: string;
  value: string;
}
/** Für die Mail: mit der Art des Felds, damit Kästchen in der Sprache der Mail „Ja“/„Nein“ heißen */
interface MailEntry extends Entry {
  type: string;
}

const shorten = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const parse = (json: string | null | undefined): Record<string, unknown> => {
  try {
    const v: unknown = json ? JSON.parse(json) : {};
    return isObject(v) ? v : {};
  } catch {
    return {};
  }
};
/** Felder aus gespeicherten Daten – nur, was die Prüfung beim Absenden kennt (`withUid`: mit der ID des Eintrags) */
const cleanFields = (raw: unknown, withUid = false): (FormField & { _uid?: string })[] =>
  (Array.isArray(raw) ? raw : [])
    .filter(isObject)
    .map((f) => ({
      ...(withUid && typeof f._uid === 'string' ? { _uid: f._uid } : {}),
      label: String(f.label ?? '').slice(0, 120),
      type: FIELD_KINDS.some((k) => k.value === f.type) ? String(f.type) : 'text',
      required: f.required === true,
    }));

export default defineExtension({
  name: 'forms',
  title: 'Formulare',
  version: '2.1.0',
  description: 'Formulare (Kontakt, Anfrage …) im Backend anlegen und mit dem Element „Formular“ auf Seiten einbinden. Einsendungen landen im Backend unter „Formulare“ – mit Spam-Schutz, Aufbewahrungsfrist und optionaler Benachrichtigung.',
  author: 'Elysium CMS',
  settings: [
    {
      key: 'notifyUrl',
      label: 'Bei jeder Einsendung benachrichtigen (Adresse)',
      type: 'text',
      // Geheim: Solche Adressen tragen oft den Schlüssel des Dienstes in sich
      secret: true,
      placeholder: 'https://hooks.example.com/…',
      help: 'Optional: Elysium CMS schickt jede Einsendung als JSON an diese Adresse – z. B. an einen Dienst, der daraus eine E-Mail oder Chat-Nachricht macht.',
    },
    {
      key: 'notifyEmail',
      label: 'Einsendungen per E-Mail an',
      type: 'text',
      placeholder: 'info@example.com, team@example.com',
      help: 'Optional: eine oder mehrere Adressen, durch Komma getrennt (höchstens 5). Gilt für alle Formulare ohne eigene Adressen. Braucht den eingerichteten Mail-Versand (Einstellungen → E-Mail).',
    },
    { key: 'keepDays', label: 'Einsendungen aufbewahren (Tage)', type: 'number', min: 1, max: 3650, placeholder: String(DEFAULT_KEEP_DAYS), help: 'Ältere Einsendungen werden von selbst gelöscht. Ohne Angabe: 180 Tage.' },
    {
      key: 'acceptWithoutToken',
      label: 'Einsendungen ohne API-Token annehmen',
      type: 'boolean',
      help: 'Nur wichtig, wenn die Auslieferung nicht öffentlich ist (Einstellungen → Auslieferung): Dann nehmen Formulare nur Einsendungen an, die mit einem API-Token kommen – etwa über den Server deiner Website. Schicken Besucher direkt aus dem Browser ab, schalte das ein.',
    },
  ],
  setup(ctx) {
    const readObject = (json: string | null | undefined): Record<string, unknown> => {
      try {
        const value: unknown = JSON.parse(json ?? '');
        return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
      } catch {
        return {};
      }
    };
    /** Ist die Auslieferung nicht öffentlich? */
    const deliveryPrivate = () => {
      const row = ctx.db.prepare("SELECT value FROM settings WHERE key = 'site'").get() as { value: string } | undefined;
      return readObject(row?.value).deliveryPublic === false;
    };
    // Gab es die Tabelle schon (Update einer bestehenden Installation) – oder entsteht sie gerade neu?
    const existed = !!ctx.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'ext_forms_submissions'").get();
    ctx.db.exec(`
      CREATE TABLE IF NOT EXISTS ext_forms_submissions (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        element_id INTEGER NOT NULL,
        page_id    INTEGER NOT NULL,
        page_title TEXT NOT NULL,
        data       TEXT NOT NULL,
        is_read    INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
    `);
    // Seit 2.0: zu welchem Formular eine Einsendung gehört (der Name, wie er beim Absenden hieß)
    const columns = (ctx.db.prepare("SELECT name FROM pragma_table_info('ext_forms_submissions')").all() as { name: string }[]).map((c) => c.name);
    if (!columns.includes('form_id')) ctx.db.exec('ALTER TABLE ext_forms_submissions ADD COLUMN form_id INTEGER');
    if (!columns.includes('form_name')) ctx.db.exec("ALTER TABLE ext_forms_submissions ADD COLUMN form_name TEXT NOT NULL DEFAULT ''");
    // Seit 2.1: Spamverdacht (gespeichert, aber nicht gemailt) – und schnelles Zählen für die Limits je Stunde
    if (!columns.includes('spam')) {
      ctx.db.transaction(() => {
        // Update von einer Fassung vor 2.1 (bis Elysium CMS 0.8): Damals nahmen Formulare Einsendungen aus dem Browser
        // auch ohne API-Token an, wenn die Auslieferung nicht öffentlich ist. Das bleibt so – sonst kämen nach dem Update
        // auf solchen Websites keine Nachrichten mehr an. Die strengere Einstellung schaltet der Betreiber selbst ein
        // (Hinweis im Bereich „Formulare“). Neue Installationen bekommen gleich die strenge Voreinstellung.
        if (existed) {
          if (deliveryPrivate()) {
            const row = ctx.db.prepare('SELECT settings FROM extensions WHERE name = ?').get(ctx.name) as { settings: string } | undefined;
            const current = readObject(row?.settings);
            if (row && current.acceptWithoutToken == null) {
              ctx.db.prepare('UPDATE extensions SET settings = ? WHERE name = ?').run(JSON.stringify({ ...current, acceptWithoutToken: true }), ctx.name);
            }
            ctx.log.info('Formulare: Die Auslieferung ist nicht öffentlich – Einsendungen ohne API-Token werden wie bisher angenommen (Einstellungen der Extension).');
          }
        }
        ctx.db.exec('ALTER TABLE ext_forms_submissions ADD COLUMN spam INTEGER NOT NULL DEFAULT 0');
      })();
    }
    ctx.db.exec('CREATE INDEX IF NOT EXISTS ext_forms_submissions_created ON ext_forms_submissions (created_at)');
    // Eigene Empfänger je Formular – nicht am Formular selbst, damit nur pflegt, wer Einsendungen sehen darf
    ctx.db.exec('CREATE TABLE IF NOT EXISTS ext_forms_recipients (form_id INTEGER PRIMARY KEY, emails TEXT NOT NULL)');

    const settings = () => ctx.settings<{ notifyUrl?: string; notifyEmail?: string; keepDays?: number; acceptWithoutToken?: boolean }>();
    const keepDays = () => Math.min(Math.max(Math.round(Number(settings().keepDays) || DEFAULT_KEEP_DAYS), 1), 3650);
    const permission = ctx.registerPermission('view', 'Formular-Einsendungen ansehen und löschen');

    ctx.registerRecordType({
      key: FORM_TYPE,
      name: 'Formular',
      description: 'Ein Formular mit seinen Feldern – auf Seiten eingebunden mit dem Element „Formular“.',
      icon: 'Envelope',
      // Formulare stehen im eigenen Bereich „Formulare“ – nicht zusätzlich unter „Datensätze“
      menu: false,
      // Nach außen nur über Seiten (im Element „Formular“) – keine öffentliche Liste aller Formulare, keine Suche
      delivery: 'pages',
      fields: FORM_FIELDS,
    });
    ctx.registerContentType({
      key: ELEMENT_TYPE,
      name: 'Formular',
      description: 'Kontakt- oder Anfrageformular auf der Seite. Das Formular selbst legst du unter „Formulare“ an – dort stehen auch die Einsendungen.',
      icon: 'Envelope',
      group: 'Marketing',
      fields: [
        { key: 'headline', label: 'Überschrift', type: 'text', maxLength: 120 },
        // bis 0.9: „intro“ als einfacher Text – wird umgestellt und für ältere Websites weiter als Text ausgeliefert
        { key: 'text', label: 'Einleitung', type: 'richtext' },
        { key: 'form', label: 'Formular', type: 'record', recordType: FORM_TYPE, required: true, help: 'Formulare legst du unter „Formulare“ an. Ein Formular kann auf mehreren Seiten stehen.' },
      ],
    });

    /**
     * Formulare aus Version 1.x umstellen (Felder im Element → eigenes Formular) – beim Start und, falls die Extension
     * erst später eingeschaltet wird, beim ersten Gebrauch. Fehler halten nichts auf: alte Elemente nehmen weiter an.
     */
    let converted = false;
    /** Einleitungen aus 0.9 (einfacher Text) in Richtext umstellen – `pageId`: nur auf dieser Seite */
    function introsConverted(pageId?: number) {
      try {
        const count = convertIntros(ctx, pageId === undefined ? {} : { pageId });
        if (count && pageId === undefined) ctx.log.info({ count }, 'Formulare: Einleitungen in Richtext umgestellt');
      } catch (err) {
        ctx.log.warn({ err, pageId }, 'Formulare: Einleitungen ließen sich nicht umstellen – sie werden weiter ausgeliefert');
      }
    }
    function ensureConverted() {
      if (converted) return;
      converted = true;
      introsConverted();
      try {
        const { converted: count, failed } = convertForms(ctx);
        if (count) ctx.log.info({ count }, 'Formulare: bestehende Formulare in den Bereich „Formulare“ übernommen');
        if (failed) ctx.log.warn({ failed }, 'Formulare: Einige Formulare ließen sich nicht umstellen – sie funktionieren weiter wie bisher');
      } catch (err) {
        ctx.log.warn({ err }, 'Formulare: Umstellung bestehender Formulare fehlgeschlagen – sie funktionieren weiter wie bisher');
      }
    }
    // Nur, wenn die Extension eingeschaltet ist (sonst gibt es den Typ für die Formulare nicht)
    try {
      if (ctx.content.contentTypes.list().some((t) => t.key === FORM_TYPE)) ensureConverted();
    } catch (err) {
      ctx.log.warn({ err }, 'Formulare: Umstellung bestehender Formulare fehlgeschlagen – sie funktionieren weiter wie bisher');
    }
    // Eine ältere Fassung einer Seite (Versionen, Papierkorb, Import) kann alte Formulare zurückbringen
    ctx.on('page:afterPublish', ({ page }) => {
      introsConverted(page.id);
      try {
        convertForms(ctx, { pageId: page.id });
      } catch (err) {
        ctx.log.warn({ err, pageId: page.id }, 'Formulare: Formular auf dieser Seite ließ sich nicht umstellen');
      }
    });

    // Seiten, die zurückkommen (Papierkorb, auch mit Unterseiten), können noch alte Formulare enthalten
    ctx.on('page:afterCreate', () => {
      introsConverted();
      try {
        convertForms(ctx);
      } catch (err) {
        ctx.log.warn({ err }, 'Formulare: Umstellung nach dem Anlegen einer Seite fehlgeschlagen');
      }
    });
    // Eine wiederhergestellte Version kann Einleitungen aus 0.9 zurückbringen
    ctx.on('page:afterUpdate', ({ page }) => introsConverted(page.id));
    // Wer noch „intro“ speichert (während des Updates offener Tab, eigene Programme), verliert den Text nicht
    ctx.before('element:input', ({ type, data }) => convertElementData(type, data) ?? undefined);
    // Exportdateien aus Version 1.x: Formulare werden beim Import zu Einträgen im Bereich „Formulare“
    ctx.transform('import:bundle', (bundle) => {
      try {
        bundle = convertIntroBundle(bundle);
      } catch (err) {
        ctx.log.warn({ err }, 'Formulare: Einleitungen aus der Exportdatei ließen sich nicht umstellen');
      }
      try {
        return convertBundle(ctx, bundle);
      } catch (err) {
        ctx.log.warn({ err }, 'Formulare: Formulare aus der Exportdatei ließen sich nicht umstellen');
        return bundle;
      }
    });

    const defaultLang = () => ctx.content.translations.languages()[0]?.code ?? 'de';
    /**
     * Gespeicherte Daten eines Elements, wie die Auslieferung sie nimmt: veröffentlichte Fassung (Vorschau: Arbeitsstand),
     * in der Sprache `lang` (ohne Übersetzung das Original) und bei globalen Blöcken die des Blocks. `hidden` und
     * `settings` gehören zum Element selbst.
     */
    function storedElement(pageId: number, elementId: number, opts: { preview: boolean; lang?: string }) {
      const lang = opts.lang && opts.lang !== defaultLang() ? opts.lang : null;
      let data: Record<string, unknown>;
      let settings: Record<string, unknown>;
      let hidden: boolean;
      let translated: unknown = null;
      if (opts.preview) {
        const row = ctx.db.prepare('SELECT data, settings, hidden FROM content_elements WHERE id = ? AND page_id = ?').get(elementId, pageId) as { data: string; settings: string; hidden: number } | undefined;
        if (!row) return null;
        data = parse(row.data);
        settings = parse(row.settings);
        hidden = !!row.hidden;
        const tr = lang ? (ctx.db.prepare('SELECT data FROM element_translations WHERE element_id = ? AND lang = ?').get(elementId, lang) as { data: string } | undefined) : undefined;
        if (tr) translated = parse(tr.data);
      } else {
        const v = ctx.db.prepare('SELECT v.snapshot FROM pages p JOIN page_versions v ON v.id = p.live_version_id WHERE p.id = ?').get(pageId) as { snapshot: string } | undefined;
        const elements = parse(v?.snapshot).elements;
        const live = (Array.isArray(elements) ? elements : []).find((e): e is Record<string, unknown> => isObject(e) && e.id === elementId);
        if (!live) return null;
        data = isObject(live.data) ? live.data : {};
        settings = isObject(live.settings) ? live.settings : {};
        hidden = live.hidden === true;
        // Wie in der Auslieferung: Übersetzte Texte gibt es erst mit veröffentlichter Übersetzung der Seite
        if (lang && isObject(live.translations) && ctx.content.translations.page(pageId, lang)?.status === 'published') translated = live.translations[lang];
      }
      // Globaler Block: Inhalt (und Übersetzungen) kommen vom Block – wie in der Auslieferung
      const blockId = Number(settings.blockId);
      const block = blockId > 0 ? (ctx.db.prepare('SELECT data, translations FROM blocks WHERE id = ?').get(blockId) as { data: string; translations: string } | undefined) : undefined;
      if (block) {
        data = parse(block.data);
        translated = lang ? parse(block.translations)[lang] : null;
      }
      return { data: isObject(translated) ? translated : data, settings, hidden };
    }

    // Auslieferung wie bis 1.x: Felder, Knopf und Meldung des gewählten Formulars oben im Element
    ctx.transform('delivery:page', (page, { preview }) => {
      ensureConverted();
      for (const el of page.elements) {
        // Formulare in den Feldern anderer Elemente (z. B. in Spalten): nur die Einleitung, wie unten
        const nested = nestedForms(el.data);
        if (nested.length) {
          const isOpen = (f: Record<string, unknown>) => isObject(f.data) && (f.data.text === null || f.data.text === undefined);
          const raw = nested.some(isOpen) ? nestedForms(storedElement(page.id, el.id, { preview, lang: page.lang })?.data) : [];
          for (const f of nested) {
            const data = f.data as Record<string, unknown>;
            const old = isOpen(f) && typeof f.id === 'string' ? convertIntroData(raw.find((r) => r._uid === f.id)?.data) : null;
            if (old) data.text = old.text;
            data.intro = introPlain(data.text);
          }
        }
        if (el.type !== ELEMENT_TYPE) continue;
        const form = isObject(el.data.form) && isObject(el.data.form.data) ? el.data.form.data : null;
        // Ohne gewähltes Formular: Steht das Element noch in der Form von 1.x da (Umstellung gescheitert oder noch nicht
        // gelaufen), gelten seine eigenen Felder – so wie beim Absenden
        const stored = form ? null : storedElement(page.id, el.id, { preview, lang: page.lang });
        const legacy = stored && isLegacy(stored.data) ? stored.data : null;
        const source = form ?? legacy;
        el.data.fields = legacy ? cleanFields(legacy.fields, true) : Array.isArray(source?.fields) ? source.fields : [];
        el.data.submitLabel = typeof source?.submitLabel === 'string' ? source.submitLabel : null;
        el.data.success = typeof source?.success === 'string' ? source.success : null;
        // Einleitung: Veröffentlicht vor 0.9.1 steht sie noch als einfacher Text da – und Websites aus 0.9 lesen „intro“
        if (el.data.text === null || el.data.text === undefined) {
          const raw = (stored ?? storedElement(page.id, el.id, { preview, lang: page.lang }))?.data;
          const old = convertIntroData(raw);
          if (old) el.data.text = old.text;
        }
        el.data.intro = introPlain(el.data.text);
      }
      return page;
    });

    /**
     * Darf diese Person die Einsendungen dieser Seite sehen und bearbeiten? Mit Seitenbereichen nur die der eigenen
     * Seiten; Einsendungen gelöschter Seiten sieht nur, wer überall arbeiten darf.
     */
    const mine = (user: { pageAllowed(pageId: number | null): boolean }, pageId: number) =>
      user.pageAllowed(null) || (!!ctx.content.pages.get(pageId) && user.pageAllowed(pageId));
    /** Einsendungen ansehen und bearbeiten: nur mit dem eigenen Recht (den Bereich sehen auch die, die Formulare pflegen) */
    const assertReader = (user: { can(p: string): boolean }) => {
      if (!user.can(permission)) throw ctx.reject('Für Einsendungen fehlt dir das Recht „Formular-Einsendungen ansehen und löschen“.');
    };
    function ownRow(user: { pageAllowed(pageId: number | null): boolean }, row: unknown): number {
      const found = ctx.db.prepare('SELECT id, page_id FROM ext_forms_submissions WHERE id = ?').get(Number(row)) as { id: number; page_id: number } | undefined;
      if (!found || !mine(user, found.page_id)) throw ctx.reject('Diese Einsendung gibt es nicht (mehr).');
      return found.id;
    }

    /**
     * Das Formular eines Elements – nur wenn es das Element gibt, es sichtbar ist, seine Seite veröffentlicht und das
     * gewählte Formular veröffentlicht. Maßgeblich ist immer der veröffentlichte Stand (von Seite und Formular).
     * Ohne `lang` gilt das Formular der Standardsprache (wie bis 1.x); mit `lang` das der veröffentlichten Übersetzung
     * – dort kann ein anderes Formular gewählt sein. Unbekannte Sprache oder keine Übersetzung: Standardsprache.
     * Bei globalen Blöcken zählt das Formular des Blocks – wie in der Auslieferung.
     */
    function formOf(elementId: number, lang?: string): { pageId: number; pageTitle: string; form: Form } | null {
      ensureConverted();
      const row = ctx.db.prepare('SELECT page_id, type_key, hidden FROM content_elements WHERE id = ?').get(elementId) as { page_id: number; type_key: string; hidden: number } | undefined;
      if (!row || row.type_key !== ELEMENT_TYPE || row.hidden) return null;
      const page = ctx.content.pages.get(row.page_id);
      // öffentlich heißt: veröffentlicht, im Zeitfenster – und alle übergeordneten Seiten auch
      if (!page || page.status !== 'published' || !ctx.content.elements.isPublic(page.id)) return null;
      // Maßgeblich ist die veröffentlichte Fassung: Ein Formular, das erst im Entwurf steht, nimmt noch nichts an.
      // Mit Sprache: die veröffentlichte Übersetzung (dort kann ein anderes Formular gewählt sein), sonst das Original.
      const known = !!lang && ctx.content.translations.languages().some((l) => l.code === lang);
      const live = storedElement(page.id, elementId, { preview: false, lang: known ? lang : undefined });
      if (!live || live.hidden) return null;
      // Zeitfenster des Elements
      const { visibleFrom, visibleUntil } = live.settings as { visibleFrom?: string; visibleUntil?: string };
      if ((visibleFrom && Date.parse(visibleFrom) > Date.now()) || (visibleUntil && Date.parse(visibleUntil) < Date.now())) return null;
      const data = live.data;
      let form: Form;
      if (data.form !== undefined) {
        // Das gewählte Formular – nur veröffentlicht, nie der Arbeitsstand
        const rec = typeof data.form === 'number' ? ctx.content.records.published(data.form) : null;
        if (!rec || rec.type !== FORM_TYPE) return null;
        form = { id: rec.id, name: str(rec.data.name).trim() || 'Formular', fields: cleanFields(rec.data.fields), success: str(rec.data.success) };
      } else {
        // Element aus Version 1.x, das die Umstellung nicht erfasst hat: Es nimmt weiter mit seinen eigenen Feldern an
        form = { id: null, name: str(data.headline).trim() || 'Formular', fields: cleanFields(data.fields), success: str(data.success) };
      }
      return form.fields.length ? { pageId: page.id, pageTitle: page.title, form } : null;
    }

    async function notify(entry: { id: number; form: string; page: string; fields: Entry[]; spam: boolean }) {
      const url = settings().notifyUrl?.trim();
      if (!url || !/^https?:\/\//i.test(url)) return;
      try {
        // ctx.post statt fetch: Die Adresse stellt jemand im Backend ein – sie darf nicht ins interne Netz zeigen
        await ctx.post(url, { event: 'form:submitted', sentAt: new Date().toISOString(), data: entry }, { headers: { 'user-agent': 'Elysium-CMS-Formulare/2' } });
      } catch (err) {
        ctx.log.warn({ err }, 'Formulare: Benachrichtigung konnte nicht zugestellt werden');
      }
    }

    /** Adressen aus einer Liste wie „a@x.de, b@x.de“: gültig, ohne doppelte, höchstens 5 */
    function addresses(raw: unknown, warn = false): string[] {
      const list: string[] = [];
      // Mit Komma gedacht – Strichpunkt, Leerzeichen und Zeilenumbruch trennen genauso
      for (const part of String(raw ?? '').split(/[,;\s]+/)) {
        const address = part.trim();
        if (!address) continue;
        if (!isMailAddress(address)) {
          if (warn) ctx.log.warn({ address: address.slice(0, 200) }, 'Formulare: ungültige Adresse für die Mail übersprungen');
          continue;
        }
        if (!list.some((a) => a.toLowerCase() === address.toLowerCase())) list.push(address);
        if (list.length === MAX_RECIPIENTS) break;
      }
      return list;
    }
    /** Eigene Empfänger der Formulare (Formular-ID → gespeicherte Adressen) – ohne die gelöschter Formulare */
    function ownRecipients(): Map<number, string> {
      // Weg, wenn das Formular weder existiert noch im Papierkorb liegt (aus dem es zurückkommen kann)
      const gone = ctx.db.prepare('SELECT form_id FROM ext_forms_recipients WHERE form_id NOT IN (SELECT id FROM records WHERE type_key = ?)').all(FORM_TYPE) as { form_id: number }[];
      if (gone.length) {
        const trashed = new Set(
          (ctx.db.prepare("SELECT payload FROM trash WHERE kind = 'record'").all() as { payload: string }[]).map((t) => (readObject(t.payload).row as { id?: unknown } | undefined)?.id),
        );
        const remove = ctx.db.prepare('DELETE FROM ext_forms_recipients WHERE form_id = ?');
        for (const { form_id } of gone) if (!trashed.has(form_id)) remove.run(form_id);
      }
      return new Map((ctx.db.prepare('SELECT form_id, emails FROM ext_forms_recipients').all() as { form_id: number; emails: string }[]).map((r) => [r.form_id, r.emails]));
    }
    /** Empfänger: die eigenen Adressen des Formulars, wenn es gültige hat – sonst die aus den Einstellungen */
    const recipients = (form: Form | null, warn = false) => {
      const row = form?.id ? (ctx.db.prepare('SELECT emails FROM ext_forms_recipients WHERE form_id = ?').get(form.id) as { emails: string } | undefined) : undefined;
      const own = row ? addresses(row.emails, warn) : [];
      return own.length ? own : addresses(settings().notifyEmail, warn);
    };
    /** Empfänger pflegen: nur mit dem Recht für Einsendungen und für den ganzen Seitenbaum (sie bekommen alle Einsendungen) */
    const mayEditRecipients = (user: { can(p: string): boolean; pageAllowed(pageId: number | null): boolean }) => user.can(permission) && user.pageAllowed(null);

    /** Einsendung per Mail – je Sprache der Empfänger eine Mail. Fehler landen im Protokoll, die Einsendung bleibt. */
    async function mailOut(form: Form, page: string, fields: MailEntry[]) {
      try {
        const to = recipients(form, true);
        if (!to.length || !ctx.mail.available()) return;
        const groups = new Map<MailLang, string[]>();
        for (const address of to) {
          const lang = ctx.mail.lang(address);
          groups.set(lang, [...(groups.get(lang) ?? []), address]);
        }
        // Antworten gehen an die Person, die das Formular abgeschickt hat – nur mit einer einwandfreien Adresse
        const sender = fields.find((f) => f.type === 'email')?.value ?? '';
        const replyTo = isMailAddress(sender) ? sender : undefined;
        const url = ctx.mail.adminUrl(SUBMISSIONS);
        for (const [lang, group] of groups) {
          const lines = fields.map((f) => `${f.label}: ${f.type === 'checkbox' ? formMailText(lang, f.value === 'Ja' ? 'yes' : 'no') : f.value || '–'}`);
          const vars = { page, form: form.name };
          try {
            await ctx.mail.send({
              to: group,
              subject: formMailText(lang, 'subject', vars),
              text: `${formMailText(lang, 'intro', vars)}\n\n${lines.join('\n')}`,
              lang,
              ...(replyTo ? { replyTo } : {}),
              ...(url ? { link: { url, label: formMailText(lang, 'open') } } : {}),
            });
          } catch (err) {
            ctx.log.warn({ err }, 'Formulare: Mail zur Einsendung konnte nicht gesendet werden');
          }
        }
      } catch (err) {
        ctx.log.warn({ err }, 'Formulare: Mail zur Einsendung konnte nicht gesendet werden');
      }
    }

    /** Sieht die Einsendung nach Werbung aus? Dann wird sie gespeichert, aber nicht gemailt (das Mail-Limit bleibt für echte) */
    const looksLikeSpam = (entries: Entry[]) => {
      const text = entries.map((e) => e.value).join('\n');
      return LINK_MARKUP.test(text) || (text.match(LINK)?.length ?? 0) >= 3;
    };
    /**
     * Höchstens LIMITS.keep Einsendungen: Zuerst gibt der vollste Tag seine ältesten ab, solange er über LIMITS.floodDay
     * liegt – eine Flut verdrängt so nicht die Tage davor. Sonst fallen die ältesten weg.
     */
    const trimFlood = () => {
      const { c } = ctx.db.prepare('SELECT COUNT(*) AS c FROM ext_forms_submissions WHERE spam = 0').get() as { c: number };
      let over = c - LIMITS.keep;
      let removed = 0;
      while (over > 0) {
        const day = ctx.db
          .prepare('SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS c FROM ext_forms_submissions WHERE spam = 0 GROUP BY day HAVING c > ? ORDER BY c DESC, day LIMIT 1')
          .get(LIMITS.floodDay) as { day: string; c: number } | undefined;
        if (!day) break;
        const n = ctx.db
          .prepare('DELETE FROM ext_forms_submissions WHERE id IN (SELECT id FROM ext_forms_submissions WHERE spam = 0 AND substr(created_at, 1, 10) = ? ORDER BY id LIMIT ?)')
          .run(day.day, Math.min(over, day.c - LIMITS.floodDay)).changes;
        over -= n;
        removed += n;
      }
      return removed;
    };
    /** Die ältesten über `keep` hinaus löschen – Spamverdacht zählt getrennt (LIMITS.keepSpam) */
    const trimOne = (spam: 0 | 1, keep: number) =>
      ctx.db.prepare('DELETE FROM ext_forms_submissions WHERE id IN (SELECT id FROM ext_forms_submissions WHERE spam = ? ORDER BY id DESC LIMIT -1 OFFSET ?)').run(spam, keep).changes;
    const trim = () => trimFlood() + trimOne(0, LIMITS.keep) + trimOne(1, LIMITS.keepSpam);
    /** Meldungen an die eingestellte Adresse auch bei Spamverdacht – aber höchstens LIMITS.perFormHour in der Stunde */
    const spamFlood = () =>
      (ctx.db.prepare('SELECT COUNT(*) AS c FROM ext_forms_submissions WHERE created_at >= ? AND spam = 1').get(new Date(Date.now() - 3_600_000).toISOString()) as { c: number }).c > LIMITS.perFormHour;
    /** Ist für dieses Formular (oder für alle zusammen) die Grenze dieser Stunde erreicht? Spamverdacht zählt nicht mit. */
    function flooded(elementId: number, form: Form): boolean {
      const since = new Date(Date.now() - 3_600_000).toISOString();
      const all = ctx.db.prepare('SELECT COUNT(*) AS c FROM ext_forms_submissions WHERE created_at >= ? AND spam = 0').get(since) as { c: number };
      if (all.c >= LIMITS.allHour) return true;
      const own = (
        form.id !== null
          ? ctx.db.prepare('SELECT COUNT(*) AS c FROM ext_forms_submissions WHERE created_at >= ? AND spam = 0 AND form_id = ?').get(since, form.id)
          : ctx.db.prepare('SELECT COUNT(*) AS c FROM ext_forms_submissions WHERE created_at >= ? AND spam = 0 AND form_id IS NULL AND element_id = ?').get(since, elementId)
      ) as { c: number };
      return own.c >= LIMITS.perFormHour;
    }
    /** Höchstens einmal in der Stunde ins Protokoll – eine Flut soll nicht auch noch das Protokoll füllen */
    const warnedAt = new Map<string, number>();
    const warnOnce = (key: string, msg: string) => {
      if (Date.now() - (warnedAt.get(key) ?? 0) < 3_600_000) return;
      warnedAt.set(key, Date.now());
      ctx.log.warn(msg);
    };

    ctx.routes((app, helpers) => {
      // Limit je Absender – selbst gezählt (statt über die Einstellung der Route), damit die Antwort die Sprache der Seite spricht
      const perVisitor = app.createRateLimit({ max: LIMITS.perVisitorMinute, timeWindow: '1 minute' });
      // Je Absender und Stunde: zählt nur, was tatsächlich gespeichert würde (nicht Fehlversuche, nicht die Flut-Grenze)
      const perVisitorHour = app.createRateLimit({ max: LIMITS.perVisitorHour, timeWindow: '1 hour' });
      // Öffentlich – deshalb mit Limit je Absender und engen Grenzen für die Größe
      app.post('/submit/:id', { bodyLimit: 64 * 1024 }, async (req, reply) => {
        const elementId = Number((req.params as { id?: string }).id);
        const body = (req.body && typeof req.body === 'object' ? req.body : {}) as { values?: unknown; website?: unknown; elapsedMs?: unknown; lang?: unknown };
        // `lang`: Sprache der Seite, auf der das Formular steht – nimmt dann das Formular dieser Übersetzung
        const lang = typeof body.lang === 'string' ? body.lang.slice(0, 10) : undefined;
        // Antworten: Deutsch auf deutschen Seiten, sonst Englisch; ohne Angabe zählt die Standardsprache der Website
        const answerLang = visitorLang(lang ?? defaultLang());
        const say = (key: Parameters<typeof visitorText>[1], vars?: Record<string, string | number>) => visitorText(answerLang, key, vars);

        const limit = await perVisitor(req);
        if (!limit.isAllowed && limit.isExceeded) {
          return reply.code(429).header('Retry-After', String(limit.ttlInSeconds)).send({ error: 'RATE_LIMITED', message: say('perVisitor') });
        }
        // Auslieferung nicht öffentlich: nur mit API-Token – außer, es ist ausdrücklich erlaubt
        if (!helpers.deliveryAccess(req) && settings().acceptWithoutToken !== true) {
          warnOnce('token', 'Formulare: Einsendung ohne API-Token abgelehnt – die Auslieferung ist nicht öffentlich. Erlauben lässt es sich in den Einstellungen der Extension („Einsendungen ohne API-Token annehmen“).');
          return reply.code(401).send({ error: 'TOKEN_REQUIRED', message: say('tokenRequired') });
        }
        const found = Number.isInteger(elementId) && elementId > 0 ? formOf(elementId, lang) : null;
        if (!found) return reply.code(404).send({ error: 'NOT_FOUND', message: say('notFound') });
        const { form } = found;

        const success = { ok: true, message: form.success || say('thanks') };
        // Automaten füllen das unsichtbare Feld aus oder schicken sofort ab: freundlich antworten, nichts speichern
        if (typeof body.website === 'string' && body.website.trim() !== '') return success;
        // Ohne Zeitangabe deutlich ablehnen (kein stilles Verwerfen): Ein Frontend, das sie vergisst, soll das merken
        if (typeof body.elapsedMs !== 'number') return reply.code(400).send({ error: 'BAD_REQUEST', message: say('elapsed') });
        if (body.elapsedMs < 1500) return success;

        const values = Array.isArray(body.values) ? body.values : [];
        const errors: Record<number, string> = {};
        const fields: MailEntry[] = [];
        form.fields.forEach((field, i) => {
          const raw = values[i];
          if (field.type === 'checkbox') {
            const checked = raw === true || raw === 'true' || raw === 'on';
            if (field.required && !checked) errors[i] = say('tick');
            fields.push({ label: field.label, value: checked ? 'Ja' : 'Nein', type: field.type });
            return;
          }
          const value = (typeof raw === 'string' ? raw : '').replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim();
          const max = MAX[field.type as keyof typeof MAX] ?? MAX.text;
          if (!value) {
            if (field.required) errors[i] = say('required');
          } else if (value.length > max) errors[i] = say('tooLong', { max });
          else if (field.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value)) errors[i] = say('email');
          fields.push({ label: field.label, value: field.type === 'textarea' ? value : value.replace(/\s+/g, ' '), type: field.type });
        });
        // Gespeichert (und an die Benachrichtigung geschickt) werden nur Bezeichnung und Wert – wie bisher
        const entries: Entry[] = fields.map(({ label, value }) => ({ label, value }));
        if (Object.keys(errors).length) return reply.code(422).send({ error: 'INVALID_FIELDS', message: say('invalid'), fields: errors });
        if (!entries.some((e) => e.value && e.value !== 'Nein')) return reply.code(422).send({ error: 'EMPTY', message: say('empty') });
        if (flooded(elementId, form)) {
          warnOnce('flood', 'Formulare: Sehr viele Einsendungen in der letzten Stunde – weitere werden für eine Weile abgelehnt.');
          return reply.code(429).header('Retry-After', '3600').send({ error: 'TOO_MANY_SUBMISSIONS', message: say('flood') });
        }
        const hourly = await perVisitorHour(req);
        if (!hourly.isAllowed && hourly.isExceeded) {
          return reply.code(429).header('Retry-After', String(hourly.ttlInSeconds)).send({ error: 'RATE_LIMITED', message: say('perVisitorHour') });
        }

        const spam = looksLikeSpam(entries);
        const id = ctx.db.transaction(() => {
          const res = ctx.db
            .prepare('INSERT INTO ext_forms_submissions (element_id, page_id, page_title, form_id, form_name, data, spam, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
            .run(elementId, found.pageId, found.pageTitle, form.id, form.name, JSON.stringify(entries), spam ? 1 : 0, new Date().toISOString());
          trim();
          return Number(res.lastInsertRowid);
        })();
        if (!spam || !spamFlood()) void notify({ id, form: form.name, page: found.pageTitle, fields: entries, spam });
        // Spamverdacht: keine Mail – sonst verbrauchte Werbung das Limit von 60 Mails in der Stunde
        if (!spam) void mailOut(form, found.pageTitle, fields);
        return success;
      });
    });

    // Aufbewahrungsfrist: täglich aufräumen (und nie mehr als LIMITS.keep behalten)
    const purge = () => ctx.db.prepare('DELETE FROM ext_forms_submissions WHERE created_at < ?').run(new Date(Date.now() - keepDays() * 86_400_000).toISOString()).changes + trim();
    ctx.schedule({ key: 'aufraeumen', label: 'Alte Einsendungen löschen', everyMinutes: 24 * 60, run: () => void purge() });

    interface Row {
      id: number;
      page_id: number;
      page_title: string;
      form_name: string;
      data: string;
      is_read: number;
      spam: number;
      created_at: string;
    }
    /**
     * Welche Einsendungen jemand sieht – als Bedingung für SQL: alle, oder mit Seitenbereichen nur die der eigenen
     * Seiten (Einsendungen gelöschter Seiten nur, wer überall arbeiten darf; wie `mine`).
     */
    function visible(user: { pageAllowed(pageId: number | null): boolean }): { where: string; params: number[] } {
      if (user.pageAllowed(null)) return { where: '1 = 1', params: [] };
      const ids = (ctx.db.prepare('SELECT DISTINCT page_id FROM ext_forms_submissions').all() as { page_id: number }[]).map((r) => r.page_id).filter((id) => mine(user, id));
      return ids.length ? { where: `page_id IN (${ids.map(() => '?').join(',')})`, params: ids } : { where: '0 = 1', params: [] };
    }
    /** Zahlen für Liste und Widget: alle, neue (ohne Spamverdacht), mit Spamverdacht */
    const counts = (scope: { where: string; params: number[] }) =>
      ctx.db
        .prepare(`SELECT COUNT(*) AS total, COALESCE(SUM(is_read = 0 AND spam = 0), 0) AS unread, COALESCE(SUM(spam = 1), 0) AS spam FROM ext_forms_submissions WHERE ${scope.where}`)
        .get(...scope.params) as { total: number; unread: number; spam: number };
    const stateOf = (r: Row) => (r.is_read ? 'gelesen' : r.spam ? 'Spamverdacht' : 'neu');
    /** Ist die Auslieferung nicht öffentlich und ohne Token nichts erlaubt? Dann kommen Einsendungen aus dem Browser nicht an */
    const tokenOnly = () => deliveryPrivate() && settings().acceptWithoutToken !== true;
    /** Nicht öffentlich, aber Einsendungen ohne Token erlaubt (etwa nach dem Update von 0.8): Es ginge strenger */
    const openForms = () => deliveryPrivate() && settings().acceptWithoutToken === true;
    const time = (iso: string) => new Date(iso).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    const entriesOf = (row: Row): Entry[] => {
      try {
        const list = JSON.parse(row.data) as unknown;
        return Array.isArray(list) ? list.filter((e): e is Entry => !!e && typeof e === 'object').map((e) => ({ label: str(e.label), value: str(e.value) })) : [];
      } catch {
        return [];
      }
    };
    /**
     * Für die Liste: von wem die Einsendung kommt. Gespeichert sind nur Bezeichnung und Wert – der Absender ist die
     * erste Angabe, die eine E-Mail-Adresse ist. Fragt ein Formular keine Adresse ab, steht dort der Name: die
     * Felder, die „Name“ heißen (auch Vor- und Nachname, in den gängigen Sprachen).
     */
    const NAME_LABEL = /name|nombre|nome\b|\bnom\b|naam|名前|姓名/i;
    const mailOf = (entries: Entry[]) => entries.find((e) => isMailAddress(e.value))?.value ?? '';
    const senderOf = (entries: Entry[]) => mailOf(entries) || nameOf(entries);
    const nameOf = (entries: Entry[]) =>
      shorten(
        entries
          .filter((e) => NAME_LABEL.test(e.label) && e.value && !isMailAddress(e.value) && e.value !== 'Ja' && e.value !== 'Nein')
          .slice(0, 2)
          .map((e) => e.value)
          .join(' '),
        120,
      );

    // Widget für die Übersicht: neue Einsendungen auf einen Blick
    ctx.registerDashboardWidget({
      key: 'einsendungen',
      title: 'Formular-Einsendungen',
      description: 'Wie viele neue Einsendungen es gibt – mit den letzten vier.',
      permission,
      view: ({ user }) => {
        const scope = visible(user);
        const { total, unread } = counts(scope);
        const rows = ctx.db.prepare(`SELECT * FROM ext_forms_submissions WHERE ${scope.where} ORDER BY id DESC LIMIT 4`).all(...scope.params) as Row[];
        return {
          blocks: [
            { type: 'stats', items: [{ label: 'Neu', value: unread }, { label: 'Gesamt', value: total }] },
            {
              type: 'table',
              // Nur, von wem und über welches Formular – was drinsteht, zeigt erst der Bereich „Formulare“
              columns: [{ key: 'from', label: 'Von' }, { key: 'form', label: 'Formular' }, { key: 'time', label: 'Eingang' }],
              rows: rows.map((r) => {
                const entries = entriesOf(r);
                return { id: r.id, from: senderOf(entries) || '–', form: r.form_name || '–', time: time(r.created_at) };
              }),
              empty: 'Noch keine Einsendungen.',
            },
          ],
          link: { label: 'Formulare', to: SUBMISSIONS },
        };
      },
    });

    const formName = (r: { title: string; data: Record<string, unknown> }) => str(r.data.name).trim() || r.title;
    /**
     * Wo steht welches Formular? Formular-ID → Seiten. Zählt der Arbeitsstand und die veröffentlichte Fassung jeder
     * Seite, jeweils auch in Übersetzungen (dort kann ein anderes gewählt sein) und über globale Blöcke.
     */
    function formUsage(): Map<number, Set<number>> {
      const used = new Map<number, Set<number>>();
      const add = (form: unknown, pageId: number) => {
        if (typeof form === 'number') used.set(form, (used.get(form) ?? new Set()).add(pageId));
      };
      // Globale Blöcke: Das Formular steht im Block, nicht im Element
      const globalBlocks = new Map(
        (ctx.db.prepare('SELECT id, data, translations FROM blocks WHERE type_key = ?').all(ELEMENT_TYPE) as { id: number; data: string; translations: string }[]).map((b) => [
          b.id,
          [parse(b.data).form, ...Object.values(parse(b.translations)).map((t) => (isObject(t) ? t.form : undefined))],
        ]),
      );
      /** Ein Element (Daten, Einstellungen, Übersetzungen) auf einer Seite */
      const visit = (pageId: number, data: unknown, settings: unknown, translations: unknown[]) => {
        const linked = isObject(settings) ? globalBlocks.get(Number(settings.blockId)) : undefined;
        if (linked) {
          for (const form of linked) add(form, pageId);
          return;
        }
        if (isObject(data)) add(data.form, pageId);
        for (const t of translations) if (isObject(t)) add(t.form, pageId);
      };
      const elements = ctx.db.prepare('SELECT id, page_id, data, settings FROM content_elements WHERE type_key = ?').all(ELEMENT_TYPE) as { id: number; page_id: number; data: string; settings: string }[];
      const translated = new Map<number, unknown[]>();
      if (elements.length) {
        const rows = ctx.db.prepare(`SELECT element_id, data FROM element_translations WHERE element_id IN (${elements.map(() => '?').join(',')})`).all(...elements.map((e) => e.id)) as { element_id: number; data: string }[];
        for (const r of rows) translated.set(r.element_id, [...(translated.get(r.element_id) ?? []), parse(r.data)]);
      }
      for (const e of elements) visit(e.page_id, parse(e.data), parse(e.settings), translated.get(e.id) ?? []);
      // Veröffentlichte Fassungen: Dort kann ein Formular noch stehen, das im Arbeitsstand schon entfernt ist
      const live = ctx.db
        .prepare(`SELECT p.id AS page_id, v.snapshot FROM pages p JOIN page_versions v ON v.id = p.live_version_id WHERE v.snapshot LIKE '%"type":"formular"%'`)
        .all() as { page_id: number; snapshot: string }[];
      for (const { page_id, snapshot } of live) {
        const list = parse(snapshot).elements;
        for (const e of Array.isArray(list) ? list.filter(isObject) : []) {
          if (e.type === ELEMENT_TYPE) visit(page_id, e.data, e.settings, isObject(e.translations) ? Object.values(e.translations) : []);
        }
      }
      return used;
    }
    /** Titel der Seiten, auf denen das Formular steht (für Meldungen) */
    const usedOn = (formId: number) =>
      [...(formUsage().get(formId) ?? [])]
        .map((id) => ctx.content.pages.get(id)?.title ?? '')
        .filter(Boolean)
        .sort((a, b) => a.localeCompare(b, 'de'));

    // Kein Formular verschwindet unter einer Seite weg: Löschen und Zurückziehen erst, wenn es nirgends mehr steht
    const assertUnused = (record: { id: number; type: string }) => {
      if (record.type !== FORM_TYPE) return;
      const pages = usedOn(record.id);
      if (pages.length) throw ctx.reject(`Dieses Formular steht noch auf: ${shorten(pages.join(', '), 300)}. Nimm es dort zuerst heraus.`);
    };
    ctx.before('record:beforeDelete', ({ record }) => assertUnused(record));
    ctx.before('record:beforeUnpublish', ({ record }) => assertUnused(record));

    // Eine Seite mit einem Formular, das noch nicht veröffentlicht ist, zeigte ein leeres Formular: vorher Bescheid geben
    ctx.before('page:beforePublish', ({ page }) => {
      const checked = new Set<number>();
      const check = (form: unknown) => {
        if (typeof form !== 'number' || checked.has(form)) return;
        checked.add(form);
        const rec = ctx.content.records.get(form);
        if (!rec || rec.type !== FORM_TYPE) throw ctx.reject('Ein Formular auf dieser Seite gibt es nicht mehr. Wähle im Element „Formular“ ein anderes aus.');
        if (rec.status !== 'published') throw ctx.reject(`Das Formular „${formName(rec)}“ ist noch nicht veröffentlicht. Veröffentliche es zuerst unter „Formulare“.`);
      };
      // Übersetzungen zählen nur, wenn die Übersetzung der Seite veröffentlicht ist
      const liveLangs = ctx.content.translations
        .languages()
        .slice(1)
        .map((l) => l.code)
        .filter((lang) => ctx.content.translations.page(page.id, lang)?.status === 'published');
      const translated = liveLangs.map((lang) => ctx.content.translations.elements(page.id, lang));
      for (const el of ctx.content.elements.forPage(page.id)) {
        if (el.type !== ELEMENT_TYPE || el.hidden) continue;
        const blockId = Number((el.settings as { blockId?: unknown }).blockId);
        const block = blockId > 0 ? (ctx.db.prepare('SELECT data, translations FROM blocks WHERE id = ?').get(blockId) as { data: string; translations: string } | undefined) : undefined;
        if (block) {
          check(parse(block.data).form);
          const tr = parse(block.translations);
          for (const lang of liveLangs) if (isObject(tr[lang])) check(tr[lang].form);
          continue;
        }
        check(el.data.form);
        for (const byElement of translated) {
          const data = byElement[el.id];
          if (isObject(data)) check(data.form);
        }
      }
    });



    /** Reiter „Formulare“: alle Formulare, wo sie stehen, und der Weg zu einem neuen */
    function formsTab(user: { can(p: string): boolean; pageAllowed(pageId: number | null): boolean }): ModuleBlock[] {
      const list = ctx.content.records.list(FORM_TYPE);
      const used = formUsage();
      /** Seiten, auf denen das Formular steht – Titel nur von Seiten im eigenen Bereich */
      const pagesText = (formId: number) => {
        const ids = [...(used.get(formId) ?? [])];
        const titles = ids
          .filter((id) => user.pageAllowed(id))
          .map((id) => ctx.content.pages.get(id)?.title ?? '')
          .filter(Boolean)
          .sort((a, b) => a.localeCompare(b, 'de'));
        const others = ids.length - titles.length;
        const rest = others ? `${others} ${others === 1 ? 'Seite in einem anderen Bereich' : 'Seiten in anderen Bereichen'}` : '';
        return [titles.join(', '), rest].filter(Boolean).join(' und ') || 'noch auf keiner Seite';
      };
      const state = (r: (typeof list)[number]) => (r.status !== 'published' ? 'Entwurf' : r.contentChanged ? 'Live · Änderungen offen' : 'Live');
      const blocks: ModuleBlock[] = [];
      if (user.can('records.edit')) blocks.push({ type: 'actions', items: [{ to: `/records/${FORM_TYPE}/new`, label: 'Neues Formular', primary: true }] });
      if (!list.length) {
        blocks.push({
          type: 'text',
          text: 'Noch keine Formulare. So kommt ein Formular auf die Website:\n1. Hier mit „Neues Formular“ anlegen – Name, Felder, Text des Knopfs – und veröffentlichen.\n2. Auf einer Seite das Element „Formular“ einfügen und dort dein Formular auswählen.\nEin Formular kann auf mehreren Seiten stehen. Was Besucher abschicken, steht unter „Einsendungen“.',
        });
        return blocks;
      }
      const table: ModuleBlock = {
        type: 'table',
        columns: [
          { key: 'name', label: 'Name' },
          { key: 'fields', label: 'Felder' },
          { key: 'pages', label: 'Verwendet auf' },
          { key: 'state', label: 'Stand' },
        ],
        rows: list
          .map((r) => ({ id: r.id, _to: `/records/${FORM_TYPE}/${r.id}`, name: formName(r), fields: Array.isArray(r.data.fields) ? r.data.fields.length : 0, pages: pagesText(r.id), state: state(r) }))
          .sort((a, b) => a.name.localeCompare(b.name, 'de')),
      };
      blocks.push(table);
      if (mayEditRecipients(user)) {
        const own = ownRecipients();
        const sorted = [...list].sort((a, b) => formName(a).localeCompare(formName(b), 'de')).slice(0, MAX_RECIPIENT_FIELDS);
        blocks.push({
          type: 'form',
          title: 'Benachrichtigung per Mail',
          action: 'empfaenger',
          submitLabel: 'Adressen speichern',
          fields: sorted.map((r) => ({
            key: `form${r.id}`,
            label: formName(r).slice(0, 100),
            type: 'text' as const,
            maxLength: 1000,
            placeholder: 'Leer: Adressen aus den Einstellungen der Extension',
          })),
          values: Object.fromEntries(sorted.map((r) => [`form${r.id}`, own.get(r.id) ?? ''])),
        });
      }
      return blocks;
    }

    /** Reiter „Einsendungen“: wie bis 1.x, dazu das Formular jeder Einsendung – seitenweise, die neuesten zuerst */
    function submissionsTab(user: { pageAllowed(pageId: number | null): boolean }, listPage: number): { blocks: ModuleBlock[]; unread: number } {
      const scope = visible(user);
      const { total, unread, spam } = counts(scope);
      const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
      const page = Math.min(Math.max(listPage, 1), pages);
      const rows = ctx.db.prepare(`SELECT * FROM ext_forms_submissions WHERE ${scope.where} ORDER BY id DESC LIMIT ? OFFSET ?`).all(...scope.params, PAGE_SIZE, (page - 1) * PAGE_SIZE) as Row[];
      const to = addresses(settings().notifyEmail);
      const perForm = [...ownRecipients().values()].filter((emails) => addresses(emails).length).length;
      const perFormHint = perForm ? `${perForm} ${perForm === 1 ? 'Formular schickt' : 'Formulare schicken'} an eigene Adressen (Reiter „Formulare“).` : '';
      // Was hier steht, muss stimmen – auch wenn nur einzelne Formulare eigene Adressen haben
      const mailed =
        (to.length || perForm) && !ctx.mail.available()
          ? [{ label: 'Benachrichtigung', value: 'Mail-Versand aus', hint: 'Adressen sind eingetragen, aber der Mail-Versand ist nicht eingerichtet oder ausgeschaltet (Einstellungen → E-Mail).' }]
          : to.length
            ? [{ label: 'Benachrichtigung', value: to.join(', '), ...(perFormHint ? { hint: perFormHint } : {}) }]
            : String(settings().notifyEmail ?? '').trim()
              ? // Adressen eingetragen, aber keine gültig: sonst ginge still keine Mail raus
                [{ label: 'Benachrichtigung', value: 'Adresse ungültig', hint: `Keine der eingetragenen Adressen ist gültig – bitte die Adressen prüfen (Extensions → Formulare).${perFormHint ? ` ${perFormHint}` : ''}` }]
              : perForm
                ? [{ label: 'Benachrichtigung', value: 'Nur einzelne Formulare', hint: perFormHint }]
                : [];
      const blocks: ModuleBlock[] = [];
      if (tokenOnly()) {
        blocks.push({
          type: 'text',
          tone: 'warning',
          text: 'Die Auslieferung ist nicht öffentlich (Einstellungen → Auslieferung). Deshalb nehmen deine Formulare nur Einsendungen an, die mit einem API-Token kommen – etwa über den Server deiner Website. Schicken Besucher direkt aus dem Browser ab, schalte unter Extensions → Formulare „Einsendungen ohne API-Token annehmen“ ein.',
        });
      } else if (openForms()) {
        // Ruhig, kein Alarm: So funktioniert es (wie bis 0.8) – wer mag, schaltet die strengere Einstellung ein
        blocks.push({
          type: 'text',
          tone: 'info',
          text: 'Deine Formulare nehmen Einsendungen auch ohne API-Token an, obwohl die Auslieferung nicht öffentlich ist. So kommen Nachrichten direkt aus dem Browser an. Schickt deine Website Formulare über ihren eigenen Server mit einem API-Token, kannst du unter Extensions → Formulare „Einsendungen ohne API-Token annehmen“ ausschalten – dann nehmen sie nur noch Einsendungen mit Token an.',
        });
      }
      blocks.push(
        {
          type: 'stats',
          items: [
            { label: 'Neu', value: unread },
            { label: 'Gesamt', value: total },
            { label: 'Aufbewahrung', value: `${keepDays()} Tage`, hint: 'Ältere Einsendungen löscht Elysium CMS von selbst – einstellbar unter Extensions.' },
            ...mailed,
          ],
        },
        {
          type: 'table',
          title: 'Einsendungen',
          // Die Liste nennt nur Formular und Absender – der Inhalt steht in den Einzelheiten (Zeile anklicken)
          columns: [
            { key: 'time', label: 'Eingang' },
            { key: 'form', label: 'Formular' },
            { key: 'sender', label: 'Absender' },
            { key: 'state', label: 'Stand' },
          ],
          details: { title: 'Einsendung', openAction: 'geoeffnet' },
          rows: rows.map((r) => {
            const entries = entriesOf(r);
            return {
              id: r.id,
              time: time(r.created_at),
              form: r.form_name || '–',
              sender: senderOf(entries) || '–',
              state: stateOf(r),
              // Der Eingang steht schon unter der Überschrift des Fensters (erste Spalte)
              _details: [
                { label: 'Formular', value: r.form_name || '–' },
                { label: 'Seite', value: shorten(r.page_title, 200) },
                ...entries.slice(0, 30).map((e) => ({ label: shorten(e.label, 120) || '–', value: shorten(e.value, 6000) })),
              ],
            };
          }),
          rowActions: [
            { action: 'gelesen', label: 'Gelesen / neu' },
            { action: 'loeschen', label: 'Löschen', danger: true, confirm: 'Diese Einsendung wird endgültig gelöscht.' },
          ],
          empty: 'Noch keine Einsendungen. Was Besucher über deine Formulare abschicken, erscheint hier.',
          ...(pages > 1 ? { paging: { page, pages } } : {}),
        },
      );
      const several = (n: number, one: string, many: string) => (n === 1 ? one : `Alle ${n} ${many}`);
      const actions: Extract<ModuleBlock, { type: 'actions' }>['items'] = [];
      if (unread) actions.push({ action: 'alle-gelesen', label: 'Alle als gelesen markieren' });
      if (spam) {
        actions.push({
          action: 'spam-loeschen',
          label: 'Spamverdacht löschen',
          danger: true,
          confirm: `${several(spam, 'Die Einsendung mit Spamverdacht wird', 'Einsendungen mit Spamverdacht werden')} endgültig gelöscht.`,
        });
      }
      if (total) {
        actions.push({
          action: 'alle-loeschen',
          label: 'Alle löschen',
          danger: true,
          confirm: `${several(total, 'Die Einsendung wird', 'Einsendungen werden')} endgültig gelöscht – auch ungelesene. Das lässt sich nicht rückgängig machen.`,
        });
      }
      if (actions.length) blocks.push({ type: 'actions', items: actions });
      return { blocks, unread };
    }

    ctx.registerBackendModule({
      // Schlüssel bleibt „einsendungen“: Mails und Lesezeichen verweisen auf /admin/ext/forms/einsendungen
      key: 'einsendungen',
      label: 'Formulare',
      icon: 'Envelope',
      // Formulare pflegt, wer Datensätze sehen darf; Einsendungen nur mit dem eigenen Recht
      permission: [permission, 'pages.view'],
      view: ({ user, listPage }) => {
        ensureConverted();
        const tabs: ModuleTab[] = [];
        if (user.can('pages.view')) tabs.push({ key: 'formulare', label: 'Formulare', blocks: formsTab(user) });
        let unread = 0;
        if (user.can(permission)) {
          const submissions = submissionsTab(user, listPage);
          unread = submissions.unread;
          tabs.push({ key: 'einsendungen', label: 'Einsendungen', blocks: submissions.blocks, ...(unread ? { badge: unread } : {}) });
        }
        return {
          title: 'Formulare',
          description: 'Deine Formulare – und was Besucher darüber geschickt haben.',
          tabs,
          // Gibt es Neues, öffnet sich der Bereich bei den Einsendungen
          tab: unread ? 'einsendungen' : 'formulare',
        };
      },
      actions: {
        empfaenger: ({ values, user }) => {
          if (!mayEditRecipients(user)) throw ctx.reject('Empfänger pflegt, wer Einsendungen im ganzen Seitenbaum sehen darf.');
          const save = ctx.db.prepare('INSERT INTO ext_forms_recipients (form_id, emails) VALUES (?, ?) ON CONFLICT(form_id) DO UPDATE SET emails = excluded.emails');
          const remove = ctx.db.prepare('DELETE FROM ext_forms_recipients WHERE form_id = ?');
          const changes: (() => void)[] = [];
          for (const r of ctx.content.records.list(FORM_TYPE)) {
            const raw = values[`form${r.id}`];
            if (raw === undefined) continue;
            const parts = String(raw ?? '')
              .split(/[,;\s]+/)
              .map((p) => p.trim())
              .filter(Boolean);
            const wrong = parts.find((p) => !isMailAddress(p));
            if (wrong) throw ctx.reject(`„${shorten(wrong, 80)}“ ist keine gültige E-Mail-Adresse (Formular „${formName(r)}“).`);
            const list = addresses(parts.join(','));
            if (new Set(parts.map((p) => p.toLowerCase())).size > MAX_RECIPIENTS) throw ctx.reject(`Höchstens ${MAX_RECIPIENTS} Adressen je Formular (Formular „${formName(r)}“).`);
            changes.push(list.length ? () => save.run(r.id, list.join(', ')) : () => remove.run(r.id));
          }
          ctx.db.transaction(() => changes.forEach((c) => c()))();
          return { message: 'Adressen gespeichert.' };
        },
        // Einsendung geöffnet: gilt als gelesen
        geoeffnet: ({ row, user }) => {
          assertReader(user);
          ctx.db.prepare('UPDATE ext_forms_submissions SET is_read = 1 WHERE id = ?').run(ownRow(user, row));
        },
        gelesen: ({ row, user }) => {
          assertReader(user);
          ctx.db.prepare('UPDATE ext_forms_submissions SET is_read = 1 - is_read WHERE id = ?').run(ownRow(user, row));
        },
        loeschen: ({ row, user }) => {
          assertReader(user);
          ctx.db.prepare('DELETE FROM ext_forms_submissions WHERE id = ?').run(ownRow(user, row));
          return { message: 'Einsendung gelöscht.' };
        },
        'alle-gelesen': ({ user }) => {
          assertReader(user);
          const scope = visible(user);
          ctx.db.prepare(`UPDATE ext_forms_submissions SET is_read = 1 WHERE is_read = 0 AND ${scope.where}`).run(...scope.params);
          return { message: 'Alle als gelesen markiert.' };
        },
        // Auf einmal löschen (nach Rückfrage im Backend) – mit Seitenbereichen nur die der eigenen Seiten
        'alle-loeschen': ({ user }) => {
          assertReader(user);
          const scope = visible(user);
          const n = ctx.db.prepare(`DELETE FROM ext_forms_submissions WHERE ${scope.where}`).run(...scope.params).changes;
          return { message: n ? (n === 1 ? '1 Einsendung gelöscht.' : `${n} Einsendungen gelöscht.`) : 'Nichts zu löschen.' };
        },
        'spam-loeschen': ({ user }) => {
          assertReader(user);
          const scope = visible(user);
          const n = ctx.db.prepare(`DELETE FROM ext_forms_submissions WHERE spam = 1 AND ${scope.where}`).run(...scope.params).changes;
          return { message: n ? (n === 1 ? '1 Einsendung mit Spamverdacht gelöscht.' : `${n} Einsendungen mit Spamverdacht gelöscht.`) : 'Nichts zu löschen.' };
        },
      },
    });
  },
});
