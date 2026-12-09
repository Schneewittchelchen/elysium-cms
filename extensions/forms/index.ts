import { defineExtension, type MailLang, type ModuleBlock } from '@elysium/server/extension';
import { formMailText } from './mail-texts';

/**
 * Formulare: bringt das Element „Formular“ mit (Kontakt, Anfrage, Rückruf …). Redakteure stellen die Felder direkt
 * im Element zusammen; das Frontend schickt die Eingaben an
 *
 *   POST /api/ext/forms/submit/<ID des Elements>
 *   { "values": ["Max", "max@example.com", "Hallo!"], "website": "", "elapsedMs": 8200 }
 *
 * („website“ ist das unsichtbare Feld und bleibt leer; „elapsedMs“ ist die Zeit vom Anzeigen bis zum Absenden und
 * muss mitkommen – unter 1,5 Sekunden gilt als Automat)
 *
 * und die Einsendungen landen im Backend unter „Formulare“ – auf Wunsch zusätzlich per Mail an bis zu 5 Adressen.
 * Geprüft wird hier auf dem Server (Pflichtfelder, E-Mail-Form, Längen) – was das Frontend prüft, ist nur Komfort. Gegen Spam: ein unsichtbares Feld, das Menschen
 * leer lassen („website“), eine Mindestzeit zum Ausfüllen und ein Limit je Absender.
 */
const TYPE = 'formular';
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

interface FormField {
  label: string;
  type: string;
  required: boolean;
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

export default defineExtension({
  name: 'forms',
  title: 'Formulare',
  version: '1.0.0',
  description: 'Bringt das Element „Formular“ mit (Kontakt, Anfrage …). Einsendungen landen im Backend unter „Formulare“ – mit Spam-Schutz, Aufbewahrungsfrist und optionaler Benachrichtigung.',
  author: 'Elysium CMS',
  settings: [
    {
      key: 'notifyUrl',
      label: 'Bei jeder Einsendung benachrichtigen (Adresse)',
      type: 'text',
      placeholder: 'https://hooks.example.com/…',
      help: 'Optional: Elysium CMS schickt jede Einsendung als JSON an diese Adresse – z. B. an einen Dienst, der daraus eine E-Mail oder Chat-Nachricht macht.',
    },
    {
      key: 'notifyEmail',
      label: 'Einsendungen per E-Mail an',
      type: 'text',
      placeholder: 'info@example.com, team@example.com',
      help: 'Optional: eine oder mehrere Adressen, durch Komma getrennt (höchstens 5). Braucht den eingerichteten Mail-Versand (Einstellungen → E-Mail).',
    },
    { key: 'keepDays', label: 'Einsendungen aufbewahren (Tage)', type: 'number', min: 1, max: 3650, placeholder: String(DEFAULT_KEEP_DAYS), help: 'Ältere Einsendungen werden von selbst gelöscht. Ohne Angabe: 180 Tage.' },
  ],
  setup(ctx) {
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
    const settings = () => ctx.settings<{ notifyUrl?: string; notifyEmail?: string; keepDays?: number }>();
    const keepDays = () => Math.min(Math.max(Math.round(Number(settings().keepDays) || DEFAULT_KEEP_DAYS), 1), 3650);
    const permission = ctx.registerPermission('view', 'Formular-Einsendungen ansehen und löschen');

    ctx.registerContentType({
      key: TYPE,
      name: 'Formular',
      description: 'Kontakt- oder Anfrageformular. Einsendungen stehen im Backend unter „Formulare“.',
      icon: 'Envelope',
      group: 'Marketing',
      fields: [
        { key: 'headline', label: 'Überschrift', type: 'text', maxLength: 120 },
        { key: 'intro', label: 'Einleitung', type: 'textarea', maxLength: 600 },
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
      ],
    });

    /**
     * Darf diese Person die Einsendungen dieser Seite sehen und bearbeiten? Mit Seitenbereichen nur die der eigenen
     * Seiten; Einsendungen gelöschter Seiten sieht nur, wer überall arbeiten darf.
     */
    const mine = (user: { pageAllowed(pageId: number | null): boolean }, pageId: number) =>
      user.pageAllowed(null) || (!!ctx.content.pages.get(pageId) && user.pageAllowed(pageId));
    function ownRow(user: { pageAllowed(pageId: number | null): boolean }, row: unknown): number {
      const found = ctx.db.prepare('SELECT id, page_id FROM ext_forms_submissions WHERE id = ?').get(Number(row)) as { id: number; page_id: number } | undefined;
      if (!found || !mine(user, found.page_id)) throw ctx.reject('Diese Einsendung gibt es nicht (mehr).');
      return found.id;
    }

    /** Felder eines Formular-Elements – nur wenn es das Element gibt, es sichtbar ist und seine Seite veröffentlicht */
    function formOf(elementId: number): { pageId: number; pageTitle: string; fields: FormField[]; success: string } | null {
      const row = ctx.db.prepare('SELECT page_id, type_key, data, hidden FROM content_elements WHERE id = ?').get(elementId) as
        | { page_id: number; type_key: string; data: string; hidden: number }
        | undefined;
      if (!row || row.type_key !== TYPE || row.hidden) return null;
      const page = ctx.content.pages.get(row.page_id);
      // öffentlich heißt: veröffentlicht, im Zeitfenster – und alle übergeordneten Seiten auch
      if (!page || page.status !== 'published' || !ctx.content.elements.isPublic(page.id)) return null;
      // Maßgeblich ist die veröffentlichte Fassung: Ein Formular, das erst im Entwurf steht, nimmt noch nichts an
      const live = ctx.content.elements.published(page.id).find((e) => e.id === elementId);
      if (!live || live.type !== TYPE || live.hidden) return null;
      // Zeitfenster des Elements
      const { visibleFrom, visibleUntil } = live.settings ?? {};
      if ((visibleFrom && Date.parse(visibleFrom) > Date.now()) || (visibleUntil && Date.parse(visibleUntil) < Date.now())) return null;
      const data = live.data as { fields?: unknown; success?: unknown };
      const fields = (Array.isArray(data.fields) ? data.fields : [])
        .filter((f): f is Record<string, unknown> => !!f && typeof f === 'object')
        .map((f) => ({ label: String(f.label ?? '').slice(0, 120), type: FIELD_KINDS.some((k) => k.value === f.type) ? String(f.type) : 'text', required: f.required === true }));
      return fields.length ? { pageId: page.id, pageTitle: page.title, fields, success: typeof data.success === 'string' ? data.success : '' } : null;
    }

    async function notify(entry: { id: number; page: string; fields: Entry[] }) {
      const url = settings().notifyUrl?.trim();
      if (!url || !/^https?:\/\//i.test(url)) return;
      try {
        // ctx.post statt fetch: Die Adresse stellt jemand im Backend ein – sie darf nicht ins interne Netz zeigen
        await ctx.post(url, { event: 'form:submitted', sentAt: new Date().toISOString(), data: entry }, { headers: { 'user-agent': 'Elysium-CMS-Formulare/1' } });
      } catch (err) {
        ctx.log.warn({ err }, 'Formulare: Benachrichtigung konnte nicht zugestellt werden');
      }
    }

    /** Adressen aus der Einstellung „Einsendungen per E-Mail an“: gültig, ohne doppelte, höchstens 5 */
    function recipients(warn = false): string[] {
      const list: string[] = [];
      // Mit Komma gedacht – Strichpunkt, Leerzeichen und Zeilenumbruch trennen genauso
      for (const part of String(settings().notifyEmail ?? '').split(/[,;\s]+/)) {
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

    /** Einsendung per Mail – je Sprache der Empfänger eine Mail. Fehler landen im Protokoll, die Einsendung bleibt. */
    async function mailOut(page: string, fields: MailEntry[]) {
      try {
        const to = recipients(true);
        if (!to.length || !ctx.mail.available()) return;
        const groups = new Map<MailLang, string[]>();
        for (const address of to) {
          const lang = ctx.mail.lang(address);
          groups.set(lang, [...(groups.get(lang) ?? []), address]);
        }
        // Antworten gehen an die Person, die das Formular abgeschickt hat – nur mit einer einwandfreien Adresse
        const sender = fields.find((f) => f.type === 'email')?.value ?? '';
        const replyTo = isMailAddress(sender) ? sender : undefined;
        const url = ctx.mail.adminUrl('/ext/forms/einsendungen');
        for (const [lang, group] of groups) {
          const lines = fields.map((f) => `${f.label}: ${f.type === 'checkbox' ? formMailText(lang, f.value === 'Ja' ? 'yes' : 'no') : f.value || '–'}`);
          try {
            await ctx.mail.send({
              to: group,
              subject: formMailText(lang, 'subject', { page }),
              text: `${formMailText(lang, 'intro', { page })}\n\n${lines.join('\n')}`,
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

    ctx.routes((app) => {
      // Öffentlich – deshalb mit Limit je Absender und engen Grenzen für die Größe
      app.post('/submit/:id', { config: { rateLimit: { max: 6, timeWindow: '1 minute' } }, bodyLimit: 64 * 1024 }, async (req, reply) => {
        const elementId = Number((req.params as { id?: string }).id);
        const form = Number.isInteger(elementId) && elementId > 0 ? formOf(elementId) : null;
        if (!form) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Dieses Formular gibt es nicht (mehr).' });

        const body = (req.body && typeof req.body === 'object' ? req.body : {}) as { values?: unknown; website?: unknown; elapsedMs?: unknown };
        const success = { ok: true, message: form.success || 'Vielen Dank! Deine Nachricht ist angekommen.' };
        // Automaten füllen das unsichtbare Feld aus oder schicken sofort ab: freundlich antworten, nichts speichern
        if (typeof body.website === 'string' && body.website.trim() !== '') return success;
        // Ohne Zeitangabe deutlich ablehnen (kein stilles Verwerfen): Ein Frontend, das sie vergisst, soll das merken
        if (typeof body.elapsedMs !== 'number') {
          return reply.code(400).send({ error: 'BAD_REQUEST', message: 'elapsedMs fehlt: die Zeit in Millisekunden vom Anzeigen bis zum Absenden des Formulars.' });
        }
        if (body.elapsedMs < 1500) return success;

        const values = Array.isArray(body.values) ? body.values : [];
        const errors: Record<number, string> = {};
        const fields: MailEntry[] = [];
        form.fields.forEach((field, i) => {
          const raw = values[i];
          if (field.type === 'checkbox') {
            const checked = raw === true || raw === 'true' || raw === 'on';
            if (field.required && !checked) errors[i] = 'Bitte ankreuzen.';
            fields.push({ label: field.label, value: checked ? 'Ja' : 'Nein', type: field.type });
            return;
          }
          const value = (typeof raw === 'string' ? raw : '').replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim();
          const max = MAX[field.type as keyof typeof MAX] ?? MAX.text;
          if (!value) {
            if (field.required) errors[i] = 'Bitte ausfüllen.';
          } else if (value.length > max) errors[i] = `Höchstens ${max} Zeichen.`;
          else if (field.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value)) errors[i] = 'Das ist keine gültige E-Mail-Adresse.';
          fields.push({ label: field.label, value: field.type === 'textarea' ? value : value.replace(/\s+/g, ' '), type: field.type });
        });
        // Gespeichert (und an die Benachrichtigung geschickt) werden nur Bezeichnung und Wert – wie bisher
        const entries: Entry[] = fields.map(({ label, value }) => ({ label, value }));
        if (Object.keys(errors).length) return reply.code(422).send({ error: 'INVALID_FIELDS', message: 'Bitte prüfe deine Angaben.', fields: errors });
        if (!entries.some((e) => e.value && e.value !== 'Nein')) return reply.code(422).send({ error: 'EMPTY', message: 'Das Formular ist leer.' });

        const res = ctx.db
          .prepare('INSERT INTO ext_forms_submissions (element_id, page_id, page_title, data, created_at) VALUES (?, ?, ?, ?, ?)')
          .run(elementId, form.pageId, form.pageTitle, JSON.stringify(entries), new Date().toISOString());
        void notify({ id: Number(res.lastInsertRowid), page: form.pageTitle, fields: entries });
        void mailOut(form.pageTitle, fields);
        return success;
      });
    });

    // Aufbewahrungsfrist: täglich aufräumen
    const purge = () => ctx.db.prepare('DELETE FROM ext_forms_submissions WHERE created_at < ?').run(new Date(Date.now() - keepDays() * 86_400_000).toISOString()).changes;
    ctx.schedule({ key: 'aufraeumen', label: 'Alte Einsendungen löschen', everyMinutes: 24 * 60, run: () => void purge() });

    interface Row {
      id: number;
      page_id: number;
      page_title: string;
      data: string;
      is_read: number;
      created_at: string;
    }
    const time = (iso: string) => new Date(iso).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    const text = (row: Row) => {
      try {
        return (JSON.parse(row.data) as Entry[]).map((e) => `${e.label}: ${e.value || '–'}`).join('  ·  ');
      } catch {
        return '';
      }
    };

    // Widget für die Übersicht: neue Einsendungen auf einen Blick
    ctx.registerDashboardWidget({
      key: 'einsendungen',
      title: 'Formular-Einsendungen',
      description: 'Wie viele neue Einsendungen es gibt – mit den letzten vier.',
      permission,
      view: ({ user }) => {
        const rows = (ctx.db.prepare('SELECT * FROM ext_forms_submissions ORDER BY id DESC LIMIT 200').all() as Row[]).filter((r) => mine(user, r.page_id));
        return {
          blocks: [
            { type: 'stats', items: [{ label: 'Neu', value: rows.filter((r) => !r.is_read).length }, { label: 'Gesamt', value: rows.length }] },
            {
              type: 'table',
              columns: [{ key: 'content', label: 'Inhalt' }, { key: 'time', label: 'Eingang' }],
              rows: rows.slice(0, 4).map((r) => ({ id: r.id, content: shorten(text(r), 160), time: time(r.created_at) })),
              empty: 'Noch keine Einsendungen.',
            },
          ],
          link: { label: 'Formulare', to: '/ext/forms/einsendungen' },
        };
      },
    });

    ctx.registerBackendModule({
      key: 'einsendungen',
      label: 'Formulare',
      icon: 'Envelope',
      permission,
      view: ({ user }) => {
        const rows = (ctx.db.prepare('SELECT * FROM ext_forms_submissions ORDER BY id DESC LIMIT 200').all() as Row[]).filter((r) => mine(user, r.page_id));
        const unread = rows.filter((r) => !r.is_read).length;
        const to = recipients();
        // Adressen eingetragen, aber keine gültig: sonst ginge still keine Mail raus
        const mailed = !to.length
          ? String(settings().notifyEmail ?? '').trim()
            ? [{ label: 'Benachrichtigung', value: 'Adresse ungültig', hint: 'Keine der eingetragenen Adressen ist gültig – bitte die Adressen prüfen (Extensions → Formulare).' }]
            : []
          : ctx.mail.available()
            ? [{ label: 'Benachrichtigung', value: to.join(', ') }]
            : [{ label: 'Benachrichtigung', value: 'Mail-Versand aus', hint: 'Adressen sind eingetragen, aber der Mail-Versand ist nicht eingerichtet oder ausgeschaltet (Einstellungen → E-Mail).' }];
        const blocks: ModuleBlock[] = [
          {
            type: 'stats',
            items: [
              { label: 'Neu', value: unread },
              { label: 'Gesamt', value: rows.length },
              { label: 'Aufbewahrung', value: `${keepDays()} Tage`, hint: 'Ältere Einsendungen löscht Elysium CMS von selbst – einstellbar unter Extensions.' },
              ...mailed,
            ],
          },
          {
            type: 'table',
            title: 'Einsendungen',
            columns: [
              { key: 'time', label: 'Eingang' },
              { key: 'page', label: 'Formular auf' },
              { key: 'content', label: 'Inhalt' },
              { key: 'state', label: 'Stand' },
            ],
            rows: rows.map((r) => ({ id: r.id, time: time(r.created_at), page: r.page_title, content: shorten(text(r), 1500), state: r.is_read ? 'gelesen' : 'neu' })),
            rowActions: [
              { action: 'gelesen', label: 'Gelesen / neu' },
              { action: 'loeschen', label: 'Löschen', danger: true, confirm: 'Diese Einsendung wird endgültig gelöscht.' },
            ],
            empty: 'Noch keine Einsendungen. Füge auf einer Seite das Element „Formular“ ein – was Besucher dort abschicken, erscheint hier.',
          },
        ];
        if (unread) blocks.push({ type: 'actions', items: [{ action: 'alle-gelesen', label: 'Alle als gelesen markieren' }] });
        return { title: 'Formulare', description: 'Was Besucher über Formulare auf der Website geschickt haben.', blocks };
      },
      actions: {
        gelesen: ({ row, user }) => {
          ctx.db.prepare('UPDATE ext_forms_submissions SET is_read = 1 - is_read WHERE id = ?').run(ownRow(user, row));
        },
        loeschen: ({ row, user }) => {
          ctx.db.prepare('DELETE FROM ext_forms_submissions WHERE id = ?').run(ownRow(user, row));
          return { message: 'Einsendung gelöscht.' };
        },
        'alle-gelesen': ({ user }) => {
          const unread = ctx.db.prepare('SELECT id, page_id FROM ext_forms_submissions WHERE is_read = 0').all() as { id: number; page_id: number }[];
          const mark = ctx.db.prepare('UPDATE ext_forms_submissions SET is_read = 1 WHERE id = ?');
          for (const r of unread) if (mine(user, r.page_id)) mark.run(r.id);
          return { message: 'Alle als gelesen markiert.' };
        },
      },
    });
  },
});
