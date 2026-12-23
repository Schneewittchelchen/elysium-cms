import { formMailText } from './mail-texts';
import { FORM_TYPE } from './convert';
import type { ExtensionContext, MailLang } from '@elysium/server/extension';
import { MAX_RECIPIENTS, isMailAddress, SUBMISSIONS, type Form, type Entry, type MailEntry, readObject, type FormSettings, type FormUser } from './common';

/** Bescheid geben, wenn eine Einsendung kommt: per Mail (Empfänger je Formular) und an eine eingestellte Adresse */
export type FormMail = ReturnType<typeof createMail>;

export function createMail(ctx: ExtensionContext, permission: string, settings: () => FormSettings) {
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
  const mayEditRecipients = (user: FormUser) => user.can(permission) && user.pageAllowed(null);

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

  return { notify, addresses, ownRecipients, mayEditRecipients, mailOut };
}
