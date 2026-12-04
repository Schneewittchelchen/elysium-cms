import { afterEach, describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { createTestApp, type TestApp } from './helpers';

/** Ordner in der Medienverwaltung: anlegen, verschachteln, Dateien einsortieren, auflösen. */
let t: TestApp;
afterEach(async () => {
  await t?.close();
});

const api = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown) => t.req({ method, url, payload: payload as object, cookie: t.token });

interface Folder {
  id: number;
  parentId: number | null;
  name: string;
  path: string[];
  files: number;
}
interface File {
  id: number;
  originalName: string;
  folderId: number | null;
}

const png = () => sharp({ create: { width: 8, height: 8, channels: 3, background: '#3a7' } }).png().toBuffer();
async function upload(name: string, folder?: number) {
  const boundary = '----elysium';
  const res = await t.req({
    method: 'POST',
    url: `/api/admin/media${folder ? `?folder=${folder}` : ''}`,
    cookie: t.token,
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: image/png\r\n\r\n`),
      await png(),
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  });
  return res;
}
const folders = async () => ((await api('GET', '/api/admin/media/folders')).json() as { folders: Folder[] }).folders;
const files = async (query = '') => ((await api('GET', `/api/admin/media?limit=200${query}`)).json() as { items: File[]; total: number }).items;
const names = (list: File[]) => list.map((f) => f.originalName).sort();

describe('Medienordner', () => {
  it('legt Ordner an, verschachtelt sie und zeigt Dateien je Ordner', async () => {
    t = await createTestApp();
    const team = (await api('POST', '/api/admin/media/folders', { name: '  Team ' })).json() as Folder;
    expect(team).toMatchObject({ name: 'Team', parentId: null, path: ['Team'], files: 0 });
    const portraits = (await api('POST', '/api/admin/media/folders', { name: 'Portraits', parentId: team.id })).json() as Folder;
    expect(portraits.path).toEqual(['Team', 'Portraits']);

    // Gleicher Name in derselben Ebene geht nicht (Groß-/Kleinschreibung egal), in einer anderen schon
    expect((await api('POST', '/api/admin/media/folders', { name: 'team' })).statusCode).toBe(409);
    expect((await api('POST', '/api/admin/media/folders', { name: 'Team', parentId: team.id })).statusCode).toBe(200);
    expect((await api('POST', '/api/admin/media/folders', { name: 'x', parentId: 9999 })).statusCode).toBe(404);
    expect((await api('POST', '/api/admin/media/folders', { name: '   ' })).statusCode).toBe(422);

    expect((await upload('lose.png')).json()).toMatchObject({ folderId: null });
    expect((await upload('anna.png', portraits.id)).json()).toMatchObject({ folderId: portraits.id });
    expect((await upload('weg.png', 9999)).statusCode).toBe(404);

    expect(names(await files())).toEqual(['anna.png', 'lose.png']);
    expect(names(await files('&folder=root'))).toEqual(['lose.png']);
    expect(names(await files(`&folder=${portraits.id}`))).toEqual(['anna.png']);
    expect(names(await files(`&folder=${team.id}`))).toEqual([]);
    expect((await folders()).find((f) => f.id === portraits.id)!.files).toBe(1);
  });

  it('verschiebt Dateien und Ordner, aber keinen Ordner in sich selbst', async () => {
    t = await createTestApp();
    const a = (await api('POST', '/api/admin/media/folders', { name: 'A' })).json() as Folder;
    const b = (await api('POST', '/api/admin/media/folders', { name: 'B', parentId: a.id })).json() as Folder;
    const c = (await api('POST', '/api/admin/media/folders', { name: 'C' })).json() as Folder;
    const one = (await upload('eins.png')).json() as File;
    const two = (await upload('zwei.png')).json() as File;

    expect((await api('POST', '/api/admin/media/move', { ids: [one.id, two.id], folderId: b.id })).json()).toEqual({ moved: 2 });
    expect(names(await files(`&folder=${b.id}`))).toEqual(['eins.png', 'zwei.png']);
    expect(((await api('PATCH', `/api/admin/media/${one.id}`, { folderId: null })).json() as File).folderId).toBeNull();
    // Andere Angaben ändern den Ordner nicht
    expect(((await api('PATCH', `/api/admin/media/${two.id}`, { alt: 'Zwei' })).json() as File).folderId).toBe(b.id);
    expect((await api('POST', '/api/admin/media/move', { ids: [one.id], folderId: 9999 })).statusCode).toBe(404);

    expect((await api('PATCH', `/api/admin/media/folders/${a.id}`, { parentId: b.id })).statusCode).toBe(400);
    expect((await api('PATCH', `/api/admin/media/folders/${a.id}`, { parentId: a.id })).statusCode).toBe(400);
    const moved = (await api('PATCH', `/api/admin/media/folders/${a.id}`, { parentId: c.id, name: 'Archiv' })).json() as Folder;
    expect(moved.path).toEqual(['C', 'Archiv']);
    expect((await folders()).find((f) => f.id === b.id)!.path).toEqual(['C', 'Archiv', 'B']);
  });

  it('löst einen Ordner auf, ohne Dateien zu löschen', async () => {
    t = await createTestApp();
    const a = (await api('POST', '/api/admin/media/folders', { name: 'A' })).json() as Folder;
    const b = (await api('POST', '/api/admin/media/folders', { name: 'B', parentId: a.id })).json() as Folder;
    const c = (await api('POST', '/api/admin/media/folders', { name: 'C', parentId: b.id })).json() as Folder;
    await upload('in-b.png', b.id);
    await upload('in-c.png', c.id);

    expect((await api('DELETE', `/api/admin/media/folders/${b.id}`)).json()).toEqual({ ok: true, moved: 2 });
    expect((await folders()).map((f) => f.name)).toEqual(['A']);
    expect(names(await files(`&folder=${a.id}`))).toEqual(['in-b.png', 'in-c.png']);

    expect((await api('DELETE', `/api/admin/media/folders/${a.id}`)).json()).toEqual({ ok: true, moved: 2 });
    expect(names(await files('&folder=root'))).toEqual(['in-b.png', 'in-c.png']);
    expect((await api('DELETE', `/api/admin/media/folders/${a.id}`)).statusCode).toBe(404);
  });

  it('nimmt Ordner bei Export und Import mit', async () => {
    t = await createTestApp();
    const team = (await api('POST', '/api/admin/media/folders', { name: 'Team' })).json() as Folder;
    const portraits = (await api('POST', '/api/admin/media/folders', { name: 'Portraits', parentId: team.id })).json() as Folder;
    await upload('anna.png', portraits.id);
    const { exportContent, importContent } = await import('../src/content/transfer');
    const data = exportContent(t.ctx, { withFiles: true });
    expect(data.media[0]).toMatchObject({ originalName: 'anna.png', folder: 'Team/Portraits' });

    await api('DELETE', `/api/admin/media/folders/${team.id}`);
    expect(await folders()).toEqual([]);
    importContent(t.ctx, data, { mode: 'merge', userId: null });
    const again = await folders();
    expect(again.map((f) => f.path.join('/'))).toEqual(['Team', 'Team/Portraits']);
    expect(names(await files(`&folder=${again[1]!.id}`))).toEqual(['anna.png']);
  });

  it('zeigt, wo eine Datei verwendet wird – Arbeitsstand, veröffentlichter Stand, Logo', async () => {
    t = await createTestApp({ demo: true });
    const file = (await upload('held.png')).json() as File;
    const other = (await upload('anders.png')).json() as File;
    const usage = async (id: number) => (await api('GET', `/api/admin/media/${id}/usage`)).json() as { uses: { kind: string; title: string; info: string; where: string[]; liveOnly: boolean; to: string }[]; hidden: number };
    expect(await usage(file.id)).toEqual({ uses: [], hidden: 0 });

    const all = (await api('GET', '/api/admin/pages')).json() as { id: number; path: string }[];
    const page = all.find((p) => p.path === '/produkte')!;
    const el = (await api('POST', `/api/admin/pages/${page.id}/elements`, { type: 'hero', data: { headline: `Bild ${file.id}`, image: file.id } })).json() as { id: number };
    expect(el.id).toBeGreaterThan(0);
    // Eine gleiche Zahl im Text zählt nicht: die andere Datei bleibt unbenutzt, auch wenn ihre ID in einer Überschrift steht
    await api('POST', `/api/admin/pages/${page.id}/elements`, { type: 'hero', data: { headline: `Nummer ${other.id}` } });
    expect((await usage(other.id)).uses).toEqual([]);

    let uses = (await usage(file.id)).uses;
    expect(uses).toEqual([{ kind: 'page', id: page.id, title: 'Produkte', info: '/produkte', where: ['Hero'], liveOnly: false, to: `/pages/${page.id}` }]);

    // Veröffentlichen, dann im Arbeitsstand ersetzen: Besucher sehen die Datei weiterhin
    expect((await api('POST', `/api/admin/pages/${page.id}/publish`, {})).statusCode).toBe(200);
    expect((await api('PATCH', `/api/admin/elements/${el.id}`, { data: { headline: 'Ohne Bild', image: null } })).statusCode).toBe(200);
    uses = (await usage(file.id)).uses;
    expect(uses).toHaveLength(1);
    expect(uses[0]).toMatchObject({ kind: 'page', id: page.id, liveOnly: true });

    const site = (await api('GET', '/api/admin/settings')).json() as Record<string, unknown>;
    expect((await api('PUT', '/api/admin/settings', { ...site, logo: file.id })).statusCode).toBe(200);
    expect((await usage(file.id)).uses.at(-1)).toMatchObject({ kind: 'setting', where: ['Logo'], to: '/settings' });
    expect((await api('GET', '/api/admin/media/9999/usage')).statusCode).toBe(404);
  });
});
