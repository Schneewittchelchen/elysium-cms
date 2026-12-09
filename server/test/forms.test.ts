import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestApp, type TestApp } from './helpers';
import type { MailTransportFactory } from '../src/core/mail';
import { UI_LANGUAGES } from '../src/auth/session';
import forms from '../../extensions/forms/index';
import { FORM_MAIL_TEXTS } from '../../extensions/forms/mail-texts';

/** Extension „Formulare“: Element „Formular“, öffentliche Annahme mit Prüfung und Spam-Schutz, Einsendungen im Backend. */
let t: TestApp;
afterEach(async () => {
  await t?.close();
});
const api = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown, cookie = t.token) => t.req({ method, url, payload: payload as object, cookie });
/** Besucher: ohne Anmeldung, ohne den Header des Backends, von einer fremden Adresse */
const submit = (elementId: number, payload: unknown, ip = '203.0.113.7') =>
  t.app.inject({ method: 'POST', url: `/api/ext/forms/submit/${elementId}`, payload: { elapsedMs: 5000, ...(payload as object) }, remoteAddress: ip, headers: { origin: 'https://www.example.com' } });
const MODULE = '/api/admin/modules/forms/einsendungen';
interface View {
  blocks: { type: string; items?: { label: string; value: unknown; hint?: string }[]; rows?: { id: number; page: string; content: string; state: string }[] }[];
}
const view = async (cookie = t.token) => ((await api('GET', MODULE, undefined, cookie)).json() as { view: View }).view;
const rows = async () => (await view()).blocks.find((b) => b.type === 'table')!.rows!;

const PUBLIC = 'https://cms.example.com';
const SMTP = { host: 'smtp.example.com', port: 587, security: 'starttls', user: 'cms', password: 'mail-geheim', fromAddress: 'cms@example.com', fromName: 'Elysium' };

/**
 * `mail`: Versand eingerichtet, Mails landen in `t.mails` (oder gehen an `transport`), Einsendungen gehen per Mail an
 * `notifyEmail`
 */
async function setup(publish = true, mail?: { notifyEmail: string; transport?: MailTransportFactory }) {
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
  const page = ((await api('GET', '/api/admin/pages')).json() as { id: number; path: string }[]).find((p) => p.path === '/kontakt')!;
  const el = await api('POST', `/api/admin/pages/${page.id}/elements`, {
    type: 'formular',
    data: {
      headline: 'Schreib uns',
      fields: [
        { label: 'Name', type: 'text', required: true },
        { label: 'E-Mail', type: 'email', required: true },
        { label: 'Nachricht', type: 'textarea', required: false },
        { label: 'Datenschutz gelesen', type: 'checkbox', required: true },
      ],
      success: 'Danke, wir melden uns!',
    },
  });
  expect(el.statusCode).toBe(200);
  if (publish) expect((await api('POST', `/api/admin/pages/${page.id}/publish`, {})).statusCode).toBe(200);
  return { page, elementId: (el.json() as { id: number }).id };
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
    expect(list[0]).toMatchObject({ page: 'Kontakt', state: 'neu' });
    expect(list[0]!.content).toContain('Name: Max Muster');
    expect(list[0]!.content).toContain('E-Mail: max@example.com');
    expect(list[0]!.content).toContain('Datenschutz gelesen: Ja');
    expect((await view()).blocks[0]!.items![0]).toMatchObject({ label: 'Neu', value: 1 });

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
    expect(m!.subject).toBe('Neue Einsendung: Kontakt');
    expect(m!.text).toContain('Auf der Seite „Kontakt“ wurde ein Formular abgeschickt:');
    expect(m!.text).toContain('Name: Max Muster');
    expect(m!.text).toContain('E-Mail: max@example.com');
    expect(m!.text).toContain('Nachricht: Hallo,\nbitte um Rückruf.');
    expect(m!.text).toContain('Datenschutz gelesen: Ja');
    expect(m!.replyTo).toBe('max@example.com');
    expect(m!.html).toContain(`href="${PUBLIC}/admin/ext/forms/einsendungen"`);
    expect(m!.html).toContain('>Einsendungen ansehen</a>');
    // Die Einsendung steht trotzdem im Backend, mit den Adressen im Bereich „Formulare“
    expect(await rows()).toHaveLength(1);
    expect((await view()).blocks[0]!.items).toContainEqual({ label: 'Benachrichtigung', value: 'info@example.com' });
  });

  it("writes in the recipient's language", async () => {
    const { elementId } = await setup(true, { notifyEmail: 'info@example.com, team@example.com' });
    const user = await api('POST', '/api/admin/users', { name: 'Team', email: 'team@example.com', password: 'auch-geheim-456', uiLanguage: 'en', roleIds: [] });
    expect(user.statusCode, user.body).toBe(200);
    expect((await submit(elementId, GOOD)).statusCode).toBe(200);
    // Je Sprache eine Mail
    await vi.waitFor(() => expect(t.mails).toHaveLength(2));
    const en = t.mails.find((m) => m.to === 'team@example.com')!;
    expect(en.subject).toBe('New submission: Kontakt');
    expect(en.text).toContain('Datenschutz gelesen: Yes');
    expect(en.html).toContain('<html lang="en">');
    expect(en.html).toContain('>View submissions</a>');
    const de = t.mails.find((m) => m.to === 'info@example.com')!;
    expect(de.subject).toBe('Neue Einsendung: Kontakt');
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
    expect((await view()).blocks[0]!.items).toContainEqual({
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
    expect((await view()).blocks[0]!.items).toContainEqual({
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
      expect(texts.subject, lang).toContain('{page}');
      expect(texts.intro, lang).toContain('{page}');
    }
  });
});
