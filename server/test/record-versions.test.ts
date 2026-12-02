import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './helpers';

/** Versionen von Datensätzen: jede Veröffentlichung wird festgehalten, Verworfenes gesichert, alles wiederherstellbar. */
let t: TestApp;
afterEach(async () => {
  await t?.close();
});
const api = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown) => t.req({ method, url, payload: payload as object, cookie: t.token });
interface Version {
  id: number;
  number: number;
  kind: string;
  live: boolean;
  createdBy: { name: string } | null;
}
interface Rec {
  id: number;
  data: { title: string; teaser?: string };
  status: string;
  contentChanged: boolean;
}
const versions = async (id: number) => ((await api('GET', `/api/admin/records/${id}/versions`)).json() as { versions: Version[] }).versions;
const setup = async () => {
  t = await createTestApp();
  await api('POST', '/api/admin/content-types', {
    key: 'news',
    name: 'News',
    kind: 'record',
    fields: [
      { key: 'title', label: 'Titel', type: 'text', required: true },
      { key: 'teaser', label: 'Teaser', type: 'textarea' },
    ],
  });
  return (await api('POST', '/api/admin/records', { type: 'news', data: { title: 'Erste Fassung' } })).json() as Rec;
};
const save = (id: number, title: string) => api('PATCH', `/api/admin/records/${id}`, { data: { title } });
const publish = (id: number) => api('POST', `/api/admin/records/${id}/publish`, {});

describe('Versionen von Datensätzen', () => {
  it('hält jede Veröffentlichung fest und stellt eine frühere wieder her', async () => {
    const rec = await setup();
    expect(await versions(rec.id)).toEqual([]);
    await publish(rec.id);
    await publish(rec.id); // derselbe Stand noch einmal: keine neue Version
    await save(rec.id, 'Zweite Fassung');
    await publish(rec.id);
    let list = await versions(rec.id);
    expect(list.map((v) => [v.number, v.kind, v.live])).toEqual([
      [2, 'publish', true],
      [1, 'publish', false],
    ]);
    expect(list[0]!.createdBy?.name).toBe('Ada Admin');
    expect(((await api('GET', `/api/admin/records/${rec.id}/versions/${list[1]!.id}`)).json() as { data: { title: string } }).data.title).toBe('Erste Fassung');

    // Ungesicherter Arbeitsstand + Wiederherstellen: der Arbeitsstand wird vorher gesichert, live bleibt unverändert
    await save(rec.id, 'Halbfertig');
    const restored = (await api('POST', `/api/admin/records/${rec.id}/versions/${list[1]!.id}/restore`)).json() as Rec;
    expect(restored).toMatchObject({ data: { title: 'Erste Fassung' }, status: 'published', contentChanged: true });
    expect(((await t.req({ method: 'GET', url: `/api/delivery/records/news/${rec.id}` })).json() as { title: string }).title).toBe('Zweite Fassung');
    list = await versions(rec.id);
    expect(list.map((v) => [v.number, v.kind])).toEqual([
      [3, 'backup'],
      [2, 'publish'],
      [1, 'publish'],
    ]);
    expect(((await api('GET', `/api/admin/records/${rec.id}/versions/${list[0]!.id}`)).json() as { data: { title: string } }).data.title).toBe('Halbfertig');
    expect((await api('POST', `/api/admin/records/${rec.id}/versions/99999/restore`)).statusCode).toBe(404);
  });

  it('sichert beim Verwerfen den Arbeitsstand und nimmt die Versionen mit durch den Papierkorb', async () => {
    const rec = await setup();
    await publish(rec.id);
    await save(rec.id, 'Verworfene Idee');
    await api('POST', `/api/admin/records/${rec.id}/discard`, {});
    expect((await versions(rec.id)).map((v) => v.kind)).toEqual(['backup', 'publish']);

    await api('DELETE', `/api/admin/records/${rec.id}`);
    const entry = ((await api('GET', '/api/admin/trash')).json() as { entries: { id: number }[] }).entries[0]!;
    expect((await api('POST', `/api/admin/trash/${entry.id}/restore`)).statusCode).toBe(200);
    expect((await versions(rec.id)).map((v) => v.kind)).toEqual(['backup', 'publish']);
  });

  it('passt einen alten Stand an die heutigen Felder an', async () => {
    const rec = await setup();
    await api('PATCH', `/api/admin/records/${rec.id}`, { data: { title: 'Mit Teaser', teaser: 'Kurztext' } });
    await publish(rec.id);
    await save(rec.id, 'Ohne Teaser');
    await publish(rec.id);
    // Das Feld „Teaser“ fällt weg
    expect((await api('PUT', '/api/admin/content-types/news', { name: 'News', kind: 'record', fields: [{ key: 'title', label: 'Titel', type: 'text', required: true }] })).statusCode).toBe(200);
    const first = (await versions(rec.id)).at(-1)!;
    const restored = (await api('POST', `/api/admin/records/${rec.id}/versions/${first.id}/restore`)).json() as Rec;
    expect(restored.data).toEqual({ title: 'Mit Teaser' });
  });
});
