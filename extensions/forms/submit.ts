import { visitorLang, visitorText } from './visitor-texts';
import { clientNetwork, type ExtensionContext } from '@elysium/server/extension';
import { MAX, LIMITS, type Entry, type MailEntry, type FormSettings } from './common';
import { registerDelivery } from './delivery';
import type { FormMail } from './mail';
import type { Limits } from './limits';

/** Absenden: prüfen, speichern, Bescheid geben */
export function registerSubmit(
  ctx: ExtensionContext,
  settings: () => FormSettings,
  { defaultLang, formOf }: ReturnType<typeof registerDelivery>,
  { notify, mailOut }: FormMail,
  { looksLikeSpam, trim, spamFlood, flooded, warnOnce }: Limits,
) {
  ctx.routes((app, helpers) => {
    // Limit je Absender – selbst gezählt (statt über die Einstellung der Route), damit die Antwort die Sprache der Seite spricht
    const perVisitor = app.createRateLimit({ max: LIMITS.perVisitorMinute, timeWindow: '1 minute' });
    // Je Absender und Stunde: zählt nur, was tatsächlich gespeichert würde (nicht Fehlversuche, nicht die Flut-Grenze)
    const perVisitorHour = app.createRateLimit({ max: LIMITS.perVisitorHour, timeWindow: '1 hour' });
    // Ein IPv6-Anschluss hat oft Tausende /64-Netze: Ohne gemeinsame Grenze füllte er allein die Stunde aller Formulare
    const perLineHour = app.createRateLimit({ max: LIMITS.perLineHour, timeWindow: '1 hour', keyGenerator: (req) => clientNetwork(req.ip, 48) });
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
      for (const count of [perVisitorHour, perLineHour]) {
        const hourly = await count(req);
        if (!hourly.isAllowed && hourly.isExceeded) {
          return reply.code(429).header('Retry-After', String(hourly.ttlInSeconds)).send({ error: 'RATE_LIMITED', message: say('perVisitorHour') });
        }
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
}
