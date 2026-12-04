import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './helpers';

/** Vorlagen (gespeicherte Elemente/Seiten) und globale Blöcke (einmal gepflegt, auf vielen Seiten) */
let t: TestApp;
afterEach(async () => {
  await t?.close();
});
const api = (method: string, url: string, payload?: unknown, cookie = t.token) => t.req({ method: method as 'GET', url, payload: payload as object, cookie });
type El = { id: number; type: string; data: { headline: string }; settings: { blockId?: number; anchor?: string }; hidden: boolean };

async function setup() {
  t = await createTestApp();
  for (const key of ['absatz', 'band']) {
    await api('POST', '/api/admin/content-types', { key, name: key, kind: 'element', fields: [{ key: 'headline', label: 'Überschrift', type: 'text', required: true }] });
  }
  const page = async (title: string) => ((await api('POST', '/api/admin/pages', { title, parentId: null })).json() as { id: number }).id;
  const element = async (pageId: number, headline: string, type = 'absatz') =>
    ((await api('POST', `/api/admin/pages/${pageId}/elements`, { type, data: { headline } })).json() as El).id;
  const working = async (pageId: number) => ((await api('GET', `/api/admin/pages/${pageId}`)).json() as { elements: El[]; contentChanged: boolean }).elements;
  const live = async (pageId: number) => ((await api('GET', `/api/delivery/pages/${pageId}`)).json() as { page: { elements: { type: string; data: { headline: string } }[] } }).page.elements;
  return { page, element, working, live };
}

describe('Vorlagen', () => {
  it('speichert Elemente als Vorlage und fügt sie als eigenständige Kopien ein', async () => {
    const { page, element, working } = await setup();
    const a = await page('Quelle');
    const first = await element(a, 'Eins');
    await element(a, 'Zwei', 'band');
    const third = await element(a, 'Drei');
    await api('PATCH', `/api/admin/elements/${third}`, { hidden: true, settings: { anchor: 'drei' } });

    // Einzelne Elemente – in der Reihenfolge der Seite, egal wie sie genannt werden
    const some = (await api('POST', '/api/admin/templates', { name: 'Auswahl', pageId: a, elementIds: [third, first] })).json() as { id: number; kind: string; types: string[] };
    expect(some).toMatchObject({ kind: 'element', types: ['absatz', 'absatz'] });
    // Ganze Seite
    const whole = (await api('POST', '/api/admin/templates', { name: 'Ganze Seite', pageId: a })).json() as { id: number; kind: string; types: string[] };
    expect(whole).toMatchObject({ kind: 'page', types: ['absatz', 'band', 'absatz'] });
    expect(((await api('GET', '/api/admin/templates')).json() as { name: string }[]).map((x) => x.name)).toEqual(['Auswahl', 'Ganze Seite']);

    const b = await page('Ziel');
    await element(b, 'Schon da');
    const res = (await api('POST', `/api/admin/pages/${b}/elements/from-template`, { templateId: some.id, index: 0 })).json() as { elements: El[]; skipped: number };
    expect(res.skipped).toBe(0);
    expect((await working(b)).map((e) => e.data.headline)).toEqual(['Eins', 'Drei', 'Schon da']);
    const copy = (await working(b))[1]!;
    expect(copy).toMatchObject({ hidden: true, settings: { anchor: 'drei' } });
    expect(copy.id).not.toBe(third);

    // Die Vorlage hängt nicht an der Quelle: Dort ändern oder löschen ändert sie nicht
    await api('DELETE', `/api/admin/elements/${first}`);
    const c = await page('Später');
    await api('POST', `/api/admin/pages/${c}/elements/from-template`, { templateId: whole.id });
    expect((await working(c)).map((e) => e.data.headline)).toEqual(['Eins', 'Zwei', 'Drei']);

    // Typ inzwischen gelöscht → übersprungen statt Fehler
    for (const el of [...(await working(a)), ...(await working(c))].filter((e) => e.type === 'band')) await api('DELETE', `/api/admin/elements/${el.id}`);
    expect((await api('DELETE', '/api/admin/content-types/band')).statusCode).toBe(200);
    const d = await page('Ohne Band');
    const partial = (await api('POST', `/api/admin/pages/${d}/elements/from-template`, { templateId: whole.id })).json() as { elements: El[]; skipped: number };
    expect(partial.skipped).toBe(1);
    expect(partial.elements.map((e) => e.data.headline)).toEqual(['Eins', 'Drei']);

    expect((await api('PATCH', `/api/admin/templates/${some.id}`, { name: 'Umbenannt' })).json()).toMatchObject({ name: 'Umbenannt' });
    expect((await api('DELETE', `/api/admin/templates/${some.id}`)).statusCode).toBe(200);
    expect((await api('POST', `/api/admin/pages/${d}/elements/from-template`, { templateId: some.id })).statusCode).toBe(404);
    // Leere Seite ergibt keine Vorlage
    expect((await api('POST', '/api/admin/templates', { name: 'Leer', pageId: await page('Leer') })).statusCode).toBe(400);
  });
});

describe('Globale Blöcke', () => {
  it('wird einmal gepflegt und ist auf allen Seiten sofort aktuell – auch auf veröffentlichten', async () => {
    const { page, element, working, live } = await setup();
    const a = await page('A');
    const el = await element(a, 'Ruf uns an');
    const block = (await api('POST', '/api/admin/blocks', { name: 'Kontakt-Band', elementId: el })).json() as { id: number; usage: number };
    expect(block.usage).toBe(1);
    expect((await working(a))[0]!.settings.blockId).toBe(block.id);
    expect((await api('POST', '/api/admin/blocks', { name: 'Nochmal', elementId: el })).statusCode).toBe(400);

    const b = await page('B');
    const inserted = (await api('POST', `/api/admin/pages/${b}/elements/from-block`, { blockId: block.id })).json() as El;
    expect(inserted).toMatchObject({ type: 'absatz', data: { headline: 'Ruf uns an' }, settings: { blockId: block.id } });
    await api('POST', `/api/admin/pages/${a}/publish`, {});
    await api('POST', `/api/admin/pages/${b}/publish`, {});

    // Am Block ändern → beide Seiten liefern den neuen Inhalt, ohne neu veröffentlicht zu werden
    const updated = (await api('PATCH', `/api/admin/blocks/${block.id}`, { data: { headline: 'Schreib uns' } })).json() as { usage: number; pages: { title: string }[] };
    expect(updated.usage).toBe(2);
    expect(updated.pages.map((p) => p.title).sort()).toEqual(['A', 'B']);
    expect((await live(a))[0]!.data.headline).toBe('Schreib uns');
    expect((await live(b))[0]!.data.headline).toBe('Schreib uns');
    // … und die Arbeitskopie zeigt denselben Stand, ohne dass die Seiten als geändert gelten
    expect((await working(b))[0]!.data.headline).toBe('Schreib uns');
    expect(((await api('GET', `/api/admin/pages/${b}`)).json() as { contentChanged: boolean }).contentChanged).toBe(false);
    // Pflichtfelder gelten auch am Block
    expect((await api('PATCH', `/api/admin/blocks/${block.id}`, { data: { headline: '' } })).statusCode).toBe(422);

    // Am Element selbst lässt sich der Inhalt nicht ändern – nur seine Einstellungen
    const patched = (await api('PATCH', `/api/admin/elements/${inserted.id}`, { data: { headline: 'Heimlich' }, settings: { anchor: 'kontakt' } })).json() as El;
    expect(patched).toMatchObject({ data: { headline: 'Schreib uns' }, settings: { anchor: 'kontakt', blockId: block.id } });
    // Nachträglich verknüpfen geht nicht
    const plain = await element(b, 'Normal');
    expect((await api('PATCH', `/api/admin/elements/${plain}`, { settings: { blockId: block.id } })).statusCode).toBe(400);

    // Lösen: Das Element behält den Inhalt und ist wieder eigenständig
    const detached = (await api('PATCH', `/api/admin/elements/${inserted.id}`, { settings: { anchor: 'kontakt', blockId: null } })).json() as El;
    expect(detached.settings).toEqual({ anchor: 'kontakt' });
    await api('PATCH', `/api/admin/elements/${inserted.id}`, { data: { headline: 'Eigener Text' } });
    await api('POST', `/api/admin/pages/${b}/publish`, {});
    await api('PATCH', `/api/admin/blocks/${block.id}`, { data: { headline: 'Neu am Block' } });
    expect((await live(b))[0]!.data.headline).toBe('Eigener Text');
    expect((await live(a))[0]!.data.headline).toBe('Neu am Block');

    // Verwerfen holt die Live-Version zurück – das verknüpfte Element zeigt danach wieder den Block, nicht den alten Stand
    await api('POST', `/api/admin/pages/${a}/elements`, { type: 'absatz', data: { headline: 'Entwurf' } });
    await api('POST', `/api/admin/pages/${a}/discard`, {});
    expect((await working(a)).map((e) => e.data.headline)).toEqual(['Neu am Block']);

    // Block löschen: Die Seite zeigt weiter den letzten Inhalt, das Element ist wieder gewöhnlich
    expect((await api('DELETE', `/api/admin/blocks/${block.id}`)).statusCode).toBe(200);
    expect((await working(a))[0]).toMatchObject({ data: { headline: 'Neu am Block' }, settings: {} });
    expect((await api('GET', '/api/admin/blocks')).json()).toEqual([]);
  });

  it('lässt sich leer anlegen – und ändern darf ihn nur, wer veröffentlichen darf und alle betroffenen Seiten erreicht', async () => {
    const { page, working } = await setup();
    const a = await page('Bereich A');
    const b = await page('Bereich B');
    const block = (await api('POST', '/api/admin/blocks', { name: 'Hinweis', type: 'absatz' })).json() as { id: number; data: { headline: string } };
    expect(block.data.headline).toBe('');
    await api('PATCH', `/api/admin/blocks/${block.id}`, { data: { headline: 'Betriebsferien' } });
    await api('POST', `/api/admin/pages/${a}/elements/from-block`, { blockId: block.id });

    const editor = ((await api('POST', '/api/admin/roles', { name: 'Schreiben', permissions: ['pages.view', 'pages.edit'] })).json() as { id: number }).id;
    const local = ((await api('POST', '/api/admin/roles', { name: 'Nur A veröffentlichen', permissions: ['pages.view', 'pages.edit', 'pages.publish'], pageMounts: [a] })).json() as { id: number }).id;
    await api('POST', '/api/admin/users', { name: 'Eva Editor', email: 'eva@example.com', password: 'auch-geheim-456', roleIds: [editor] });
    await api('POST', '/api/admin/users', { name: 'Lea Lokal', email: 'lea@example.com', password: 'auch-geheim-456', roleIds: [local] });
    const eva = await t.login('eva@example.com', 'auch-geheim-456');
    const lea = await t.login('lea@example.com', 'auch-geheim-456');

    // Ohne Veröffentlichungsrecht: einfügen ja, ändern nein
    expect((await api('GET', '/api/admin/blocks', undefined, eva)).statusCode).toBe(200);
    expect((await api('POST', `/api/admin/pages/${b}/elements/from-block`, { blockId: block.id }, eva)).statusCode).toBe(200);
    expect((await api('PATCH', `/api/admin/blocks/${block.id}`, { data: { headline: 'Gekapert' } }, eva)).statusCode).toBe(403);
    expect((await api('POST', '/api/admin/blocks', { name: 'Eigener', type: 'absatz' }, eva)).statusCode).toBe(403);
    // Mit Seitenbereich: nur solange der Block nirgends außerhalb steht – und fremde Seiten werden nicht genannt
    expect((await api('PATCH', `/api/admin/blocks/${block.id}`, { data: { headline: 'Gekapert' } }, lea)).statusCode).toBe(403);
    expect((await api('DELETE', `/api/admin/blocks/${block.id}`, undefined, lea)).statusCode).toBe(403);
    const seen = ((await api('GET', '/api/admin/blocks', undefined, lea)).json() as { usage: number; pages: { title: string }[] }[])[0]!;
    expect(seen).toMatchObject({ usage: 2, pages: [{ title: 'Bereich A' }] });
    expect((await api('POST', `/api/admin/pages/${b}/elements/from-block`, { blockId: block.id }, lea)).statusCode).toBe(403);
    const onB = (await working(b))[0]!;
    await api('DELETE', `/api/admin/elements/${onB.id}`);
    expect((await api('PATCH', `/api/admin/blocks/${block.id}`, { data: { headline: 'Jetzt darf Lea' } }, lea)).statusCode).toBe(200);
    expect((await working(a))[0]!.data.headline).toBe('Jetzt darf Lea');
  });
});
