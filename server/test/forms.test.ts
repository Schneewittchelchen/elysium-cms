import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ADMIN, createTestApp, type TestApp } from './helpers';
import type { MailTransportFactory } from '../src/core/mail';
import { UI_LANGUAGES } from '../src/auth/session';
import forms from '../../extensions/forms/index';
import webhooks from '../../extensions/webhooks/index';
import { FORM_MAIL_TEXTS } from '../../extensions/forms/mail-texts';

/**
 * Extension „Formulare“: Formulare als eigene Einträge (Bereich „Formulare“), Element „Formular“ zum Auswählen,
 * öffentliche Annahme mit Prüfung und Spam-Schutz, Einsendungen im Backend.
 */
let t: TestApp;
afterEach(async () => {
  await t?.close();
});
const api = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown, cookie = t.token) => t.req({ method, url, payload: payload as object, cookie });
/** Besucher: ohne Anmeldung, ohne den Header des Backends, von einer fremden Adresse */
const submit = (elementId: number, payload: unknown, ip = '203.0.113.7') =>
  t.app.inject({ method: 'POST', url: `/api/ext/forms/submit/${elementId}`, payload: { elapsedMs: 5000, ...(payload as object) }, remoteAddress: ip, headers: { origin: 'https://www.example.com' } });
const MODULE = '/api/admin/modules/forms/einsendungen';
const FORM_TYPE = 'formular-vorlage';
interface Block {
  type: string;
  text?: string;
  title?: string;
  action?: string;
  fields?: { key: string; label: string; type: string; placeholder?: string }[];
  values?: Record<string, unknown>;
  items?: { label: string; value?: unknown; hint?: string; to?: string; action?: string }[];
  columns?: { key: string; label: string }[];
  details?: { title: string; openAction?: string };
  rows?: { id: number; _to?: string; _details?: { label: string; value: string }[]; page?: string; form: string; content?: string; sender?: string; state: string; name: string; fields: number; pages: string }[];
}
interface View {
  tab?: string;
  blocks: Block[];
  tabs: { key: string; label: string; badge?: number; blocks: Block[] }[];
}
const view = async (cookie = t.token) => ((await api('GET', MODULE, undefined, cookie)).json() as { view: View }).view;
const tab = async (key: string, cookie = t.token) => (await view(cookie)).tabs.find((x) => x.key === key)?.blocks ?? null;
/** Tabelle der Einsendungen bzw. der Formulare */
const rows = async (key = 'einsendungen') => (await tab(key))!.find((b) => b.type === 'table')?.rows ?? [];
const submissions = async () => (await tab('einsendungen'))!.find((b) => b.type === 'table')!;
const stats = async () => (await tab('einsendungen'))![0]!.items!;
/** Empfänger je Formular speichern (Reiter „Formulare“, „Benachrichtigung per Mail“) */
const recipients = (values: Record<string, string>, cookie = t.token) => api('POST', `${MODULE}/actions/empfaenger`, { values }, cookie);
async function user(email: string, permissions: string[], pageMounts: number[] = []) {
  const role = (await api('POST', '/api/admin/roles', { name: email, permissions, pageMounts })).json() as { id: number };
  expect((await api('POST', '/api/admin/users', { name: email, email, password: 'auch-geheim-456', roleIds: [role.id] })).statusCode).toBe(200);
  return t.login(email, 'auch-geheim-456');
}
const FIELDS = [
  { label: 'Name', type: 'text', required: true },
  { label: 'E-Mail', type: 'email', required: true },
  { label: 'Nachricht', type: 'textarea', required: false },
  { label: 'Datenschutz gelesen', type: 'checkbox', required: true },
];
/** Formular im Bereich „Formulare“ anlegen (wie im Backend: Eintrag anlegen, speichern, veröffentlichen) */
async function createForm(data: Record<string, unknown>, publish = true): Promise<number> {
  const res = await api('POST', '/api/admin/records', { type: FORM_TYPE, data });
  expect(res.statusCode, res.body).toBe(200);
  const id = (res.json() as { id: number }).id;
  if (publish) expect((await api('POST', `/api/admin/records/${id}/publish`, {})).statusCode).toBe(200);
  return id;
}
const pageByPath = async (p: string) => ((await api('GET', '/api/admin/pages')).json() as { id: number; path: string; title: string }[]).find((x) => x.path === p)!;
const deliver = async (p: string) => ((await t.app.inject({ method: 'GET', url: `/page${p}` })).json() as { page: { elements: { id: number; type: string; data: Record<string, unknown> }[] } }).page;

const PUBLIC = 'https://cms.example.com';
const SMTP = { host: 'smtp.example.com', port: 587, security: 'starttls', user: 'cms', password: 'mail-geheim', fromAddress: 'cms@example.com', fromName: 'Elysium' };

/**
 * `mail`: Versand eingerichtet, Mails landen in `t.mails` (oder gehen an `transport`), Einsendungen gehen per Mail an
 * `notifyEmail`
 */
async function setup(publish = true, mail?: { notifyEmail: string; transport?: MailTransportFactory }, form: Record<string, unknown> = {}) {
  t = await createTestApp({
    demo: true,
    extensions: [forms],
    ...(mail ? { ...(mail.transport ? { mailTransport: mail.transport } : { mail: 'capture' as const }), config: { publicUrl: PUBLIC } } : {}),
  });
  expect((await api('POST', '/api/admin/extensions/forms/enable')).statusCode).toBe(200);
  if (mail) {
    const smtp = await api('PUT', '/api/admin/mail', SMTP);
    expect(smtp.statusCode, smtp.body).toBe(200);
    await notifyEmail(mail.notifyEmail);
  }
  const formId = await createForm({ name: 'Kontaktformular', fields: FIELDS, success: 'Danke, wir melden uns!', ...form });
  const page = await pageByPath('/kontakt');
  const el = await api('POST', `/api/admin/pages/${page.id}/elements`, { type: 'formular', data: { headline: 'Schreib uns', form: formId } });
  expect(el.statusCode, el.body).toBe(200);
  if (publish) expect((await api('POST', `/api/admin/pages/${page.id}/publish`, {})).statusCode).toBe(200);
  return { page, elementId: (el.json() as { id: number }).id, formId };
}

async function notifyEmail(value: string) {
  const res = await api('PUT', '/api/admin/extensions/forms/settings', { notifyEmail: value });
  expect(res.statusCode, res.body).toBe(200);
}
const GOOD = { values: ['  Max Muster ', 'max@example.com', 'Hallo,\nbitte um Rückruf.', true] };
/** Die Mail geht nach der Antwort raus – kurz warten, bis alles erledigt ist */
const settle = () => new Promise((r) => setTimeout(r, 50));

describe('Formulare', () => {
  it('nimmt eine gültige Einsendung an und zeigt sie im Backend', async () => {
    const { elementId } = await setup();
    const res = await submit(elementId, { values: ['  Max Muster ', 'max@example.com', 'Hallo,\nbitte um Rückruf.', true], website: '', elapsedMs: 8000 });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, message: 'Danke, wir melden uns!' });

    const list = await rows();
    expect(list).toHaveLength(1);
    // Die Liste zeigt nur, von wem und über welches Formular – der Inhalt steht erst in den Einzelheiten
    expect(list[0]).toMatchObject({ form: 'Kontaktformular', sender: 'max@example.com', state: 'neu' });
    expect((await submissions()).columns!.map((c) => c.label)).toEqual(['Eingang', 'Formular', 'Absender', 'Stand']);
    expect(list[0]!.name).toBeUndefined();
    expect(list[0]!.content).toBeUndefined();
    expect(list[0]!.page).toBeUndefined();
    expect(JSON.stringify({ ...list[0], _details: undefined })).not.toContain('Rückruf');
    const details = list[0]!._details!;
    expect(details.slice(0, 2)).toEqual([
      { label: 'Formular', value: 'Kontaktformular' },
      { label: 'Seite', value: 'Kontakt' },
    ]);
    expect(details.slice(2)).toEqual([
      { label: 'Name', value: 'Max Muster' },
      { label: 'E-Mail', value: 'max@example.com' },
      { label: 'Nachricht', value: 'Hallo,\nbitte um Rückruf.' },
      { label: 'Datenschutz gelesen', value: 'Ja' },
    ]);
    // Öffnen heißt gelesen – und bleibt es, auch beim zweiten Öffnen
    expect((await submissions()).details).toEqual({ title: 'Einsendung', openAction: 'geoeffnet' });
    expect((await api('POST', `${MODULE}/actions/geoeffnet`, { row: list[0]!.id })).statusCode).toBe(200);
    expect((await api('POST', `${MODULE}/actions/geoeffnet`, { row: list[0]!.id })).statusCode).toBe(200);
    expect((await rows())[0]!.state).toBe('gelesen');
    expect((await api('POST', `${MODULE}/actions/gelesen`, { row: list[0]!.id })).statusCode).toBe(200);
    expect((await rows())[0]!.state).toBe('neu');
    expect((await stats())[0]).toMatchObject({ label: 'Neu', value: 1 });

    // Gelesen markieren, löschen
    expect((await api('POST', `${MODULE}/actions/gelesen`, { row: list[0]!.id })).statusCode).toBe(200);
    expect((await rows())[0]!.state).toBe('gelesen');
    expect((await api('POST', `${MODULE}/actions/loeschen`, { row: list[0]!.id })).statusCode).toBe(200);
    expect(await rows()).toEqual([]);
  });

  it('prüft Pflichtfelder, E-Mail-Form und Längen auf dem Server', async () => {
    const { elementId } = await setup();
    const bad = await submit(elementId, { values: ['', 'keine-adresse', 'x'.repeat(6000), false] });
    expect(bad.statusCode).toBe(422);
    expect((bad.json() as { fields: Record<string, string> }).fields).toEqual({ 0: 'Bitte ausfüllen.', 1: 'Das ist keine gültige E-Mail-Adresse.', 2: 'Höchstens 5000 Zeichen.', 3: 'Bitte ankreuzen.' });
    expect((await submit(elementId, {})).statusCode).toBe(422);
    expect(await rows()).toEqual([]);
  });

  it('lässt Automaten ins Leere laufen und begrenzt Einsendungen je Absender', async () => {
    const { elementId } = await setup();
    const good = { values: ['Max', 'max@example.com', '', true] };
    // Unsichtbares Feld ausgefüllt bzw. sofort abgeschickt: freundliche Antwort, aber nichts gespeichert
    expect((await submit(elementId, { ...good, website: 'http://spam.example' })).statusCode).toBe(200);
    expect((await submit(elementId, { ...good, elapsedMs: 200 })).statusCode).toBe(200);
    expect(await rows()).toEqual([]);

    const codes: number[] = [];
    for (let i = 0; i < 8; i++) codes.push((await submit(elementId, good, '198.51.100.9')).statusCode);
    expect(codes.filter((c) => c === 200).length).toBeGreaterThan(0);
    expect(codes).toContain(429);
    // Ein anderer Absender ist davon nicht betroffen
    expect((await submit(elementId, good, '198.51.100.10')).statusCode).toBe(200);
  });

  it('nimmt nichts an für unveröffentlichte Seiten, fremde Elemente oder eine ausgeschaltete Extension', async () => {
    const { elementId, page } = await setup(false);
    const good = { values: ['Max', 'max@example.com', '', true] };
    expect((await submit(elementId, good)).statusCode).toBe(404); // Seite ist noch ein Entwurf
    const other = ((await api('GET', `/api/admin/pages/${page.id}`)).json() as { elements: { id: number; type: string }[] }).elements.find((e) => e.type !== 'formular');
    if (other) expect((await submit(other.id, good)).statusCode).toBe(404);
    expect((await submit(999_999, good)).statusCode).toBe(404);

    await api('POST', `/api/admin/pages/${page.id}/publish`, {});
    expect((await submit(elementId, good)).statusCode).toBe(200);
    await api('POST', '/api/admin/extensions/forms/disable');
    expect((await submit(elementId, good)).statusCode).toBe(404);
  });

  it('erlaubt das Absenden von der Website aus (CORS) – aber nur an Extension-Routen', async () => {
    const { elementId } = await setup();
    const preflight = (url: string) =>
      t.app.inject({ method: 'OPTIONS', url, headers: { origin: 'https://www.example.com', 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' } });
    expect((await preflight(`/api/ext/forms/submit/${elementId}`)).headers['access-control-allow-methods']).toContain('POST');
    expect(String((await preflight('/page/kontakt')).headers['access-control-allow-methods'])).not.toContain('POST');
    expect((await preflight('/api/admin/pages')).headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('Formulare per Mail', () => {
  it('mails a submission to the configured addresses', async () => {
    const { elementId } = await setup(true, { notifyEmail: 'info@example.com' });
    const res = await submit(elementId, GOOD);
    expect(res.statusCode).toBe(200);
    await vi.waitFor(() => expect(t.mails).toHaveLength(1));
    const [m] = t.mails;
    expect(m!.to).toBe('info@example.com');
    expect(m!.subject).toBe('Neue Einsendung: Kontaktformular – Kontakt');
    expect(m!.text).toContain('Auf der Seite „Kontakt“ wurde das Formular „Kontaktformular“ abgeschickt:');
    expect(m!.text).toContain('Name: Max Muster');
    expect(m!.text).toContain('E-Mail: max@example.com');
    expect(m!.text).toContain('Nachricht: Hallo,\nbitte um Rückruf.');
    expect(m!.text).toContain('Datenschutz gelesen: Ja');
    expect(m!.replyTo).toBe('max@example.com');
    expect(m!.html).toContain(`href="${PUBLIC}/admin/ext/forms/einsendungen?tab=einsendungen"`);
    expect(m!.html).toContain('>Einsendungen ansehen</a>');
    // Die Einsendung steht trotzdem im Backend, mit den Adressen im Bereich „Formulare“
    expect(await rows()).toHaveLength(1);
    expect(await stats()).toContainEqual({ label: 'Benachrichtigung', value: 'info@example.com' });
  });

  it("writes in the recipient's language", async () => {
    const { elementId } = await setup(true, { notifyEmail: 'info@example.com, team@example.com' });
    const user = await api('POST', '/api/admin/users', { name: 'Team', email: 'team@example.com', password: 'auch-geheim-456', uiLanguage: 'en', roleIds: [] });
    expect(user.statusCode, user.body).toBe(200);
    expect((await submit(elementId, GOOD)).statusCode).toBe(200);
    // Je Sprache eine Mail
    await vi.waitFor(() => expect(t.mails).toHaveLength(2));
    const en = t.mails.find((m) => m.to === 'team@example.com')!;
    expect(en.subject).toBe('New submission: Kontaktformular – Kontakt');
    expect(en.text).toContain('Datenschutz gelesen: Yes');
    expect(en.html).toContain('<html lang="en">');
    expect(en.html).toContain('>View submissions</a>');
    const de = t.mails.find((m) => m.to === 'info@example.com')!;
    expect(de.subject).toBe('Neue Einsendung: Kontaktformular – Kontakt');
    expect(de.text).toContain('Datenschutz gelesen: Ja');
  });

  it('takes addresses separated by semicolons, spaces or line breaks too', async () => {
    // Wer mehrere Adressen eintippt, trennt sie nicht immer mit Komma
    const { elementId } = await setup(true, { notifyEmail: 'info@example.com; team@example.com  jobs@example.com' });
    expect((await submit(elementId, GOOD)).statusCode).toBe(200);
    await vi.waitFor(() => expect(t.mails.length).toBeGreaterThan(0));
    await vi.waitFor(() => expect(t.mails.flatMap((m) => m.to.split(/,\s*/)).sort()).toEqual(['info@example.com', 'jobs@example.com', 'team@example.com']));
  });

  it('a failing mail server keeps the submission', async () => {
    const tried: string[] = [];
    const { elementId } = await setup(true, {
      notifyEmail: 'info@example.com',
      transport: () => ({
        sendMail: async (m) => {
          tried.push(m.to);
          throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNECTION' });
        },
      }),
    });
    const res = await submit(elementId, GOOD);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, message: 'Danke, wir melden uns!' });
    await vi.waitFor(() => expect(tried).toEqual(['info@example.com']));
    await settle();
    expect(await rows()).toHaveLength(1);
  });

  it('no reply-to for a smuggled header', async () => {
    const { elementId } = await setup(true, { notifyEmail: 'info@example.com' });
    // Ein Zeilenumbruch scheitert schon an der Prüfung des Formulars
    const res = await submit(elementId, { values: ['Max', 'max@example.com\r\nBcc: x@evil.test', '', true] });
    expect(res.statusCode).toBe(422);
    await settle();
    expect(t.mails).toHaveLength(0);
  });

  it('no reply-to for an address only the form check accepts', async () => {
    const { elementId } = await setup(true, { notifyEmail: 'info@example.com' });
    // Besteht die lockere Prüfung des Formulars, nicht aber die strenge des Mail-Versands: Mail geht trotzdem raus
    const res = await submit(elementId, { values: ['Max', 'max@example.com,evil', '', true] });
    expect(res.statusCode).toBe(200);
    await vi.waitFor(() => expect(t.mails).toHaveLength(1));
    expect(t.mails[0]!.replyTo).toBeUndefined();
    await settle();
    expect(t.mails).toHaveLength(1);
    expect(await rows()).toHaveLength(1);
  });

  it('switched off: no mail, a hint in the module', async () => {
    const { elementId } = await setup(true, { notifyEmail: 'info@example.com' });
    expect((await api('PUT', '/api/admin/mail/enabled', { enabled: false })).statusCode).toBe(200);
    expect((await submit(elementId, GOOD)).statusCode).toBe(200);
    await settle();
    expect(t.mails).toHaveLength(0);
    expect(await rows()).toHaveLength(1);
    expect(await stats()).toContainEqual({
      label: 'Benachrichtigung',
      value: 'Mail-Versand aus',
      hint: 'Adressen sind eingetragen, aber der Mail-Versand ist nicht eingerichtet oder ausgeschaltet (Einstellungen → E-Mail).',
    });
  });

  it('only invalid addresses: no mail, a hint in the module', async () => {
    const { elementId } = await setup(true, { notifyEmail: 'info@example' });
    expect((await submit(elementId, GOOD)).statusCode).toBe(200);
    await settle();
    expect(t.mails).toHaveLength(0);
    expect(await rows()).toHaveLength(1);
    expect(await stats()).toContainEqual({
      label: 'Benachrichtigung',
      value: 'Adresse ungültig',
      hint: 'Keine der eingetragenen Adressen ist gültig – bitte die Adressen prüfen (Extensions → Formulare).',
    });
  });

  it('skips invalid and extra addresses', async () => {
    const { elementId } = await setup(true, { notifyEmail: 'a@example.com, kaputt, b@example.com, c@example.com, d@example.com, e@example.com, f@example.com' });
    expect((await submit(elementId, GOOD)).statusCode).toBe(200);
    await vi.waitFor(() => expect(t.mails).toHaveLength(1));
    expect(t.mails[0]!.to).toBe('a@example.com, b@example.com, c@example.com, d@example.com, e@example.com');

    // Doppelte Adressen bekommen die Mail nur einmal
    await notifyEmail(' a@example.com,A@Example.com ,, b@example.com ');
    expect((await submit(elementId, GOOD, '198.51.100.20')).statusCode).toBe(200);
    await vi.waitFor(() => expect(t.mails).toHaveLength(2));
    expect(t.mails[1]!.to).toBe('a@example.com, b@example.com');
  });

  it('every language has every text', () => {
    for (const lang of UI_LANGUAGES) {
      const texts = FORM_MAIL_TEXTS[lang];
      expect(texts, lang).toBeTruthy();
      for (const key of ['subject', 'intro', 'open', 'yes', 'no'] as const) expect(texts[key]?.trim(), `${lang}.${key}`).toBeTruthy();
      for (const key of ['subject', 'intro'] as const) {
        expect(texts[key], lang).toContain('{page}');
        expect(texts[key], lang).toContain('{form}');
      }
    }
  });
});

describe('Formulare als eigene Einträge', () => {
  const formular = async (p: string) => (await deliver(p)).elements.find((e) => e.type === 'formular')!.data;

  it('liefert Felder, Knopf und Meldung des gewählten Formulars oben im Element aus – wie bisher', async () => {
    const { elementId, formId } = await setup(true, undefined, { submitLabel: 'Abschicken' });
    const data = await formular('/kontakt');
    expect(data.headline).toBe('Schreib uns');
    expect((data.fields as unknown[]).map((f) => ({ ...(f as object), _uid: undefined }))).toEqual(FIELDS.map((f) => ({ ...f, _uid: undefined })));
    expect(data.submitLabel).toBe('Abschicken');
    expect(data.success).toBe('Danke, wir melden uns!');
    // Die Quelle steht daneben
    expect(data.form).toMatchObject({ id: formId, type: FORM_TYPE, title: 'Kontaktformular' });
    // Formulare gehen nur über Seiten nach außen: nicht als Liste, nicht einzeln, nicht in der Suche
    expect((await t.app.inject({ method: 'GET', url: `/api/delivery/records/${FORM_TYPE}/${formId}` })).statusCode).toBe(404);
    expect((await t.app.inject({ method: 'GET', url: `/api/delivery/records/${FORM_TYPE}` })).statusCode).toBe(404);
    const found = (await t.app.inject({ method: 'GET', url: '/api/delivery/search?q=Kontaktformular' })).json() as { results: { kind: string }[] };
    expect(found.results.filter((r) => r.kind === 'record')).toEqual([]);

    // Unveröffentlichte Änderungen am Formular bleiben draußen – auch beim Absenden
    const changed = await api('PATCH', `/api/admin/records/${formId}`, { data: { name: 'Kontaktformular', fields: [...FIELDS, { label: 'Telefon', type: 'tel', required: true }], success: 'Neu!' } });
    expect(changed.statusCode, changed.body).toBe(200);
    expect((await formular('/kontakt')).fields).toHaveLength(4);
    const res = await submit(elementId, GOOD);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ ok: true, message: 'Danke, wir melden uns!' });

    // Nicht (mehr) veröffentlicht – z. B. nach der Umstellung auf einer Seite, die noch nicht erreichbar war: nichts zum
    // Ausfüllen, nichts wird angenommen
    t.ctx.db.prepare("UPDATE records SET status = 'draft', published_data = NULL WHERE id = ?").run(formId);
    expect(await formular('/kontakt')).toMatchObject({ form: null, fields: [], submitLabel: null, success: null });
    expect((await submit(elementId, GOOD, '198.51.100.30')).statusCode).toBe(404);
  });

  it('ein Formular auf mehreren Seiten – der Bereich zeigt, wo es steht', async () => {
    const { elementId, formId } = await setup();
    const produkte = await pageByPath('/produkte');
    const other = await api('POST', `/api/admin/pages/${produkte.id}/elements`, { type: 'formular', data: { form: formId } });
    expect((await api('POST', `/api/admin/pages/${produkte.id}/publish`, {})).statusCode).toBe(200);
    expect((await submit(elementId, GOOD)).statusCode).toBe(200);
    expect((await submit((other.json() as { id: number }).id, GOOD, '198.51.100.31')).statusCode).toBe(200);
    expect((await rows()).map((r) => [r.form, r._details!.find((d) => d.label === 'Seite')!.value]).sort()).toEqual([
      ['Kontaktformular', 'Kontakt'],
      ['Kontaktformular', 'Produkte'],
    ]);

    const forms = await rows('formulare');
    expect(forms).toEqual([{ id: formId, _to: `/records/${FORM_TYPE}/${formId}`, name: 'Kontaktformular', fields: 4, pages: 'Kontakt, Produkte', state: 'Live' }]);
    // Neues Formular: führt in den Editor für Formulare
    expect((await tab('formulare'))!.find((b) => b.type === 'actions')!.items).toEqual([{ to: `/records/${FORM_TYPE}/new`, label: 'Neues Formular', primary: true }]);
    // Formulare stehen nur hier – nicht zusätzlich unter „Datensätze“
    expect(((await api('GET', '/api/admin/record-types')).json() as { key: string }[]).map((x) => x.key)).not.toContain(FORM_TYPE);
  });

  it('schickt Einsendungen an die Adressen des Formulars – ohne eigene an die aus den Einstellungen', async () => {
    const { elementId, formId } = await setup(true, { notifyEmail: 'info@example.com' });
    const key = `form${formId}`;
    const block = (await tab('formulare'))!.find((b) => b.type === 'form')!;
    expect(block).toMatchObject({ title: 'Benachrichtigung per Mail', action: 'empfaenger' });
    expect(block.fields).toEqual([expect.objectContaining({ key, label: 'Kontaktformular', type: 'text' })]);
    expect(block.fields![0]!.placeholder).toContain('Einstellungen');

    // Geprüft wie in den Einstellungen: gültige Adressen, höchstens 5
    expect((await recipients({ [key]: 'kaputt' })).statusCode).toBe(422);
    expect((await recipients({ [key]: 'a@example.com, b@example.com, c@example.com, d@example.com, e@example.com, f@example.com' })).statusCode).toBe(422);
    const saved = await recipients({ [key]: 'vertrieb@example.com; Vertrieb@example.com' });
    expect(saved.statusCode, saved.body).toBe(200);
    expect((await tab('formulare'))!.find((b) => b.type === 'form')!.values).toEqual({ [key]: 'vertrieb@example.com' });
    expect(await stats()).toContainEqual({ label: 'Benachrichtigung', value: 'info@example.com', hint: '1 Formular schickt an eigene Adressen (Reiter „Formulare“).' });

    expect((await submit(elementId, GOOD)).statusCode).toBe(200);
    await vi.waitFor(() => expect(t.mails).toHaveLength(1));
    expect(t.mails[0]!.to).toBe('vertrieb@example.com');

    // Leer: Es gelten wieder die Adressen aus den Einstellungen
    expect((await recipients({ [key]: '' })).statusCode).toBe(200);
    expect((await submit(elementId, GOOD, '198.51.100.32')).statusCode).toBe(200);
    await vi.waitFor(() => expect(t.mails).toHaveLength(2));
    expect(t.mails[1]!.to).toBe('info@example.com');

    // Gelöschte Formulare nehmen ihre Adressen mit
    const other = await createForm({ name: 'Rückruf', fields: FIELDS });
    expect((await recipients({ [key]: '', [`form${other}`]: 'rueckruf@example.com' })).statusCode).toBe(200);
    expect((await api('DELETE', `/api/admin/records/${other}`)).statusCode).toBe(200);
    expect((await api('DELETE', `/api/admin/trash/${(t.ctx.db.prepare("SELECT id FROM trash WHERE kind = 'record'").get() as { id: number }).id}`)).statusCode).toBe(200);
    await view();
    expect(t.ctx.db.prepare('SELECT form_id FROM ext_forms_recipients').all()).toEqual([]);
  });

  it('Empfänger stehen nicht am Formular: Wer Formulare bearbeitet, kann keine Einsendungen an sich umleiten', async () => {
    const { elementId, formId } = await setup(true, { notifyEmail: 'info@example.com' });
    const produkte = await pageByPath('/produkte');
    const editor = await user('ed@example.com', ['pages.view', 'pages.edit', 'records.edit', 'records.publish'], [produkte.id]);
    const patched = await api('PATCH', `/api/admin/records/${formId}`, { data: { name: 'Kontaktformular', fields: FIELDS, notifyEmail: 'angreifer@example.com' } }, editor);
    expect(patched.statusCode, patched.body).toBe(200);
    expect((patched.json() as { data: Record<string, unknown> }).data).not.toHaveProperty('notifyEmail');
    expect((await api('POST', `/api/admin/records/${formId}/publish`, {}, editor)).statusCode).toBe(200);
    expect((await submit(elementId, GOOD)).statusCode).toBe(200);
    await vi.waitFor(() => expect(t.mails).toHaveLength(1));
    expect(t.mails[0]!.to).toBe('info@example.com');

    // Die Empfänger pflegt nur, wer Einsendungen sehen darf – und zwar für den ganzen Seitenbaum
    const key = `form${formId}`;
    expect((await view(editor)).tabs.find((x) => x.key === 'formulare')!.blocks.some((b) => b.type === 'form')).toBe(false);
    expect((await recipients({ [key]: 'angreifer@example.com' }, editor)).statusCode).toBe(422);
    const area = await user('bereich@example.com', ['pages.view', 'records.edit', 'ext.forms.view'], [produkte.id]);
    expect((await view(area)).tabs.find((x) => x.key === 'formulare')!.blocks.some((b) => b.type === 'form')).toBe(false);
    expect((await recipients({ [key]: 'angreifer@example.com' }, area)).statusCode).toBe(422);
    expect(t.ctx.db.prepare('SELECT * FROM ext_forms_recipients').all()).toEqual([]);
  });

  it('weist auf den ausgeschalteten Mail-Versand hin, auch wenn nur Formulare eigene Adressen haben', async () => {
    t = await createTestApp({ demo: true, extensions: [forms] });
    expect((await api('POST', '/api/admin/extensions/forms/enable')).statusCode).toBe(200);
    const formId = await createForm({ name: 'Kontaktformular', fields: FIELDS });
    expect((await recipients({ [`form${formId}`]: 'vertrieb@example.com' })).statusCode).toBe(200);
    expect(await stats()).toContainEqual(expect.objectContaining({ label: 'Benachrichtigung', value: 'Mail-Versand aus' }));
  });

  it('nimmt mit `lang` das Formular der veröffentlichten Übersetzung – ohne das der Standardsprache', async () => {
    t = await createTestApp({ demo: true, extensions: [forms] });
    expect((await api('POST', '/api/admin/extensions/forms/enable')).statusCode).toBe(200);
    const site = (await api('GET', '/api/admin/settings')).json() as Record<string, unknown>;
    expect((await api('PUT', '/api/admin/settings', { ...site, languages: [{ code: 'de', name: 'Deutsch' }, { code: 'en', name: 'English' }] })).statusCode).toBe(200);
    const a = await createForm({ name: 'Kontakt', fields: FIELDS });
    const b = await createForm({ name: 'Contact', fields: [{ label: 'Message', type: 'textarea', required: true }], success: 'Thanks!' });
    const kontakt = await pageByPath('/kontakt');
    const el = (await api('POST', `/api/admin/pages/${kontakt.id}/elements`, { type: 'formular', data: { form: a } })).json() as { id: number };
    expect((await api('PUT', `/api/admin/pages/${kontakt.id}/translations/en`, { title: 'Contact', slug: 'contact', status: 'published', meta: {} })).statusCode).toBe(200);
    expect((await api('PUT', `/api/admin/elements/${el.id}/translations/en`, { data: { form: b } })).statusCode).toBe(200);
    expect((await api('POST', `/api/admin/pages/${kontakt.id}/publish`, {})).statusCode).toBe(200);
    expect(((await deliver('/en/contact')).elements.find((e) => e.type === 'formular')!.data.fields as { label: string }[]).map((f) => f.label)).toEqual(['Message']);

    const en = await submit(el.id, { values: ['Hello there'], lang: 'en' });
    expect(en.statusCode, en.body).toBe(200);
    expect(en.json()).toEqual({ ok: true, message: 'Thanks!' });
    expect((await rows())[0]).toMatchObject({ form: 'Contact' });
    expect((await rows())[0]!._details).toContainEqual({ label: 'Message', value: 'Hello there' });
    // Ohne oder mit unbekannter Sprache: Formular der Standardsprache (wie bisher)
    expect((await submit(el.id, { values: ['Hello there'] }, '198.51.100.50')).statusCode).toBe(422);
    expect((await submit(el.id, { values: ['Hello there'], lang: 'xx' }, '198.51.100.51')).statusCode).toBe(422);
    expect((await submit(el.id, { values: ['Max', 'max@example.com', '', true], lang: 'xx' }, '198.51.100.52')).statusCode).toBe(200);
  });

  it('nimmt bei globalen Blöcken das Formular des Blocks – auch wenn es dort gewechselt wurde', async () => {
    const { formId } = await setup();
    const other = await createForm({ name: 'Rückruf', fields: [{ label: 'Telefon', type: 'tel', required: true }], success: 'Wir rufen an.' });
    const produkte = await pageByPath('/produkte');
    const el = (await api('POST', `/api/admin/pages/${produkte.id}/elements`, { type: 'formular', data: { form: formId } })).json() as { id: number };
    const block = (await api('POST', '/api/admin/blocks', { name: 'Formular', elementId: el.id })).json() as { id: number };
    expect((await api('POST', `/api/admin/pages/${produkte.id}/publish`, {})).statusCode).toBe(200);
    expect((await api('PATCH', `/api/admin/blocks/${block.id}`, { data: { form: other } })).statusCode).toBe(200);
    expect(((await deliver('/produkte')).elements.find((e) => e.type === 'formular')!.data.fields as { label: string }[]).map((f) => f.label)).toEqual(['Telefon']);
    const res = await submit(el.id, { values: ['0123 456'] });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ ok: true, message: 'Wir rufen an.' });
  });

  it('ein Formular, das noch auf Seiten steht, lässt sich weder löschen noch zurückziehen', async () => {
    const { page, elementId, formId } = await setup();
    const unpub = await api('POST', `/api/admin/records/${formId}/unpublish`, {});
    expect(unpub.statusCode).toBe(422);
    expect(unpub.json().message).toBe('Dieses Formular steht noch auf: Kontakt. Nimm es dort zuerst heraus.');
    expect((await api('DELETE', `/api/admin/records/${formId}`)).statusCode).toBe(422);
    // Aus dem Arbeitsstand entfernt, aber noch live: weiterhin in Gebrauch
    expect((await api('DELETE', `/api/admin/elements/${elementId}`)).statusCode).toBe(200);
    expect((await api('DELETE', `/api/admin/records/${formId}`)).json().message).toBe('Dieses Formular steht noch auf: Kontakt. Nimm es dort zuerst heraus.');
    expect((await api('POST', `/api/admin/pages/${page.id}/publish`, {})).statusCode).toBe(200);
    expect((await api('POST', `/api/admin/records/${formId}/unpublish`, {})).statusCode).toBe(200);
    expect((await api('DELETE', `/api/admin/records/${formId}`)).statusCode).toBe(200);
  });

  it('eine Seite mit einem noch nicht veröffentlichten Formular lässt sich nicht veröffentlichen', async () => {
    t = await createTestApp({ demo: true, extensions: [forms] });
    expect((await api('POST', '/api/admin/extensions/forms/enable')).statusCode).toBe(200);
    const draft = await createForm({ name: 'Bewerbung', fields: FIELDS }, false);
    const kontakt = await pageByPath('/kontakt');
    const el = (await api('POST', `/api/admin/pages/${kontakt.id}/elements`, { type: 'formular', data: { form: draft } })).json() as { id: number };
    const res = await api('POST', `/api/admin/pages/${kontakt.id}/publish`, {});
    expect(res.statusCode).toBe(422);
    expect(res.json().message).toBe('Das Formular „Bewerbung“ ist noch nicht veröffentlicht. Veröffentliche es zuerst unter „Formulare“.');
    // Ausgeblendet stört es nicht
    expect((await api('PATCH', `/api/admin/elements/${el.id}`, { hidden: true })).statusCode).toBe(200);
    expect((await api('POST', `/api/admin/pages/${kontakt.id}/publish`, {})).statusCode).toBe(200);
    expect((await api('PATCH', `/api/admin/elements/${el.id}`, { hidden: false })).statusCode).toBe(200);
    expect((await api('POST', `/api/admin/records/${draft}/publish`, {})).statusCode).toBe(200);
    expect((await api('POST', `/api/admin/pages/${kontakt.id}/publish`, {})).statusCode).toBe(200);
  });

  it('öffnet bei neuen Einsendungen den Reiter „Einsendungen“, sonst „Formulare“', async () => {
    t = await createTestApp({ demo: true, extensions: [forms] });
    expect((await api('POST', '/api/admin/extensions/forms/enable')).statusCode).toBe(200);
    const empty = await view();
    expect(empty.tabs.map((x) => [x.key, x.label, x.badge])).toEqual([
      ['formulare', 'Formulare', undefined],
      ['einsendungen', 'Einsendungen', undefined],
    ]);
    expect(empty.tab).toBe('formulare');
    // Noch keine Formulare: die zwei Schritte bis zum Formular auf der Website
    const intro = empty.tabs[0]!.blocks.find((b) => b.type === 'text')!.text!;
    expect(intro).toContain('Neues Formular');
    expect(intro).toContain('Element „Formular“');
    await t.close();

    const { elementId } = await setup();
    expect((await view()).tab).toBe('formulare');
    expect((await submit(elementId, GOOD)).statusCode).toBe(200);
    const unread = await view();
    expect(unread.tab).toBe('einsendungen');
    expect(unread.tabs.find((x) => x.key === 'einsendungen')!.badge).toBe(1);
    expect((await api('POST', `${MODULE}/actions/alle-gelesen`, {})).statusCode).toBe(200);
    expect((await view()).tab).toBe('formulare');
  });

  it('Formulare pflegt, wer Datensätze bearbeiten darf; Einsendungen sieht nur, wer das Recht dafür hat', async () => {
    const { elementId } = await setup();
    expect((await submit(elementId, GOOD)).statusCode).toBe(200);
    const sub = t.ctx.db.prepare('SELECT id FROM ext_forms_submissions').get() as { id: number };
    const editor = await user('red@example.com', ['pages.view', 'pages.edit', 'records.edit']);
    expect(((await api('GET', '/api/admin/modules', undefined, editor)).json() as { key: string }[]).map((m) => m.key)).toEqual(['einsendungen']);
    expect((await view(editor)).tabs.map((x) => x.key)).toEqual(['formulare']);
    expect((await api('POST', `${MODULE}/actions/gelesen`, { row: sub.id }, editor)).statusCode).toBe(422);
    expect((await api('POST', `${MODULE}/actions/alle-gelesen`, {}, editor)).statusCode).toBe(422);
    expect(t.ctx.db.prepare('SELECT is_read FROM ext_forms_submissions').get()).toEqual({ is_read: 0 });

    const reader = await user('lesen@example.com', ['ext.forms.view']);
    expect((await view(reader)).tabs.map((x) => x.key)).toEqual(['einsendungen']);

    // Mit Seitenbereich: Seiten anderer Bereiche erscheinen nicht mit Titel
    const produkte = await pageByPath('/produkte');
    const area = await user('bereich@example.com', ['pages.view', 'records.edit', 'ext.forms.view'], [produkte.id]);
    const own = (await rows('formulare'))[0]!;
    expect(own.pages).toBe('Kontakt');
    const theirs = (await view(area)).tabs.find((x) => x.key === 'formulare')!.blocks.find((b) => b.type === 'table')!.rows![0]!;
    expect(theirs.pages).not.toContain('Kontakt');
    expect(theirs.pages).toBe('1 Seite in einem anderen Bereich');
    expect((await view(area)).tabs.find((x) => x.key === 'einsendungen')!.blocks.find((b) => b.type === 'table')!.rows).toEqual([]);
  });
});

describe('Umstellung bestehender Formulare (bis Version 1.x: Felder im Element)', () => {
  const copies: string[] = [];
  afterEach(() => {
    for (const f of copies.splice(0)) fs.rmSync(f, { force: true });
  });
  /** Neustart mit derselben Datenbank – dabei läuft die Umstellung */
  async function restart(config: Record<string, unknown> = {}) {
    const file = path.join(os.tmpdir(), `elysium-forms-${process.pid}-${Date.now()}-${copies.length}.sqlite`);
    copies.push(file);
    t.ctx.db.exec(`VACUUM INTO '${file}'`);
    await t.close();
    t = await createTestApp({ install: false, extensions: [forms], config: { dbFile: file, ...config } });
    t.token = await t.login(ADMIN.email, ADMIN.password);
  }
  const sha1 = (s: string) => createHash('sha1').update(s).digest('hex');
  /** Element anlegen – die Daten aus Version 1.x kommen später direkt in die Datenbank (über das Backend geht das nicht mehr) */
  async function element(pageId: number) {
    const el = await api('POST', `/api/admin/pages/${pageId}/elements`, { type: 'formular' });
    expect(el.statusCode, el.body).toBe(200);
    return (el.json() as { id: number }).id;
  }
  /** Stand wie unter Version 1.x: Felder im Element – im Arbeitsstand und/oder in der veröffentlichten Fassung */
  function legacy(pageId: number, elementId: number, opts: { work?: Record<string, unknown>; live?: Record<string, unknown>; liveTr?: Record<string, Record<string, unknown>> }) {
    if (opts.work) t.ctx.db.prepare('UPDATE content_elements SET data = ? WHERE id = ?').run(JSON.stringify(opts.work), elementId);
    if (opts.live) {
      const v = t.ctx.db.prepare('SELECT v.id, v.snapshot FROM pages p JOIN page_versions v ON v.id = p.live_version_id WHERE p.id = ?').get(pageId) as { id: number; snapshot: string };
      const snap = JSON.parse(v.snapshot) as { elements: { id: number; data: unknown; translations?: Record<string, unknown> }[] };
      const el = snap.elements.find((e) => e.id === elementId)!;
      el.data = opts.live;
      if (opts.liveTr) el.translations = opts.liveTr;
      t.ctx.db.prepare('UPDATE page_versions SET snapshot = ? WHERE id = ?').run(JSON.stringify(snap), v.id);
    }
  }
  const old = (labels: string[], extra: Record<string, unknown> = {}) => ({
    fields: labels.map((label, i) => ({ _uid: `f${i}${label.length}`, label, type: i === 1 ? 'email' : 'text', required: i === 0 })),
    success: 'Danke!',
    ...extra,
  });
  const changed = (pageId: number) => (t.ctx.db.prepare('SELECT content_changed AS c FROM pages WHERE id = ?').get(pageId) as { c: number }).c;
  const versions = (pageId: number) => (t.ctx.db.prepare('SELECT COUNT(*) AS c FROM page_versions WHERE page_id = ?').get(pageId) as { c: number }).c;
  const formRecords = () => t.ctx.db.prepare('SELECT id, data, published_data, status FROM records WHERE type_key = ? ORDER BY id').all(FORM_TYPE) as { id: number; data: string; published_data: string | null; status: string }[];
  const nameOf = (r: { data: string }) => (JSON.parse(r.data) as { name: string }).name;
  const labels = (json: string | null) => (JSON.parse(json ?? '{}') as { fields?: { label: string }[] }).fields?.map((f) => f.label);

  async function legacySite() {
    t = await createTestApp({ demo: true, extensions: [forms] });
    expect((await api('POST', '/api/admin/extensions/forms/enable')).statusCode).toBe(200);
    const site = (await api('GET', '/api/admin/settings')).json() as Record<string, unknown>;
    expect((await api('PUT', '/api/admin/settings', { ...site, languages: [{ code: 'de', name: 'Deutsch' }, { code: 'en', name: 'English' }] })).statusCode).toBe(200);
    const kontakt = await pageByPath('/kontakt');
    const produkte = await pageByPath('/produkte');
    const draft = (await api('POST', '/api/admin/pages', { title: 'Rückruf', slug: 'rueckruf', parentId: null })).json() as { id: number };
    const broken = (await api('POST', '/api/admin/pages', { title: 'Kaputt', slug: 'kaputt', parentId: null })).json() as { id: number };
    const kontaktEl = await element(kontakt.id);
    const produkteEl = await element(produkte.id);
    const draftEl = await element(draft.id);
    const brokenEl = await element(broken.id);
    expect((await api('PUT', `/api/admin/pages/${produkte.id}/translations/en`, { title: 'Products', slug: 'products', status: 'published', meta: {} })).statusCode).toBe(200);
    for (const p of [kontakt.id, produkte.id, broken.id]) expect((await api('POST', `/api/admin/pages/${p}/publish`, {})).statusCode).toBe(200);

    // Kontakt: live mit zwei Feldern, im Arbeitsstand schon ein drittes (noch nicht veröffentlicht)
    legacy(kontakt.id, kontaktEl, { live: { headline: 'Schreib uns', ...old(['Name', 'E-Mail']) }, work: { headline: 'Schreib uns', ...old(['Name', 'E-Mail', 'Telefon']) } });
    t.ctx.db.prepare('UPDATE pages SET content_changed = 1 WHERE id = ?').run(kontakt.id);
    // Eine alte Einsendung dazu – und eine, deren Element es nicht mehr gibt
    const insertSubmission = t.ctx.db.prepare('INSERT INTO ext_forms_submissions (element_id, page_id, page_title, data, created_at) VALUES (?, ?, ?, ?, ?)');
    insertSubmission.run(kontaktEl, kontakt.id, 'Kontakt', JSON.stringify([{ label: 'Name', value: 'Alt' }]), new Date().toISOString());
    insertSubmission.run(99999, kontakt.id, 'Kontakt', JSON.stringify([{ label: 'Name', value: 'Weg' }]), new Date(Date.now() - 60_000).toISOString());

    // Produkte: ohne Überschrift, mit englischer Übersetzung, alles veröffentlicht
    const english = old(['Your name', 'Email'], { success: 'Thanks!' });
    legacy(produkte.id, produkteEl, { work: old(['Name', 'E-Mail']), live: old(['Name', 'E-Mail']), liveTr: { en: english } });
    t.ctx.db
      .prepare('INSERT INTO element_translations (element_id, lang, data, source_hash, updated_by, updated_at) VALUES (?, ?, ?, ?, NULL, ?)')
      .run(produkteEl, 'en', JSON.stringify(english), sha1(JSON.stringify(old(['Name', 'E-Mail']))), new Date().toISOString());

    // Entwurf: nie veröffentlicht
    legacy(draft.id, draftEl, { work: { headline: 'Rückruf', ...old(['Telefon']) } });

    // Kaputt: eine Feldart, die es nicht gibt – die Umstellung scheitert, das Formular nimmt trotzdem weiter an
    const kaputt = { headline: 'Kaputt', fields: [{ label: 'Wunsch', type: 'radio', required: true }], success: 'Ok' };
    legacy(broken.id, brokenEl, { work: kaputt, live: kaputt });

    return { kontakt, kontaktEl, produkte, produkteEl, draft, draftEl, broken, brokenEl, kontaktVersions: versions(kontakt.id), produkteVersions: versions(produkte.id) };
  }

  it('stellt beim Start um: Live bleibt live, Entwürfe bleiben Entwürfe, nichts Unveröffentlichtes geht raus', async () => {
    const s = await legacySite();
    await restart();

    const recs = formRecords();
    expect(recs.map(nameOf)).toEqual(['Schreib uns', 'Formular – Produkte', 'Formular – Produkte (English)', 'Rückruf']);
    const [kontaktForm, produkteForm, englishForm, draftForm] = recs;

    // Kontakt: veröffentlicht ist, was live war; die unveröffentlichte Änderung ist Arbeitsstand des Formulars
    expect(kontaktForm!.status).toBe('published');
    expect(labels(kontaktForm!.published_data)).toEqual(['Name', 'E-Mail']);
    expect(labels(kontaktForm!.data)).toEqual(['Name', 'E-Mail', 'Telefon']);
    expect((await deliver('/kontakt')).elements.find((e) => e.type === 'formular')!.data).toMatchObject({ headline: 'Schreib uns', success: 'Danke!' });
    expect(((await deliver('/kontakt')).elements.find((e) => e.type === 'formular')!.data.fields as { label: string; _uid: string }[]).map((f) => [f.label, f._uid])).toEqual([
      ['Name', 'f04'],
      ['E-Mail', 'f16'],
    ]);
    // Element: Arbeitsstand und veröffentlichter Stand zeigen auf das Formular; „Änderungen offen“ bleibt, wie es war
    const work = JSON.parse((t.ctx.db.prepare('SELECT data FROM content_elements WHERE id = ?').get(s.kontaktEl) as { data: string }).data) as Record<string, unknown>;
    expect(work).toEqual({ headline: 'Schreib uns', form: kontaktForm!.id });
    // Die offene Änderung steckt jetzt im Formular: Die Seite selbst hat nichts mehr offen, der Bereich zeigt es am Formular
    expect(changed(s.kontakt.id)).toBe(0);
    expect((await rows('formulare')).find((r) => r.name === 'Schreib uns')).toMatchObject({ state: 'Live · Änderungen offen' });
    expect(versions(s.kontakt.id)).toBe(s.kontaktVersions + 1);
    expect(changed(s.produkte.id)).toBe(0);

    // Absenden nimmt den veröffentlichten Stand, die alte Einsendung gehört jetzt zum Formular
    expect((await submit(s.kontaktEl, { values: ['Max', 'max@example.com'] })).statusCode).toBe(200);
    expect((await rows()).map((r) => r.form)).toEqual(['Schreib uns', '–', 'Schreib uns']);

    // Übersetzung: eigenes Formular mit den englischen Bezeichnungen, die Übersetzung gilt weiter als aktuell
    expect(produkteForm!.status).toBe('published');
    expect(englishForm!.status).toBe('published');
    expect(labels(englishForm!.published_data)).toEqual(['Your name', 'Email']);
    const en = (await deliver('/en/products')).elements.find((e) => e.type === 'formular')!.data;
    expect((en.fields as { label: string }[]).map((f) => f.label)).toEqual(['Your name', 'Email']);
    expect(en.success).toBe('Thanks!');
    expect(((await api('GET', `/api/admin/pages/${s.produkte.id}/translations/en`)).json() as { outdated: number[] }).outdated).toEqual([]);

    // Nie veröffentlicht: das Formular ist ein Entwurf
    expect(draftForm!.status).toBe('draft');

    // Gescheitert: Die Seite bleibt, wie sie war, zeigt ihre Felder weiter und nimmt weiter an
    expect(JSON.parse((t.ctx.db.prepare('SELECT data FROM content_elements WHERE id = ?').get(s.brokenEl) as { data: string }).data)).toHaveProperty('fields');
    expect((await deliver('/kaputt')).elements.find((e) => e.type === 'formular')!.data).toMatchObject({
      headline: 'Kaputt',
      form: null,
      fields: [{ label: 'Wunsch', type: 'text', required: true }],
      success: 'Ok',
    });
    expect((await submit(s.brokenEl, { values: ['Blau'] }, '198.51.100.40')).statusCode).toBe(200);
    expect((await rows())[0]).toMatchObject({ form: 'Kaputt' });
    expect((await rows())[0]!._details).toContainEqual({ label: 'Seite', value: 'Kaputt' });

    // Einsendungen ohne Element (gelöscht): einmal als „kein Formular“ vermerkt, danach nicht mehr gesucht
    expect(t.ctx.db.prepare('SELECT form_id, form_name FROM ext_forms_submissions WHERE element_id = 99999').get()).toEqual({ form_id: 0, form_name: '' });

    // Läuft bei jedem Start – ein zweites Mal ändert nichts
    const before = { records: formRecords().length, versions: versions(s.kontakt.id) };
    await restart();
    expect({ records: formRecords().length, versions: versions(s.kontakt.id) }).toEqual(before);
  });

  it('stellt globale Blöcke und Vorlagen um – und Seiten, die eine ältere Fassung zurückbringen', async () => {
    const s = await legacySite();
    // Globaler Block mit einem Formular, eingebunden auf einer veröffentlichten Seite
    const service = (await api('POST', '/api/admin/pages', { title: 'Service', slug: 'service', parentId: null })).json() as { id: number };
    const block = (await api('POST', '/api/admin/blocks', { name: 'Anfrage', elementId: await element(service.id) })).json() as { id: number };
    expect((await api('POST', `/api/admin/pages/${service.id}/publish`, {})).statusCode).toBe(200);
    const blockData = { headline: 'Anfrage', ...old(['Name', 'E-Mail', 'Firma']) };
    t.ctx.db.prepare('UPDATE blocks SET data = ?, translations = ? WHERE id = ?').run(JSON.stringify(blockData), '{}', block.id);
    // Vorlage mit dem Formular vom Entwurf „Rückruf“
    expect((await api('POST', '/api/admin/templates', { name: 'Rückruf-Seite', pageId: s.draft.id })).statusCode).toBe(200);
    const tpl = t.ctx.db.prepare('SELECT id, elements FROM templates').get() as { id: number; elements: string };
    const elements = JSON.parse(tpl.elements) as { type: string; data: unknown }[];
    elements.find((e) => e.type === 'formular')!.data = { headline: 'Rückruf', ...old(['Telefon', 'Uhrzeit']) };
    t.ctx.db.prepare('UPDATE templates SET elements = ? WHERE id = ?').run(JSON.stringify(elements), tpl.id);

    await restart();
    const byName = new Map(formRecords().map((r) => [nameOf(r), r]));
    // Block: auf einer veröffentlichten Seite in Gebrauch – also live
    const anfrage = byName.get('Anfrage')!;
    expect(anfrage.status).toBe('published');
    expect(labels(anfrage.published_data)).toEqual(['Name', 'E-Mail', 'Firma']);
    expect(JSON.parse((t.ctx.db.prepare('SELECT data FROM blocks WHERE id = ?').get(block.id) as { data: string }).data)).toEqual({ headline: 'Anfrage', form: anfrage.id });
    expect((await deliver('/service')).elements.find((e) => e.type === 'formular')!.data).toMatchObject({ headline: 'Anfrage', success: 'Danke!' });
    expect((await rows('formulare')).find((r) => r.name === 'Anfrage')).toMatchObject({ pages: 'Service', state: 'Live' });
    // Vorlage: als Entwurf, mit eindeutigem Namen
    const vorlage = byName.get('Rückruf – Vorlage „Rückruf-Seite“')!;
    expect(vorlage.status).toBe('draft');
    expect(labels(vorlage.data)).toEqual(['Telefon', 'Uhrzeit']);
    expect(JSON.parse((t.ctx.db.prepare('SELECT elements FROM templates WHERE id = ?').get(tpl.id) as { elements: string }).elements)[0].data).toMatchObject({ form: vorlage.id });

    // Ältere Fassung von „Kontakt“ (noch mit Feldern im Element) wiederherstellen und veröffentlichen: dasselbe Formular
    const count = formRecords().length;
    const oldVersion = t.ctx.db.prepare('SELECT id FROM page_versions WHERE page_id = ? AND number = ?').get(s.kontakt.id, s.kontaktVersions) as { id: number };
    expect((await api('POST', `/api/admin/versions/${oldVersion.id}/restore`, {})).statusCode).toBe(200);
    expect((await api('POST', `/api/admin/pages/${s.kontakt.id}/publish`, {})).statusCode).toBe(200);
    expect(formRecords()).toHaveLength(count);
    const live = (await deliver('/kontakt')).elements.find((e) => e.type === 'formular')!.data;
    expect((live.form as { title: string }).title).toBe('Schreib uns');
    expect(live.fields).toHaveLength(2);
    expect(JSON.parse((t.ctx.db.prepare('SELECT data FROM content_elements WHERE id = ?').get(s.kontaktEl) as { data: string }).data)).not.toHaveProperty('fields');
  });

  it('veröffentlicht ein Formular nur, wenn Besucher es bisher sehen konnten', async () => {
    const s = await legacySite();
    // Veröffentlicht, aber unter einer nicht veröffentlichten Seite: für Besucher nicht erreichbar
    const parent = (await api('POST', '/api/admin/pages', { title: 'Intern', slug: 'intern', parentId: null })).json() as { id: number };
    const child = (await api('POST', '/api/admin/pages', { title: 'Phoenix', slug: 'phoenix', parentId: parent.id })).json() as { id: number };
    const childEl = await element(child.id);
    expect((await api('POST', `/api/admin/pages/${child.id}/publish`, {})).statusCode).toBe(200);
    legacy(child.id, childEl, { work: { headline: 'Budget', ...old(['Budget']) }, live: { headline: 'Budget', ...old(['Budget']) } });

    // Globaler Block, der nur im Arbeitsstand einer veröffentlichten Seite steckt (live noch nicht)
    const block = (await api('POST', '/api/admin/blocks', { name: 'Neu', type: 'formular' })).json() as { id: number };
    t.ctx.db.prepare('UPDATE blocks SET data = ? WHERE id = ?').run(JSON.stringify({ headline: 'Vorab', ...old(['Name']) }), block.id);
    const linked = await element(s.produkte.id);
    t.ctx.db.prepare('UPDATE content_elements SET settings = ? WHERE id = ?').run(JSON.stringify({ blockId: block.id }), linked);

    await restart();
    const byName = new Map(formRecords().map((r) => [nameOf(r), r]));
    expect(byName.get('Budget')!.status).toBe('draft');
    expect(byName.get('Vorab')!.status).toBe('draft');
    expect(byName.get('Schreib uns')!.status).toBe('published');
  });

  it('eine nie veröffentlichte Übersetzung bekommt ein Formular als Entwurf', async () => {
    const s = await legacySite();
    const work = (t.ctx.db.prepare('SELECT data FROM content_elements WHERE id = ?').get(s.kontaktEl) as { data: string }).data;
    t.ctx.db
      .prepare('INSERT INTO element_translations (element_id, lang, data, source_hash, updated_by, updated_at) VALUES (?, ?, ?, ?, NULL, ?)')
      .run(s.kontaktEl, 'en', JSON.stringify({ headline: 'Write to us', ...old(['Your name', 'Email', 'Phone']) }), sha1(work), new Date().toISOString());
    await restart();
    const english = formRecords().find((r) => nameOf(r) === 'Schreib uns (English)')!;
    expect(english.status).toBe('draft');
    expect(english.published_data).toBeNull();
    expect(labels(english.data)).toEqual(['Your name', 'Email', 'Phone']);
    // Die Übersetzung ist noch nicht veröffentlicht: Die Seite hat weiterhin etwas offen
    expect(changed(s.kontakt.id)).toBe(1);
  });

  it('ein altes Element, das (noch) nicht umgestellt ist, wird ausgeliefert, wie es angenommen wird', async () => {
    t = await createTestApp({ demo: true, extensions: [forms] });
    expect((await api('POST', '/api/admin/extensions/forms/enable')).statusCode).toBe(200);
    const kontakt = await pageByPath('/kontakt');
    const el = await element(kontakt.id);
    expect((await api('POST', `/api/admin/pages/${kontakt.id}/publish`, {})).statusCode).toBe(200);
    await view(); // Umstellung ist durch
    legacy(kontakt.id, el, { live: { headline: 'Alt', ...old(['Name']) }, work: { headline: 'Alt', ...old(['Name']) } });
    const data = (await deliver('/kontakt')).elements.find((e) => e.type === 'formular')!.data;
    expect(data).toMatchObject({ headline: 'Alt', form: null, fields: [{ _uid: 'f04', label: 'Name', type: 'text', required: true }], submitLabel: null, success: 'Danke!' });
    expect((await submit(el, { values: ['Max'] })).statusCode).toBe(200);
  });

  it('stellt Seiten um, die aus dem Papierkorb zurückkommen', async () => {
    t = await createTestApp({ demo: true, extensions: [forms] });
    expect((await api('POST', '/api/admin/extensions/forms/enable')).statusCode).toBe(200);
    const kontakt = await pageByPath('/kontakt');
    const el = await element(kontakt.id);
    expect((await api('POST', `/api/admin/pages/${kontakt.id}/publish`, {})).statusCode).toBe(200);
    legacy(kontakt.id, el, { live: { headline: 'Alt', ...old(['Name']) }, work: { headline: 'Alt', ...old(['Name']) } });
    // Vor dem Update gelöscht – im Papierkorb steht die alte Form
    expect((await api('DELETE', `/api/admin/pages/${kontakt.id}`)).statusCode).toBe(200);
    await restart();
    expect(formRecords()).toEqual([]);
    const entry = ((await api('GET', '/api/admin/trash')).json() as { entries: { id: number; title: string }[] }).entries.find((e) => e.title === 'Kontakt')!;
    expect((await api('POST', `/api/admin/trash/${entry.id}/restore`, {})).statusCode).toBe(200);
    await vi.waitFor(() => expect(formRecords().map(nameOf)).toEqual(['Alt']));
    expect(JSON.parse((t.ctx.db.prepare('SELECT data FROM content_elements WHERE id = ?').get(el) as { data: string }).data)).toEqual({ headline: 'Alt', form: formRecords()[0]!.id });
    expect((await submit(el, { values: ['Max'] })).statusCode).toBe(200);
  });

  it('stellt Formulare aus einer Exportdatei von Version 1.x beim Import um', async () => {
    t = await createTestApp({ demo: true, extensions: [forms] });
    expect((await api('POST', '/api/admin/extensions/forms/enable')).statusCode).toBe(200);
    const bundle = {
      format: 'elysium-export',
      version: 1,
      exportedAt: new Date().toISOString(),
      languages: [{ code: 'de', name: 'Deutsch' }, { code: 'en', name: 'English' }],
      contentTypes: [],
      media: [],
      records: [],
      redirects: [],
      pages: [
        {
          id: 1, parentId: null, sorting: 0, title: 'Anfrage', slug: 'anfrage', kind: 'page', status: 'published', hiddenInNav: false, isHome: false, meta: {},
          translations: [],
          elements: [
            {
              id: 7, type: 'formular', sorting: 0, hidden: false, settings: {},
              data: { headline: 'Anfrage', ...old(['Name', 'E-Mail']) },
              translations: [{ lang: 'en', data: { headline: 'Request', ...old(['Your name', 'Email']) } }],
            },
          ],
        },
      ],
    };
    const boundary = '----elysium';
    const payload = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="mode"\r\n\r\nreplace\r\n`),
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="x.json"\r\nContent-Type: application/json\r\n\r\n`),
      Buffer.from(JSON.stringify(bundle)),
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const res = await t.req({ method: 'POST', url: '/api/admin/import', cookie: t.token, headers: { 'content-type': `multipart/form-data; boundary=${boundary}` }, payload });
    expect(res.statusCode, res.body).toBe(200);
    const recs = formRecords();
    expect(recs.map(nameOf)).toEqual(['Anfrage', 'Anfrage (English)']);
    expect(recs[0]!.status).toBe('published');
    expect(labels(recs[0]!.published_data)).toEqual(['Name', 'E-Mail']);
    // Die Übersetzung der Seite war nicht veröffentlicht: ihr Formular ist ein Entwurf
    expect(recs[1]!.status).toBe('draft');
    expect(labels(recs[1]!.data)).toEqual(['Your name', 'Email']);
    const data = (await deliver('/anfrage')).elements.find((e) => e.type === 'formular')!.data;
    expect((data.fields as { label: string }[]).map((f) => f.label)).toEqual(['Name', 'E-Mail']);
  });

  it('läuft auch im Probelauf eines Updates (an einer Kopie) ohne Fehler', async () => {
    const s = await legacySite();
    await restart({ trial: true });
    const ext = ((await api('GET', '/api/admin/extensions')).json() as { name: string; error: string | null }[]).find((e) => e.name === 'forms')!;
    expect(ext.error).toBeNull();
    expect(formRecords()).toHaveLength(4);
    expect((await deliver('/kontakt')).elements.find((e) => e.type === 'formular')!.data.fields).toHaveLength(2);
    expect(t.mails).toHaveLength(0);
    expect(s.kontaktEl).toBeGreaterThan(0);
  });
});

describe('Einleitung als Richtext (bis 0.9: einfacher Text)', () => {
  const copies: string[] = [];
  afterEach(() => {
    for (const f of copies.splice(0)) fs.rmSync(f, { force: true });
  });
  async function restart() {
    const file = path.join(os.tmpdir(), `elysium-forms-intro-${process.pid}-${Date.now()}-${copies.length}.sqlite`);
    copies.push(file);
    t.ctx.db.exec(`VACUUM INTO '${file}'`);
    await t.close();
    t = await createTestApp({ install: false, extensions: [forms], config: { dbFile: file } });
    t.token = await t.login(ADMIN.email, ADMIN.password);
  }
  const sha1 = (s: string) => createHash('sha1').update(s).digest('hex');
  const p = (...content: unknown[]) => ({ type: 'paragraph', content });
  const txt = (text: string, marks?: unknown[]) => ({ type: 'text', text, ...(marks ? { marks } : {}) });
  const OLD = 'Schreib uns gern.\nWir antworten schnell.\n\nAuch am Wochenende.';
  const CONVERTED = { type: 'doc', content: [p(txt('Schreib uns gern.'), { type: 'hardBreak' }, txt('Wir antworten schnell.')), p(txt('Auch am Wochenende.'))] };
  const admin = async (pageId: number, elementId: number) =>
    ((await api('GET', `/api/admin/pages/${pageId}`)).json() as { elements: { id: number; data: Record<string, unknown> }[] }).elements.find((e) => e.id === elementId)!.data;
  const formular = async (path: string) => (await deliver(path)).elements.find((e) => e.type === 'formular')!.data;

  it('liefert die Einleitung als Richtext – und für Websites aus 0.9 weiter als Text', async () => {
    const { page, elementId, formId } = await setup();
    const doc = { type: 'doc', content: [p(txt('Wir freuen uns '), txt('sehr', [{ type: 'bold' }]), txt('.')), p(txt('Zweiter Absatz.'))] };
    expect((await api('PATCH', `/api/admin/elements/${elementId}`, { data: { headline: 'Schreib uns', text: doc, form: formId } })).statusCode).toBe(200);
    expect((await api('POST', `/api/admin/pages/${page.id}/publish`, {})).statusCode).toBe(200);
    const data = await formular('/kontakt');
    expect(data.text).toEqual(doc);
    expect(data.intro).toBe('Wir freuen uns sehr.\n\nZweiter Absatz.');
    // Ohne Einleitung: nichts
    expect((await api('PATCH', `/api/admin/elements/${elementId}`, { data: { headline: 'Schreib uns', text: null, form: formId } })).statusCode).toBe(200);
    expect((await api('POST', `/api/admin/pages/${page.id}/publish`, {})).statusCode).toBe(200);
    expect(await formular('/kontakt')).toMatchObject({ text: null, intro: null });
  });

  it('übernimmt Einleitungen aus 0.9 – Arbeitsstand, Übersetzung, Block, Vorlage und veröffentlichte Fassung', async () => {
    const { page, elementId, formId } = await setup();
    const site = (await api('GET', '/api/admin/settings')).json() as Record<string, unknown>;
    expect((await api('PUT', '/api/admin/settings', { ...site, languages: [{ code: 'de', name: 'Deutsch' }, { code: 'en', name: 'English' }] })).statusCode).toBe(200);
    const tpl = await api('POST', '/api/admin/templates', { name: 'Kontakt', pageId: page.id });
    expect(tpl.statusCode, tpl.body).toBe(200);
    const block = await api('POST', '/api/admin/blocks', { name: 'Kontaktblock', elementId });
    expect(block.statusCode, block.body).toBe(200);
    const blockId = (block.json() as { id: number }).id;

    // Stand wie unter 0.9: „intro“ als einfacher Text – überall, wo Daten des Elements liegen
    const old = { headline: 'Schreib uns', intro: OLD, form: formId };
    const oldJson = JSON.stringify(old);
    t.ctx.db.prepare('UPDATE content_elements SET data = ? WHERE id = ?').run(oldJson, elementId);
    const en = JSON.stringify({ headline: 'Write to us', intro: 'Hello!', form: formId });
    t.ctx.db.prepare('INSERT INTO element_translations (element_id, lang, data, source_hash, updated_by, updated_at) VALUES (?, ?, ?, ?, NULL, ?)').run(elementId, 'en', en, sha1(oldJson), new Date().toISOString());
    const v = t.ctx.db.prepare('SELECT v.id, v.snapshot FROM pages p JOIN page_versions v ON v.id = p.live_version_id WHERE p.id = ?').get(page.id) as { id: number; snapshot: string };
    const snap = JSON.parse(v.snapshot) as { elements: { id: number; data: unknown }[] };
    snap.elements.find((e) => e.id === elementId)!.data = old;
    t.ctx.db.prepare('UPDATE page_versions SET snapshot = ? WHERE id = ?').run(JSON.stringify(snap), v.id);
    t.ctx.db.prepare('UPDATE blocks SET data = ?, translations = ? WHERE id = ?').run(oldJson, JSON.stringify({ en: JSON.parse(en) }), blockId);
    const tplRow = t.ctx.db.prepare('SELECT id, elements FROM templates').get() as { id: number; elements: string };
    const tplElements = JSON.parse(tplRow.elements) as { type: string; data: unknown }[];
    for (const e of tplElements) if (e.type === 'formular') e.data = old;
    t.ctx.db.prepare('UPDATE templates SET elements = ? WHERE id = ?').run(JSON.stringify(tplElements), tplRow.id);

    const changedBefore = (t.ctx.db.prepare('SELECT content_changed AS c FROM pages WHERE id = ?').get(page.id) as { c: number }).c;
    await restart();
    // Arbeitsstand: im Backend steht die Einleitung als Richtext – Zeilenumbrüche und Absätze bleiben
    const work = await admin(page.id, elementId);
    expect(work.text).toEqual(CONVERTED);
    expect(work.intro).toBeUndefined();
    // Übersetzung umgestellt – und passt weiter zum Original (sonst hieße sie „Original geändert“)
    const tr = t.ctx.db.prepare("SELECT data, source_hash FROM element_translations WHERE element_id = ? AND lang = 'en'").get(elementId) as { data: string; source_hash: string };
    expect(JSON.parse(tr.data).text).toEqual({ type: 'doc', content: [p(txt('Hello!'))] });
    const workJson = (t.ctx.db.prepare('SELECT data FROM content_elements WHERE id = ?').get(elementId) as { data: string }).data;
    expect(tr.source_hash).toBe(sha1(workJson));
    // Block und Vorlage
    const b = t.ctx.db.prepare('SELECT data, translations FROM blocks WHERE id = ?').get(blockId) as { data: string; translations: string };
    expect(JSON.parse(b.data).text).toEqual(CONVERTED);
    expect(JSON.parse(b.translations).en.text).toEqual({ type: 'doc', content: [p(txt('Hello!'))] });
    const tplAfter = JSON.parse((t.ctx.db.prepare('SELECT elements FROM templates WHERE id = ?').get(tplRow.id) as { elements: string }).elements) as { type: string; data: Record<string, unknown> }[];
    expect(tplAfter.find((e) => e.type === 'formular')!.data.text).toEqual(CONVERTED);
    // Inhaltlich hat sich nichts geändert: Offene Änderungen der Seite bleiben, wie sie waren
    expect((t.ctx.db.prepare('SELECT content_changed AS c FROM pages WHERE id = ?').get(page.id) as { c: number }).c).toBe(changedBefore);

    // Veröffentlichte Fassung (noch im alten Stand gespeichert): wird genauso ausgeliefert
    const data = await formular('/kontakt');
    expect(data.text).toEqual(CONVERTED);
    expect(data.intro).toBe(OLD);
  });

  it('eine wiederhergestellte Version aus 0.9 bringt ihre Einleitung mit', async () => {
    const { page, elementId, formId } = await setup();
    const v = t.ctx.db.prepare('SELECT v.id, v.snapshot FROM pages p JOIN page_versions v ON v.id = p.live_version_id WHERE p.id = ?').get(page.id) as { id: number; snapshot: string };
    const snap = JSON.parse(v.snapshot) as { elements: { id: number; data: unknown }[] };
    snap.elements.find((e) => e.id === elementId)!.data = { headline: 'Schreib uns', intro: OLD, form: formId };
    t.ctx.db.prepare('UPDATE page_versions SET snapshot = ? WHERE id = ?').run(JSON.stringify(snap), v.id);
    expect((await api('POST', `/api/admin/versions/${v.id}/restore`, {})).statusCode).toBe(200);
    await vi.waitFor(async () => expect((await admin(page.id, elementId)).text).toEqual(CONVERTED));
  });

  /** Live-Fassung in den Stand von 0.9 bringen: `data` ersetzt die Daten des Elements, `en` seine Übersetzung */
  function oldLive(pageId: number, elementId: number, data: unknown, en?: unknown) {
    const v = t.ctx.db.prepare('SELECT v.id, v.snapshot FROM pages p JOIN page_versions v ON v.id = p.live_version_id WHERE p.id = ?').get(pageId) as { id: number; snapshot: string };
    const snap = JSON.parse(v.snapshot) as { elements: { id: number; data: unknown; translations: Record<string, unknown> }[] };
    const el = snap.elements.find((e) => e.id === elementId)!;
    el.data = data;
    if (en) el.translations = { en };
    t.ctx.db.prepare('UPDATE page_versions SET snapshot = ? WHERE id = ?').run(JSON.stringify(snap), v.id);
  }

  it('„Änderungen verwerfen“ bringt die Einleitung einer Fassung aus 0.9 als Richtext zurück', async () => {
    const { page, elementId, formId } = await setup();
    oldLive(page.id, elementId, { headline: 'Schreib uns', intro: OLD, form: formId });
    expect((await api('POST', `/api/admin/pages/${page.id}/discard`, {})).statusCode).toBe(200);
    expect((await admin(page.id, elementId)).text).toEqual(CONVERTED);
  });

  it('wer noch „intro“ speichert (offener Tab, API), verliert die Einleitung nicht', async () => {
    const { page, elementId, formId } = await setup();
    expect((await api('PATCH', `/api/admin/elements/${elementId}`, { data: { headline: 'Neu', intro: OLD, form: formId } })).statusCode).toBe(200);
    expect((await admin(page.id, elementId)).text).toEqual(CONVERTED);
    // Mit „text“ gilt nur „text“
    expect((await api('PATCH', `/api/admin/elements/${elementId}`, { data: { headline: 'Neu', intro: OLD, text: null, form: formId } })).statusCode).toBe(200);
    expect((await admin(page.id, elementId)).text).toBeNull();
  });

  const twoLanguages = async () => {
    const site = (await api('GET', '/api/admin/settings')).json() as Record<string, unknown>;
    expect((await api('PUT', '/api/admin/settings', { ...site, languages: [{ code: 'de', name: 'Deutsch' }, { code: 'en', name: 'English' }] })).statusCode).toBe(200);
  };

  it('auch Übersetzungen und globale Blöcke aus einem alten Tab behalten die Einleitung', async () => {
    const { elementId, formId } = await setup();
    await twoLanguages();
    const old = { headline: 'Write', intro: OLD, form: formId };
    const tr = await api('PUT', `/api/admin/elements/${elementId}/translations/en`, { data: old });
    expect(tr.statusCode, tr.body).toBe(200);
    expect((tr.json() as { data: { text: unknown } }).data.text).toEqual(CONVERTED);
    const block = (await api('POST', '/api/admin/blocks', { name: 'Kontakt', type: 'formular' })).json() as { id: number };
    const saved = await api('PATCH', `/api/admin/blocks/${block.id}`, { data: old, translations: { en: old } });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json()).toMatchObject({ data: { text: CONVERTED }, translations: { en: { text: CONVERTED } } });
  });

  it('Formulare in anderen Elementen (z. B. Spalten) behalten ihre Einleitung ebenso', async () => {
    const { page, formId } = await setup();
    await twoLanguages();
    expect((await api('POST', '/api/admin/content-types', { key: 'raster', name: 'Raster', kind: 'element', fields: [{ key: 'left', label: 'Links', type: 'blocks' }] })).statusCode).toBe(200);
    const nested = (data: object) => ({ left: [{ _uid: 'a1', type: 'formular', data: { headline: 'Innen', form: formId, ...data } }] });
    type Stored = { left: { data: { text: unknown; intro?: string } }[] };
    // Aus einem alten Tab gespeichert
    const el = (await api('POST', `/api/admin/pages/${page.id}/elements`, { type: 'raster', data: nested({ intro: OLD }) })).json() as { id: number; data: Stored };
    expect(el.data.left[0]!.data.text).toEqual(CONVERTED);
    expect((await api('POST', `/api/admin/pages/${page.id}/publish`, {})).statusCode).toBe(200);

    // Veröffentlicht mit 0.9: die Website bekommt beides – Richtext und den bisherigen Text
    oldLive(page.id, el.id, nested({ intro: OLD }));
    const live = (await deliver('/kontakt')) as unknown as { elements: { id: number; data: Stored }[] };
    expect(live.elements.find((e) => e.id === el.id)!.data.left[0]!.data).toMatchObject({ text: CONVERTED, intro: OLD });

    // „Änderungen verwerfen“ holt die alte Fassung zurück – umgestellt
    expect((await api('POST', `/api/admin/pages/${page.id}/discard`, {})).statusCode).toBe(200);
    expect((await admin(page.id, el.id) as unknown as Stored).left[0]!.data.text).toEqual(CONVERTED);
  });

  it('eine unveröffentlichte Übersetzung bleibt verborgen – Einleitung und gewähltes Formular', async () => {
    const { page, elementId, formId } = await setup();
    const site = (await api('GET', '/api/admin/settings')).json() as Record<string, unknown>;
    expect((await api('PUT', '/api/admin/settings', { ...site, languages: [{ code: 'de', name: 'Deutsch' }, { code: 'en', name: 'English' }] })).statusCode).toBe(200);
    const other = await createForm({ name: 'Anderes', fields: [FIELDS[0], { label: 'Alter', type: 'email', required: true }, { label: 'Pflicht', type: 'email', required: true }], success: '' });
    const tr = (status: string) => api('PUT', `/api/admin/pages/${page.id}/translations/en`, { title: 'Contact', slug: 'kontakt', status });
    expect((await tr('draft')).statusCode).toBe(200);
    oldLive(page.id, elementId, { headline: 'Schreib uns', intro: OLD, form: formId }, { headline: 'Write', intro: 'GEHEIM', form: other });
    expect((await formular('/en/kontakt')).intro).toBe(OLD);
    expect((await submit(elementId, { ...GOOD, lang: 'en' }, '198.51.100.90')).statusCode).toBe(200);
    // Veröffentlicht: jetzt gilt die Übersetzung
    expect((await tr('published')).statusCode).toBe(200);
    expect((await formular('/en/kontakt')).intro).toBe('GEHEIM');
    expect((await submit(elementId, { ...GOOD, lang: 'en' }, '198.51.100.91')).statusCode).toBe(422);
  });

  it('übernimmt Einleitungen aus einer Exportdatei von 0.9', async () => {
    const { formId } = await setup();
    const bundle = {
      format: 'elysium-export',
      version: 1,
      exportedAt: new Date().toISOString(),
      contentTypes: [],
      media: [],
      redirects: [],
      pages: [
        {
          id: 1,
          parentId: null,
          sorting: 0,
          title: 'Anfrage',
          slug: 'anfrage',
          kind: 'page',
          status: 'draft',
          hiddenInNav: false,
          isHome: false,
          meta: {},
          elements: [{ id: 1, type: 'formular', sorting: 0, data: { headline: 'Anfrage', intro: OLD, form: formId }, translations: [{ lang: 'en', data: { headline: 'Request', intro: 'Hello!', form: formId } }] }],
        },
      ],
    };
    const boundary = '----elysium';
    const payload = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="mode"\r\n\r\nmerge\r\n`),
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="x.json"\r\nContent-Type: application/json\r\n\r\n`),
      Buffer.from(JSON.stringify(bundle)),
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const res = await t.req({ method: 'POST', url: '/api/admin/import', cookie: t.token, headers: { 'content-type': `multipart/form-data; boundary=${boundary}` }, payload });
    expect(res.statusCode, res.body).toBe(200);
    const imported = await pageByPath('/anfrage');
    const el = ((await api('GET', `/api/admin/pages/${imported.id}`)).json() as { elements: { data: Record<string, unknown> }[] }).elements[0]!;
    expect(el.data.text).toEqual(CONVERTED);
  });
});

describe('Formulare: Sprache der Antworten', () => {
  it('answers visitors in English unless the page is German', async () => {
    const { elementId } = await setup(true, undefined, { success: '' });
    const bad = { values: ['', 'keine-adresse', 'x'.repeat(6000), false] };
    const en = await submit(elementId, { ...bad, lang: 'en' }, '198.51.100.1');
    expect(en.statusCode).toBe(422);
    expect(en.json()).toEqual({
      error: 'INVALID_FIELDS',
      message: 'Please check your entries.',
      fields: { 0: 'Please fill in this field.', 1: 'This is not a valid email address.', 2: 'At most 5000 characters.', 3: 'Please tick this box.' },
    });
    // Eine Sprache, für die es keine Texte gibt: Englisch (wie die Mails); Deutsch auch mit Region
    expect((await submit(elementId, { ...bad, lang: 'fr' }, '198.51.100.2')).json().message).toBe('Please check your entries.');
    expect((await submit(elementId, { ...bad, lang: 'de-AT' }, '198.51.100.3')).json().message).toBe('Bitte prüfe deine Angaben.');
    // Ohne Sprache: die Standardsprache der Website (hier Deutsch)
    const de = await submit(elementId, bad, '198.51.100.4');
    expect(de.json()).toEqual({ error: 'INVALID_FIELDS', message: 'Bitte prüfe deine Angaben.', fields: { 0: 'Bitte ausfüllen.', 1: 'Das ist keine gültige E-Mail-Adresse.', 2: 'Höchstens 5000 Zeichen.', 3: 'Bitte ankreuzen.' } });

    expect((await submit(999_999, { ...GOOD, lang: 'en' }, '198.51.100.5')).json()).toEqual({ error: 'NOT_FOUND', message: 'This form is no longer available.' });
    expect((await submit(999_999, GOOD, '198.51.100.5')).json()).toEqual({ error: 'NOT_FOUND', message: 'Dieses Formular gibt es nicht (mehr).' });
    const noTime = await t.app.inject({ method: 'POST', url: `/api/ext/forms/submit/${elementId}`, payload: { ...GOOD, lang: 'en' }, remoteAddress: '198.51.100.6' });
    expect(noTime.statusCode).toBe(400);
    expect(noTime.json().message).toContain('elapsedMs is missing');
    // Ohne eigene Meldung des Formulars: der Dank in der Sprache der Seite
    expect((await submit(elementId, { ...GOOD, lang: 'en' }, '198.51.100.7')).json()).toEqual({ ok: true, message: 'Thank you! Your message has arrived.' });
    expect((await submit(elementId, GOOD, '198.51.100.8')).json()).toEqual({ ok: true, message: 'Vielen Dank! Deine Nachricht ist angekommen.' });
  });

  it('the limit per sender answers kindly in the language of the page', async () => {
    const { elementId } = await setup();
    const answers: { statusCode: number; json(): { error?: string; message?: string } }[] = [];
    // Fehlerhafte Versuche zählen für das Limit je Minute (nicht für das je Stunde, das nur angenommene zählt)
    for (let i = 0; i < 8; i++) answers.push(await submit(elementId, { values: [], lang: 'en' }, '198.51.100.20'));
    const limited = answers.find((a) => a.statusCode === 429)!;
    expect(limited.json()).toEqual({ error: 'RATE_LIMITED', message: 'That was a lot of messages in a short time. Please wait a minute and try again.' });
    const de = await submit(elementId, GOOD, '198.51.100.20');
    expect(de.statusCode).toBe(429);
    expect(de.json().message).toBe('Das waren viele Nachrichten in kurzer Zeit. Bitte warte eine Minute und versuche es dann noch einmal.');
    expect((await submit(elementId, GOOD, '198.51.100.21')).statusCode).toBe(200);
  });
});

describe('Formulare: Schutz vor einer Flut von Einsendungen', () => {
  /** Einsendungen direkt in die Tabelle schreiben (`minutesAgo`: wann sie eingegangen sind) */
  function fill(count: number, opts: { formId: number | null; elementId: number; pageId: number; minutesAgo?: number }) {
    const insert = t.ctx.db.prepare('INSERT INTO ext_forms_submissions (element_id, page_id, page_title, form_id, form_name, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
    const at = new Date(Date.now() - (opts.minutesAgo ?? 5) * 60_000);
    t.ctx.db.transaction(() => {
      for (let i = 0; i < count; i++) {
        insert.run(opts.elementId, opts.pageId, 'Kontakt', opts.formId, 'Kontaktformular', JSON.stringify([{ label: 'E-Mail', value: `p${i}@example.com` }]), new Date(at.getTime() + i).toISOString());
      }
    })();
  }
  const count = () => (t.ctx.db.prepare('SELECT COUNT(*) AS c FROM ext_forms_submissions').get() as { c: number }).c;
  const table = (v: View) => v.tabs.find((x) => x.key === 'einsendungen')!.blocks.find((b) => b.type === 'table') as Block & { paging?: unknown };

  it('caps submissions per form and overall per hour – with a friendly message', async () => {
    const { elementId, formId, page } = await setup();
    // 100 je Formular: Ein Ansturm (z. B. Anmeldungen zu einer Veranstaltung) kommt durch
    fill(99, { formId, elementId, pageId: page.id });
    expect((await submit(elementId, GOOD, '198.51.100.29')).statusCode).toBe(200);
    const full = await submit(elementId, GOOD, '198.51.100.30');
    expect(full.statusCode).toBe(429);
    expect(full.json()).toEqual({ error: 'TOO_MANY_SUBMISSIONS', message: 'Gerade kommen sehr viele Nachrichten an. Bitte versuche es in einer Stunde noch einmal.' });
    expect((await submit(elementId, { ...GOOD, lang: 'en' }, '198.51.100.31')).json().message).toBe('We are receiving a lot of messages right now. Please try again in an hour.');
    expect(count()).toBe(100);
    // Was älter als eine Stunde ist, zählt nicht mehr
    t.ctx.db.prepare('UPDATE ext_forms_submissions SET created_at = ?').run(new Date(Date.now() - 61 * 60_000).toISOString());
    expect((await submit(elementId, GOOD, '198.51.100.32')).statusCode).toBe(200);

    // Alle Formulare zusammen: höchstens 500 in der Stunde
    fill(498, { formId: formId + 1000, elementId: elementId + 1000, pageId: page.id });
    expect((await submit(elementId, GOOD, '198.51.100.33')).statusCode).toBe(200);
    expect((await submit(elementId, GOOD, '198.51.100.34')).statusCode).toBe(429);
  });

  it('one sender cannot block a form: at most 20 accepted submissions per sender and hour', async () => {
    const { elementId } = await setup();
    // Das Limit je Minute (6 Versuche) zurücksetzen, damit hier nur das je Stunde zählt
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const codes: number[] = [];
      for (let i = 0; i < 20; i++) {
        if (i % 5 === 0) vi.setSystemTime(Date.now() + 61_000);
        codes.push((await submit(elementId, { ...GOOD, values: ['Max', `m${i}@example.com`, '', true] }, '198.51.100.35')).statusCode);
      }
      expect(codes.every((c) => c === 200)).toBe(true);
      vi.setSystemTime(Date.now() + 61_000);
      const over = await submit(elementId, GOOD, '198.51.100.35');
      expect(over.statusCode).toBe(429);
      expect(over.json()).toEqual({ error: 'RATE_LIMITED', message: 'Von dir sind in der letzten Stunde schon einige Nachrichten angekommen. Bitte versuche es später noch einmal.' });
      expect(Number(over.headers['retry-after'])).toBeGreaterThan(60);
      expect((await submit(elementId, { ...GOOD, lang: 'en' }, '198.51.100.35')).json().message).toBe('We have already received several messages from you in the last hour. Please try again later.');
      expect(count()).toBe(20);
      // Andere Absender kommen weiter durch – das Formular ist nicht blockiert
      expect((await submit(elementId, GOOD, '198.51.100.36')).statusCode).toBe(200);
    } finally {
      vi.useRealTimers();
    }
  });

  it('suspected spam does not count toward the caps per form and overall', async () => {
    const { elementId, formId, page } = await setup();
    fill(100, { formId, elementId, pageId: page.id });
    t.ctx.db.prepare('UPDATE ext_forms_submissions SET spam = 1').run();
    expect((await submit(elementId, GOOD, '198.51.100.37')).statusCode).toBe(200);
    fill(500, { formId: formId + 1000, elementId: elementId + 1000, pageId: page.id });
    t.ctx.db.prepare('UPDATE ext_forms_submissions SET spam = 1 WHERE element_id = ?').run(elementId + 1000);
    expect((await submit(elementId, GOOD, '198.51.100.38')).statusCode).toBe(200);
  });

  it('keeps at most 5000 submissions – the oldest go first', async () => {
    const { elementId, formId, page } = await setup();
    fill(5000, { formId, elementId, pageId: page.id, minutesAgo: 24 * 60 });
    const oldest = (t.ctx.db.prepare('SELECT MIN(id) AS id FROM ext_forms_submissions').get() as { id: number }).id;
    expect((await submit(elementId, GOOD, '198.51.100.40')).statusCode).toBe(200);
    expect(count()).toBe(5000);
    expect(t.ctx.db.prepare('SELECT id FROM ext_forms_submissions WHERE id = ?').get(oldest)).toBeUndefined();
    expect((await rows())[0]).toMatchObject({ sender: 'max@example.com' });
  });

  it('eine Flut verdrängt sich selbst, nicht die Einsendungen der Tage davor', async () => {
    const { elementId, formId, page } = await setup();
    for (let day = 40; day > 20; day--) fill(100, { formId, elementId, pageId: page.id, minutesAgo: day * 24 * 60 });
    const oldest = (t.ctx.db.prepare('SELECT MIN(id) AS id FROM ext_forms_submissions').get() as { id: number }).id;
    fill(3000, { formId, elementId, pageId: page.id, minutesAgo: 2 * 24 * 60 });
    expect((await submit(elementId, GOOD, '198.51.100.42')).statusCode).toBe(200);
    expect(count()).toBe(5000);
    expect(t.ctx.db.prepare('SELECT 1 FROM ext_forms_submissions WHERE id = ?').get(oldest)).toBeTruthy();
    expect((t.ctx.db.prepare('SELECT COUNT(*) AS c FROM ext_forms_submissions WHERE created_at < ?').get(new Date(Date.now() - 10 * 86_400_000).toISOString()) as { c: number }).c).toBe(2000);
    expect((await rows())[0]).toMatchObject({ sender: 'max@example.com' });
  });

  it('ohne auffällig vollen Tag fallen die ältesten weg', async () => {
    const { elementId, formId, page } = await setup();
    for (let day = 27; day > 2; day--) fill(200, { formId, elementId, pageId: page.id, minutesAgo: day * 24 * 60 });
    const oldest = (t.ctx.db.prepare('SELECT MIN(id) AS id FROM ext_forms_submissions').get() as { id: number }).id;
    expect((await submit(elementId, GOOD, '198.51.100.43')).statusCode).toBe(200);
    expect(count()).toBe(5000);
    expect(t.ctx.db.prepare('SELECT 1 FROM ext_forms_submissions WHERE id = ?').get(oldest)).toBeUndefined();
  });

  it('Spamverdacht verdrängt keine echten Einsendungen und behält nur einen kleinen eigenen Vorrat', async () => {
    const { elementId, formId, page } = await setup();
    fill(5000, { formId, elementId, pageId: page.id, minutesAgo: 24 * 60 });
    fill(500, { formId, elementId: elementId + 1000, pageId: page.id, minutesAgo: 24 * 60 });
    t.ctx.db.prepare('UPDATE ext_forms_submissions SET spam = 1 WHERE element_id = ?').run(elementId + 1000);
    const spam = { values: ['Max', 'max@example.com', 'https://a.example https://b.example https://c.example', true] };
    expect((await submit(elementId, spam, '198.51.100.41')).statusCode).toBe(200);
    const by = (n: number) => (t.ctx.db.prepare('SELECT COUNT(*) AS c FROM ext_forms_submissions WHERE spam = ?').get(n) as { c: number }).c;
    expect(by(0)).toBe(5000);
    expect(by(1)).toBe(500);
  });

  it('lists submissions in pages of 50 and deletes all at once after asking', async () => {
    const { elementId, formId, page } = await setup();
    fill(120, { formId, elementId, pageId: page.id });
    const first = table(await view());
    expect(first.rows).toHaveLength(50);
    expect(first.paging).toEqual({ page: 1, pages: 3 });
    expect(await stats()).toContainEqual(expect.objectContaining({ label: 'Gesamt', value: 120 }));
    const last = table(((await api('GET', `${MODULE}?page=3`)).json() as { view: View }).view);
    expect(last.rows).toHaveLength(20);
    expect(last.paging).toEqual({ page: 3, pages: 3 });
    // Eine Aktion auf Seite 2 bringt die Ansicht von Seite 2 zurück
    const onTwo = (await api('POST', `${MODULE}/actions/gelesen`, { row: first.rows![0]!.id, page: 2 })).json() as { view: View };
    expect(table(onTwo.view).paging).toEqual({ page: 2, pages: 3 });

    // Wer nur einen Seitenbereich hat, löscht nur dort
    const produkte = await pageByPath('/produkte');
    const area = await user('bereich@example.com', ['pages.view', 'ext.forms.view'], [produkte.id]);
    expect((await api('POST', `${MODULE}/actions/alle-loeschen`, {}, area)).statusCode).toBe(200);
    expect(count()).toBe(120);

    const actions = (await tab('einsendungen'))!.filter((b) => b.type === 'actions').flatMap((b) => b.items ?? []) as { action?: string; danger?: boolean; confirm?: string }[];
    const all = actions.find((a) => a.action === 'alle-loeschen')!;
    expect(all.danger).toBe(true);
    expect(all.confirm).toContain('120');
    expect((await api('POST', `${MODULE}/actions/alle-loeschen`, {})).json().message).toBe('120 Einsendungen gelöscht.');
    expect(count()).toBe(0);
    expect((await submissions()).rows).toEqual([]);
  });

  it('spam-looking submissions are kept but send no mail', async () => {
    const { elementId } = await setup(true, { notifyEmail: 'info@example.com' });
    const links = 'Best offer https://a.example https://b.example www.c.example';
    expect((await submit(elementId, { values: ['Max', 'max@example.com', links, true] }, '198.51.100.50')).statusCode).toBe(200);
    expect((await submit(elementId, { values: ['Max', 'max@example.com', '<a href="https://a.example">hi</a>', true] }, '198.51.100.51')).statusCode).toBe(200);
    expect((await submit(elementId, GOOD, '198.51.100.52')).statusCode).toBe(200);
    await vi.waitFor(() => expect(t.mails).toHaveLength(1));
    await settle();
    expect(t.mails).toHaveLength(1);
    expect(t.mails[0]!.text).toContain('bitte um Rückruf');
    const list = await rows();
    expect(list.map((r) => r.state)).toEqual(['neu', 'Spamverdacht', 'Spamverdacht']);
    // Spamverdacht zählt nicht als neu – und lässt sich auf einmal löschen
    expect(await stats()).toContainEqual(expect.objectContaining({ label: 'Neu', value: 1 }));
    expect((await api('POST', `${MODULE}/actions/spam-loeschen`, {})).json().message).toBe('2 Einsendungen mit Spamverdacht gelöscht.');
    expect((await rows()).map((r) => r.state)).toEqual(['neu']);
  });
});

describe('Formulare: Auslieferung nicht öffentlich', () => {
  const send = (elementId: number, headers: Record<string, string> = {}, lang?: string) =>
    t.app.inject({ method: 'POST', url: `/api/ext/forms/submit/${elementId}`, payload: { ...GOOD, elapsedMs: 5000, ...(lang ? { lang } : {}) }, remoteAddress: '198.51.100.60', headers });

  it('takes submissions only with an API token – unless the owner allows it', async () => {
    const { elementId } = await setup();
    const site = (await api('GET', '/api/admin/settings')).json() as Record<string, unknown>;
    expect((await api('PUT', '/api/admin/settings', { ...site, deliveryPublic: false })).statusCode).toBe(200);

    const anonymous = await send(elementId);
    expect(anonymous.statusCode).toBe(401);
    expect(anonymous.json()).toEqual({ error: 'TOKEN_REQUIRED', message: 'Dieses Formular nimmt gerade keine Einsendungen an.' });
    expect((await send(elementId, {}, 'en')).json().message).toBe('This form is not accepting submissions at the moment.');
    expect((await send(elementId, { authorization: 'Bearer falsch' })).statusCode).toBe(401);
    expect(t.ctx.db.prepare('SELECT COUNT(*) AS c FROM ext_forms_submissions').get()).toEqual({ c: 0 });
    // Der Bereich sagt, warum nichts ankommt
    expect((await tab('einsendungen'))!.some((b) => b.type === 'text' && b.text!.includes('Einsendungen ohne API-Token annehmen'))).toBe(true);

    // Über den Server der Website, mit einem Token für die Auslieferung
    const created = await api('POST', '/api/admin/tokens', { name: 'Website', scope: 'delivery', currentPassword: ADMIN.password });
    expect(created.statusCode, created.body).toBe(200);
    expect((await send(elementId, { authorization: `Bearer ${(created.json() as { token: string }).token}` })).statusCode).toBe(200);

    // Ausdrücklich erlaubt: auch ohne Token
    expect((await api('PUT', '/api/admin/extensions/forms/settings', { acceptWithoutToken: true })).statusCode).toBe(200);
    expect((await send(elementId)).statusCode).toBe(200);
    // Keine Warnung mehr – aber ein ruhiger Hinweis, dass sich die strengere Einstellung einschalten lässt
    const notes = (await tab('einsendungen'))!.filter((b) => b.type === 'text') as (Block & { tone?: string })[];
    expect(notes.some((b) => b.tone === 'warning')).toBe(false);
    expect(notes).toHaveLength(1);
    expect(notes[0]!.tone).toBe('info');
    expect(notes[0]!.text).toContain('auch ohne API-Token');
  });

  it('accepts the same tokens as the delivery API – agent tokens included', async () => {
    const { elementId } = await setup();
    const site = (await api('GET', '/api/admin/settings')).json() as Record<string, unknown>;
    expect((await api('PUT', '/api/admin/settings', { ...site, deliveryPublic: false })).statusCode).toBe(200);
    const created = await api('POST', '/api/admin/tokens', { name: 'Agent', scope: 'mcp-read', currentPassword: ADMIN.password });
    expect(created.statusCode, created.body).toBe(200);
    const bearer = { authorization: `Bearer ${(created.json() as { token: string }).token}` };
    // Gleiche Regeln: Was die Delivery-API annimmt, nimmt auch das Formular an
    expect((await t.app.inject({ method: 'GET', url: '/page/kontakt', headers: bearer })).statusCode).toBe(200);
    expect((await send(elementId, bearer)).statusCode).toBe(200);
  });
});

describe('Formulare: Update von einer älteren Fassung', () => {
  const copies: string[] = [];
  afterEach(() => {
    for (const f of copies.splice(0)) fs.rmSync(f, { force: true });
  });
  /** Stand wie vor Version 2.1 (vor 0.9): ohne Spalte „spam“, ohne die Einstellung „Einsendungen ohne API-Token annehmen“ */
  async function restartAsOld(opts: { deliveryPublic: boolean; old?: boolean }) {
    const site = (await api('GET', '/api/admin/settings')).json() as Record<string, unknown>;
    expect((await api('PUT', '/api/admin/settings', { ...site, deliveryPublic: opts.deliveryPublic })).statusCode).toBe(200);
    if (opts.old !== false) {
      t.ctx.db.prepare("UPDATE extensions SET settings = '{}' WHERE name = 'forms'").run();
      t.ctx.db.exec('DROP INDEX IF EXISTS ext_forms_submissions_created');
      t.ctx.db.exec('ALTER TABLE ext_forms_submissions DROP COLUMN spam');
    }
    const file = path.join(os.tmpdir(), `elysium-forms-old-${process.pid}-${Date.now()}-${copies.length}.sqlite`);
    copies.push(file);
    t.ctx.db.exec(`VACUUM INTO '${file}'`);
    await t.close();
    t = await createTestApp({ install: false, extensions: [forms], config: { dbFile: file } });
    t.token = await t.login(ADMIN.email, ADMIN.password);
  }
  const send = (elementId: number) =>
    t.app.inject({ method: 'POST', url: `/api/ext/forms/submit/${elementId}`, payload: { ...GOOD, elapsedMs: 5000 }, remoteAddress: '198.51.100.70' });

  it('a site without public delivery keeps taking submissions from the browser after the update', async () => {
    const { elementId } = await setup();
    await restartAsOld({ deliveryPublic: false });
    expect(t.ctx.extensions.getSettings('forms')).toMatchObject({ acceptWithoutToken: true });
    expect((await send(elementId)).statusCode).toBe(200);
    // Der Bereich sagt ruhig, dass es strenger ginge
    const notes = (await tab('einsendungen'))!.filter((b) => b.type === 'text') as (Block & { tone?: string })[];
    expect(notes.map((b) => b.tone)).toEqual(['info']);
    // Einmal entschieden, bleibt es dabei: Wer ausschaltet, bekommt es beim nächsten Start nicht zurück
    expect((await api('PUT', '/api/admin/extensions/forms/settings', { acceptWithoutToken: false })).statusCode).toBe(200);
    await restartAsOld({ deliveryPublic: false, old: false });
    expect(t.ctx.extensions.getSettings('forms').acceptWithoutToken).not.toBe(true);
    expect((await send(elementId)).statusCode).toBe(401);
  });

  it('public sites and new installs keep the strict default', async () => {
    const { elementId } = await setup();
    await restartAsOld({ deliveryPublic: true });
    expect(t.ctx.extensions.getSettings('forms').acceptWithoutToken).toBeUndefined();
    expect((await send(elementId)).statusCode).toBe(200);

    // Neu installiert (Tabelle gleich mit allen Spalten): strenge Voreinstellung
    await t.close();
    t = await createTestApp({ demo: true, extensions: [forms] });
    expect(t.ctx.extensions.getSettings('forms').acceptWithoutToken).toBeUndefined();
  });
});

describe('Einstellungen der Extensions', () => {
  it('only people with the extension’s own permissions see its settings; notification addresses are secret', async () => {
    t = await createTestApp({ demo: true, extensions: [forms, webhooks] });
    for (const name of ['forms', 'webhooks']) expect((await api('POST', `/api/admin/extensions/${name}/enable`)).statusCode).toBe(200);
    expect((await api('PUT', '/api/admin/extensions/forms/settings', { notifyUrl: 'https://hooks.example.com/geheim-123', notifyEmail: 'team-intern@example.com' })).statusCode).toBe(200);
    expect((await api('PUT', '/api/admin/extensions/webhooks/settings', { url: 'https://api.example.com/deploy/geheim-456', secret: 's' })).statusCode).toBe(200);

    type Ext = { name: string; settings: Record<string, unknown>; settingsAllowed: boolean };
    const list = async (cookie = t.token) => (await api('GET', '/api/admin/extensions', undefined, cookie)).json() as Ext[];
    const admin = await list();
    const formsExt = admin.find((e) => e.name === 'forms')!;
    expect(formsExt.settingsAllowed).toBe(true);
    expect(formsExt.settings).toMatchObject({ notifyUrl: '••••••••', notifyEmail: 'team-intern@example.com' });
    expect(admin.find((e) => e.name === 'webhooks')!.settings).toMatchObject({ url: '••••••••', secret: '••••••••' });
    expect(JSON.stringify(admin)).not.toContain('geheim');

    // Saving with the placeholder keeps the stored address
    expect((await api('PUT', '/api/admin/extensions/forms/settings', { ...formsExt.settings, keepDays: 30 })).statusCode).toBe(200);
    expect(t.ctx.extensions.getSettings('forms')).toMatchObject({ notifyUrl: 'https://hooks.example.com/geheim-123', keepDays: 30 });

    const manager = await user('ext@example.com', ['extensions.manage']);
    const theirs = await list(manager);
    expect(theirs.find((e) => e.name === 'forms')).toMatchObject({ settingsAllowed: false, settings: {} });
    expect(JSON.stringify(theirs)).not.toContain('team-intern');
    // Without permissions of its own, an extension's settings stay open to whoever manages extensions
    expect(theirs.find((e) => e.name === 'webhooks')!.settingsAllowed).toBe(true);
  });
});
