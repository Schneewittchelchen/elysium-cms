import type { ExtensionContext } from '@elysium/server/extension';
import { isMailAddress, SUBMISSIONS, type Entry, shorten, str, type PageUser } from './common';

/** Einsendungen lesen: wer welche sehen darf, von wem sie kommen – und das Widget für die Übersicht */

export interface Row {
  id: number;
  page_id: number;
  page_title: string;
  form_name: string;
  data: string;
  is_read: number;
  spam: number;
  created_at: string;
}
export const stateOf = (r: Row) => (r.is_read ? 'gelesen' : r.spam ? 'Spamverdacht' : 'neu');
export const time = (iso: string) => new Date(iso).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
export const entriesOf = (row: Row): Entry[] => {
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
export const senderOf = (entries: Entry[]) => mailOf(entries) || nameOf(entries);
const nameOf = (entries: Entry[]) =>
  shorten(
    entries
      .filter((e) => NAME_LABEL.test(e.label) && e.value && !isMailAddress(e.value) && e.value !== 'Ja' && e.value !== 'Nein')
      .slice(0, 2)
      .map((e) => e.value)
      .join(' '),
    120,
  );

export type Submissions = ReturnType<typeof createSubmissions>;

export function createSubmissions(ctx: ExtensionContext, permission: string) {
  /**
   * Darf diese Person die Einsendungen dieser Seite sehen und bearbeiten? Mit Seitenbereichen nur die der eigenen
   * Seiten; Einsendungen gelöschter Seiten sieht nur, wer überall arbeiten darf.
   */
  const mine = (user: PageUser, pageId: number) =>
    user.pageAllowed(null) || (!!ctx.content.pages.get(pageId) && user.pageAllowed(pageId));
  /** Einsendungen ansehen und bearbeiten: nur mit dem eigenen Recht (den Bereich sehen auch die, die Formulare pflegen) */
  const assertReader = (user: { can(p: string): boolean }) => {
    if (!user.can(permission)) throw ctx.reject('Für Einsendungen fehlt dir das Recht „Formular-Einsendungen ansehen und löschen“.');
  };
  function ownRow(user: PageUser, row: unknown): number {
    const found = ctx.db.prepare('SELECT id, page_id FROM ext_forms_submissions WHERE id = ?').get(Number(row)) as { id: number; page_id: number } | undefined;
    if (!found || !mine(user, found.page_id)) throw ctx.reject('Diese Einsendung gibt es nicht (mehr).');
    return found.id;
  }

  /**
   * Welche Einsendungen jemand sieht – als Bedingung für SQL: alle, oder mit Seitenbereichen nur die der eigenen
   * Seiten (Einsendungen gelöschter Seiten nur, wer überall arbeiten darf; wie `mine`).
   */
  function visible(user: PageUser): { where: string; params: number[] } {
    if (user.pageAllowed(null)) return { where: '1 = 1', params: [] };
    const ids = (ctx.db.prepare('SELECT DISTINCT page_id FROM ext_forms_submissions').all() as { page_id: number }[]).map((r) => r.page_id).filter((id) => mine(user, id));
    return ids.length ? { where: `page_id IN (${ids.map(() => '?').join(',')})`, params: ids } : { where: '0 = 1', params: [] };
  }
  /** Zahlen für Liste und Widget: alle, neue (ohne Spamverdacht), mit Spamverdacht */
  const counts = (scope: { where: string; params: number[] }) =>
    ctx.db
      .prepare(`SELECT COUNT(*) AS total, COALESCE(SUM(is_read = 0 AND spam = 0), 0) AS unread, COALESCE(SUM(spam = 1), 0) AS spam FROM ext_forms_submissions WHERE ${scope.where}`)
      .get(...scope.params) as { total: number; unread: number; spam: number };

  return { assertReader, ownRow, visible, counts };
}

export function registerWidget(ctx: ExtensionContext, permission: string, { visible, counts }: Submissions) {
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
}
