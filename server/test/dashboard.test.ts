import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './helpers';
import forms from '../../extensions/forms/index';

/** Übersicht aus Widgets: Standard-Zusammenstellung, eigene Anordnung je Benutzer, Rechte, Widgets von Extensions. */
let t: TestApp;
afterEach(async () => {
  await t?.close();
});
const api = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown, cookie = t.token) => t.req({ method, url, payload: payload as object, cookie });
interface Dash {
  layout: { key: string; size: string; x: number | null; y: number | null }[];
  custom: boolean;
  available: { key: string; title: string; size: string; sizes: string[]; source: string | null }[];
  data: Record<string, unknown>;
}
const dash = async (cookie = t.token) => (await api('GET', '/api/admin/dashboard', undefined, cookie)).json() as Dash;
const save = (widgets: unknown, cookie = t.token) => api('PUT', '/api/admin/dashboard/layout', { widgets }, cookie);

describe('Übersicht (Dashboard)', () => {
  it('startet mit der Standard-Zusammenstellung und liefert nur Daten für gewählte Widgets', async () => {
    t = await createTestApp({ demo: true });
    const d = await dash();
    expect(d.custom).toBe(false);
    expect(d.layout).toEqual([
      { key: 'stats', size: 'm', x: 0, y: 0 },
      { key: 'shortcuts', size: 's', x: 4, y: 0 },
      { key: 'recent', size: 'l', x: 0, y: 1 },
      { key: 'changes', size: 's', x: 4, y: 1 },
      { key: 'activity', size: 's', x: 4, y: 2 },
    ]);
    expect(Object.keys(d.data).sort()).toEqual(['activity', 'changes', 'recent', 'shortcuts', 'stats']);
    expect(d.available.map((w) => w.key)).toEqual(expect.arrayContaining(['scheduled', 'seo', 'media', 'alt', 'records', 'trash', 'backups', 'webhooks', 'team', 'note', 'delivery']));
    expect((d.data.stats as { pages: number }).pages).toBeGreaterThan(5);
    // „Kontakt“ ist in den Beispielseiten ein Entwurf
    expect((d.data.changes as { pages: { path: string }[] }).pages.map((p) => p.path)).toContain('/kontakt');
  });

  it('merkt sich Auswahl, Reihenfolge und Breite je Benutzer', async () => {
    t = await createTestApp({ demo: true });
    // Unbekanntes fällt weg, Doppeltes zählt einmal, und eine Größe, die ein Widget nicht kennt, wird zu seiner Standardgröße
    expect((await save([{ key: 'note', size: 'l', x: 2, y: 0 }, { key: 'gibt-es-nicht', size: 'm', x: 0, y: 0 }, { key: 'stats', size: 's', x: 0, y: 0 }, { key: 'note', size: 's', x: 0, y: 3 }, { key: 'alt', size: 'l', x: 0, y: 1 }])).statusCode).toBe(200);
    let d = await dash();
    expect(d.custom).toBe(true);
    expect(d.layout).toEqual([{ key: 'note', size: 'l', x: 2, y: 0 }, { key: 'stats', size: 's', x: 0, y: 0 }, { key: 'alt', size: 's', x: 0, y: 1 }]);
    expect(d.available.find((w) => w.key === 'alt')).toMatchObject({ sizes: ['s'] });
    expect((await save([{ key: 'stats', size: 'riesig', x: 0, y: 0 }])).statusCode).toBe(422);
    expect((await save([{ key: 'stats', size: 'm', x: 9, y: 0 }])).statusCode).toBe(422);

    // Notiz: ein Zettel je Benutzer
    await api('PUT', '/api/admin/dashboard/note', { text: 'Impressum prüfen' });
    expect(((await dash()).data.note as { text: string }).text).toBe('Impressum prüfen');

    // Ein anderer Benutzer hat seine eigene Übersicht – und sieht keine Verwaltungs-Widgets
    const role = ((await api('POST', '/api/admin/roles', { name: 'Redaktion light', permissions: ['pages.view', 'pages.edit'], pageMounts: [] })).json() as { id: number }).id;
    expect((await api('POST', '/api/admin/users', { name: 'Red', email: 'red@example.com', password: 'auch-geheim-456', roleIds: [role] })).statusCode).toBe(200);
    const cookie = await t.login('red@example.com', 'auch-geheim-456');
    const other = await dash(cookie);
    expect(other.custom).toBe(false);
    expect(other.layout.map((w) => w.key)).toEqual(['stats', 'shortcuts', 'recent', 'changes']); // ohne „Aktivität“ (kein Recht)
    expect(other.available.map((w) => w.key)).not.toEqual(expect.arrayContaining(['backups']));
    expect((other.data.note as undefined) ?? null).toBeNull();
    await save([{ key: 'backups', size: 's', x: 0, y: 0 }, { key: 'note', size: 'm', x: 2, y: 0 }], cookie);
    expect((await dash(cookie)).layout).toEqual([{ key: 'note', size: 'm', x: 2, y: 0 }]);

    // Zurück zum Standard
    expect((await save(null)).statusCode).toBe(200);
    d = await dash();
    expect(d.custom).toBe(false);
    expect(d.layout[0]).toEqual({ key: 'stats', size: 'm', x: 0, y: 0 });
  });

  it('bietet Widgets eingeschalteter Extensions an', async () => {
    t = await createTestApp({ demo: true, extensions: [forms] });
    expect((await dash()).available.some((w) => w.key === 'ext:forms:einsendungen')).toBe(false);
    await api('POST', '/api/admin/extensions/forms/enable');
    const d = await dash();
    expect(d.available.find((w) => w.key === 'ext:forms:einsendungen')).toMatchObject({ title: 'Formular-Einsendungen', source: 'Formulare', size: 'm', sizes: ['m', 'l'] });
    await save([{ key: 'ext:forms:einsendungen', size: 'm', x: 0, y: 0 }]);
    const view = (await dash()).data['ext:forms:einsendungen'] as { blocks: { type: string }[]; link: { to: string } };
    expect(view.blocks.map((b) => b.type)).toEqual(['stats', 'table']);
    expect(view.link.to).toBe('/ext/forms/einsendungen?tab=einsendungen');
    // Extension aus → das Widget fällt still aus der Übersicht
    await api('POST', '/api/admin/extensions/forms/disable');
    expect((await dash()).layout).toEqual([]);
  });
});
