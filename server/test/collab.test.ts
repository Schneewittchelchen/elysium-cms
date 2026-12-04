import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './helpers';

/** Gemeinsames Arbeiten: Anwesenheit im Editor und Kommentare an Seiten und Elementen */
let t: TestApp;
afterEach(async () => {
  await t?.close();
});
const api = (method: string, url: string, payload?: unknown, cookie = t.token) => t.req({ method: method as 'GET', url, payload: payload as object, cookie });

async function setup() {
  t = await createTestApp();
  await api('POST', '/api/admin/content-types', { key: 'absatz', name: 'Absatz', kind: 'element', fields: [{ key: 'headline', label: 'Überschrift', type: 'text' }] });
  const a = ((await api('POST', '/api/admin/pages', { title: 'Bereich A', parentId: null })).json() as { id: number }).id;
  const b = ((await api('POST', '/api/admin/pages', { title: 'Bereich B', parentId: null })).json() as { id: number }).id;
  const element = ((await api('POST', `/api/admin/pages/${a}/elements`, { type: 'absatz', data: { headline: 'Hallo' } })).json() as { id: number }).id;
  const foreign = ((await api('POST', `/api/admin/pages/${b}/elements`, { type: 'absatz', data: { headline: 'Fremd' } })).json() as { id: number }).id;
  const roleId = ((await api('POST', '/api/admin/roles', { name: 'Nur A', permissions: ['pages.view'], pageMounts: [a] })).json() as { id: number }).id;
  const ritaId = ((await api('POST', '/api/admin/users', { name: 'Rita Redaktion', email: 'rita@example.com', password: 'auch-geheim-456', roleIds: [roleId] })).json() as { id: number }).id;
  const rita = await t.login('rita@example.com', 'auch-geheim-456');
  return { a, b, element, foreign, rita, ritaId };
}

describe('Anwesenheit', () => {
  it('zeigt, wer die Seite gerade auch offen hat – und vergisst es wieder', async () => {
    const { a, b, rita } = await setup();
    expect((await api('POST', `/api/admin/pages/${a}/presence`, {})).json()).toEqual({ others: [], openComments: 0 });
    const seen = (await api('POST', `/api/admin/pages/${a}/presence`, {}, rita)).json() as { others: { id: number; name: string }[] };
    expect(seen.others).toEqual([{ id: 1, name: 'Ada Admin' }]);
    expect((await api('POST', `/api/admin/pages/${a}/presence`, {})).json().others).toEqual([{ id: expect.any(Number), name: 'Rita Redaktion' }]);
    // Andere Seite: niemand
    expect((await api('POST', `/api/admin/pages/${b}/presence`, {})).json().others).toEqual([]);
    // Rita verlässt die Seite
    await api('POST', `/api/admin/pages/${a}/presence`, { leave: true }, rita);
    expect((await api('POST', `/api/admin/pages/${a}/presence`, {})).json().others).toEqual([]);
    // Außerhalb des eigenen Bereichs erfährt man nichts
    expect((await api('POST', `/api/admin/pages/${b}/presence`, {}, rita)).statusCode).toBe(403);
    expect((await api('POST', `/api/admin/pages/${a}/presence`, {}, 'kein-cookie')).statusCode).toBe(401);
  });
});

describe('Kommentare', () => {
  it('lassen sich an Seite und Element schreiben, abhaken und löschen', async () => {
    const { a, element, foreign, rita } = await setup();
    type C = { id: number; body: string; elementId: number | null; author: string; resolvedAt: string | null; resolvedBy: string | null; canDelete: boolean };
    let list = (await api('POST', `/api/admin/pages/${a}/comments`, { body: '  Bitte Bild tauschen  ', elementId: element }, rita)).json() as C[];
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ body: 'Bitte Bild tauschen', elementId: element, author: 'Rita Redaktion', resolvedAt: null, canDelete: true });
    list = (await api('POST', `/api/admin/pages/${a}/comments`, { body: 'Seite sieht gut aus' })).json() as C[];
    expect(list.map((c) => c.elementId)).toEqual([element, null]);
    expect((await api('POST', `/api/admin/pages/${a}/presence`, {})).json().openComments).toBe(2);

    // Leer, zu lang, Element einer anderen Seite
    expect((await api('POST', `/api/admin/pages/${a}/comments`, { body: '   ' })).statusCode).toBe(422);
    expect((await api('POST', `/api/admin/pages/${a}/comments`, { body: 'x'.repeat(2001) })).statusCode).toBe(422);
    expect((await api('POST', `/api/admin/pages/${a}/comments`, { body: 'x', elementId: foreign })).statusCode).toBe(400);

    // Abhaken darf jede Person, die die Seite sieht
    const adminComment = list[1]!.id;
    list = (await api('PATCH', `/api/admin/comments/${adminComment}`, { resolved: true }, rita)).json() as C[];
    expect(list[1]).toMatchObject({ resolvedBy: 'Rita Redaktion' });
    expect(list[1]!.resolvedAt).toBeTruthy();
    expect((await api('POST', `/api/admin/pages/${a}/presence`, {})).json().openComments).toBe(1);
    // Löschen nur die eigenen (oder mit vollen Rechten)
    expect(list[1]!.canDelete).toBe(false);
    expect((await api('DELETE', `/api/admin/comments/${adminComment}`, undefined, rita)).statusCode).toBe(403);
    expect((await api('DELETE', `/api/admin/comments/${list[0]!.id}`)).statusCode).toBe(200);

    // Element gelöscht: Der Kommentar bleibt, gilt aber der Seite
    await api('POST', `/api/admin/pages/${a}/comments`, { body: 'zum Element', elementId: element });
    expect((await api('DELETE', `/api/admin/elements/${element}`)).statusCode).toBe(200);
    list = (await api('GET', `/api/admin/pages/${a}/comments`)).json() as C[];
    expect(list.find((c) => c.body === 'zum Element')?.elementId).toBeNull();
  });

  it('bleiben im eigenen Seitenbereich', async () => {
    const { a, b, rita } = await setup();
    const own = ((await api('POST', `/api/admin/pages/${b}/comments`, { body: 'intern' })).json() as { id: number }[])[0]!.id;
    expect((await api('GET', `/api/admin/pages/${b}/comments`, undefined, rita)).statusCode).toBe(403);
    expect((await api('POST', `/api/admin/pages/${b}/comments`, { body: 'hallo' }, rita)).statusCode).toBe(403);
    expect((await api('PATCH', `/api/admin/comments/${own}`, { resolved: true }, rita)).statusCode).toBe(403);
    expect((await api('DELETE', `/api/admin/comments/${own}`, undefined, rita)).statusCode).toBe(403);
    expect((await api('GET', `/api/admin/pages/${a}/comments`, undefined, rita)).statusCode).toBe(200);
    expect((await api('PATCH', '/api/admin/comments/9999', { resolved: true })).statusCode).toBe(404);
    // Kommentare enthalten nie Skripte als Markup – sie werden als Text gespeichert und ausgegeben
    const res = (await api('POST', `/api/admin/pages/${a}/comments`, { body: '<img src=x onerror=alert(1)>' })).json() as { body: string }[];
    expect(res.at(-1)!.body).toBe('<img src=x onerror=alert(1)>');
  });
});
