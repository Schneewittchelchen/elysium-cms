import { FORM_TYPE } from './convert';
import type { ExtensionContext, ModuleBlock, ModuleTab } from '@elysium/server/extension';
import { MAX_RECIPIENTS, isMailAddress, MAX_RECIPIENT_FIELDS, PAGE_SIZE, shorten, type FormSettings, type PageUser, type FormUser, deliveryPrivate } from './common';
import type { FormMail } from './mail';
import { entriesOf, senderOf, stateOf, time, type Row, type Submissions } from './submissions';
import { formName } from './usage';

/** Der Bereich „Formulare“ im Backend: Reiter „Formulare“ und „Einsendungen“ samt Aktionen */
interface Deps {
  permission: string;
  settings: () => FormSettings;
  keepDays: () => number;
  ensureConverted: () => void;
  formUsage: () => Map<number, Set<number>>;
  mail: FormMail;
  submissions: Submissions;
}

export function registerModule(ctx: ExtensionContext, { permission, settings, keepDays, ensureConverted, formUsage, mail, submissions }: Deps) {
  const { addresses, ownRecipients, mayEditRecipients } = mail;
  const { assertReader, ownRow, visible, counts } = submissions;

  /** Ist die Auslieferung nicht öffentlich und ohne Token nichts erlaubt? Dann kommen Einsendungen aus dem Browser nicht an */
  const tokenOnly = () => deliveryPrivate(ctx) && settings().acceptWithoutToken !== true;
  /** Nicht öffentlich, aber Einsendungen ohne Token erlaubt (etwa nach dem Update von 0.8): Es ginge strenger */
  const openForms = () => deliveryPrivate(ctx) && settings().acceptWithoutToken === true;

  /** Reiter „Formulare“: alle Formulare, wo sie stehen, und der Weg zu einem neuen */
  function formsTab(user: FormUser): ModuleBlock[] {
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
  function submissionsTab(user: PageUser, listPage: number): { blocks: ModuleBlock[]; unread: number } {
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
        const list = submissionsTab(user, listPage);
        unread = list.unread;
        tabs.push({ key: 'einsendungen', label: 'Einsendungen', blocks: list.blocks, ...(unread ? { badge: unread } : {}) });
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
}
