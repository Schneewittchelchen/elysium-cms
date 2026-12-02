import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './helpers';
import forms from '../../extensions/forms/index';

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
  blocks: { type: string; items?: { label: string; value: unknown }[]; rows?: { id: number; page: string; content: string; state: string }[] }[];
}
const view = async (cookie = t.token) => ((await api('GET', MODULE, undefined, cookie)).json() as { view: View }).view;
const rows = async () => (await view()).blocks.find((b) => b.type === 'table')!.rows!;

async function setup(publish = true) {
  t = await createTestApp({ demo: true, extensions: [forms] });
  expect((await api('POST', '/api/admin/extensions/forms/enable')).statusCode).toBe(200);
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
